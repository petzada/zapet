// Cron Triggers do Worker da API (SPEC: health check das instâncias no fornecedor, manutenção do
// log de entregas dos webhooks e da Inbox; depois, a régua de cobrança da F4-06). O `scheduled` do `src/index.ts` chama `runScheduled`, que escolhe o job
// pela expressão do trigger. Cada expressão aqui precisa estar em `triggers.crons` do wrangler.jsonc.
import { connectionStringFromEnv, createDb, type Db } from '@zapet/db';
import { type EmailEnv, type Mailer, mailerFromEnv } from '@zapet/emails';
import { parseTenantIds } from '@zapet/flags';
import { type Provider, WhatsMiauProvider } from '@zapet/provider';
import type { Env } from '../env.js';
import { runInboxMaintenance } from '../inbox/maintenance.js';
import { liveInstancesEnabled } from '../instances/live.js';
import { consoleLogger } from '../log.js';
import { purgeExpiredMedia } from '../media/purge.js';
import { runWebhookMaintenance, WEBHOOK_MAINTENANCE_CRON } from '../webhooks/maintenance.js';
import { type CronLogger, consoleCronLogger, runInstanceHealth } from './health.js';

/**
 * Health check das instâncias (F3-10): a cada 5 minutos. Com o aviso depois de 10 minutos fora
 * (D-83), o e-mail sai entre 10 e 20 minutos depois da queda.
 */
export const INSTANCE_HEALTH_CRON = '*/5 * * * *';

/** Tempo limite de cada consulta de estado ao fornecedor (o padrão do adapter é 15 s). */
export const CHECK_TIMEOUT_MS = 8_000;

/** Ambiente do Cron: o da API mais o do e-mail (`@zapet/emails`, todos opcionais). */
export type CronEnv = Env & EmailEnv;

export interface CronOverrides {
  readonly db?: Db;
  readonly provider?: Provider | null;
  readonly mailer?: Mailer | null;
  readonly now?: () => Date;
  readonly log?: CronLogger;
}

export async function runScheduled(
  cron: string,
  env: CronEnv,
  overrides: CronOverrides = {},
): Promise<void> {
  const log = overrides.log ?? consoleCronLogger;
  switch (cron) {
    case INSTANCE_HEALTH_CRON:
      // A cada 5 minutos: health check (F3-10) e expurgo da mídia vencida (F3-07), para o upload
      // de 24 h e a mídia recebida saírem do R2 no prazo (o lifecycle do R2 pode levar ~48 h).
      await runAll([
        () => instanceHealthJob(env, overrides, log),
        () => mediaPurgeJob(env, overrides, log),
      ]);
      return;
    case WEBHOOK_MAINTENANCE_CRON:
      // Manutenção diária: log de entregas (F2-11) e Inbox (F3-06), independentes. A falha de
      // uma não impede a outra; a primeira falha volta ao Cron depois das duas.
      await runAll([
        () => webhookMaintenanceJob(env, overrides, log),
        () => inboxMaintenanceJob(env, overrides, log),
      ]);
      return;
    default:
      log({ level: 'warn', event: 'cron.unknown_trigger' });
  }
}

/**
 * Manutenção do log de entregas dos webhooks (F2-11), uma vez por dia: partições mensais,
 * retenção de 30 dias e expiração do backlog de 72 h. Para todos os tenants (função do banco).
 */
async function webhookMaintenanceJob(
  env: CronEnv,
  overrides: CronOverrides,
  log: CronLogger,
): Promise<void> {
  const shared = overrides.db;
  if (!shared) {
    try {
      connectionStringFromEnv(env);
    } catch {
      log({ level: 'warn', event: 'cron.webhook_maintenance.db_unconfigured' });
      return;
    }
  }
  const result = await runWebhookMaintenance(
    env,
    consoleLogger,
    shared ? () => shared : undefined,
    !shared,
  );
  log({
    level: 'info',
    event: 'cron.webhook_maintenance.done',
    created_partitions: result.createdPartitions,
    dropped_partitions: result.droppedPartitions,
    purged_rows: result.purgedRows,
    expired_rows: result.expiredRows,
  });
}

/**
 * Manutenção da Inbox (F3-06, F8-02), uma vez por dia: partições mensais com teto de 90 dias por
 * DROP da partição inteira e, abaixo dele, o corte de cada instância (D-140) em lotes.
 */
async function inboxMaintenanceJob(
  env: CronEnv,
  overrides: CronOverrides,
  log: CronLogger,
): Promise<void> {
  const shared = overrides.db;
  if (!shared) {
    try {
      connectionStringFromEnv(env);
    } catch {
      log({ level: 'warn', event: 'cron.inbox_maintenance.db_unconfigured' });
      return;
    }
  }
  const result = await runInboxMaintenance(
    env,
    consoleLogger,
    shared ? () => shared : undefined,
    !shared,
  );
  log({
    level: 'info',
    event: 'cron.inbox_maintenance.done',
    created_partitions: result.createdPartitions,
    dropped_partitions: result.droppedPartitions,
    purged_messages: result.purgedMessages,
    purged_provider_messages: result.purgedProviderMessages,
    purged_retention_messages: result.purgedRetentionMessages,
  });
}

/**
 * Expurgo da mídia vencida (F3-07): apaga do R2 e do banco o upload depois de 24 h e a mídia
 * recebida depois do prazo da instância (D-140). Sem o R2 ou o banco, não faz nada.
 */
async function mediaPurgeJob(env: CronEnv, overrides: CronOverrides, log: CronLogger) {
  const bucket = env.MEDIA_BUCKET;
  if (!bucket) return;
  let db = overrides.db;
  if (!db) {
    let connectionString: string;
    try {
      connectionString = connectionStringFromEnv(env);
    } catch {
      return;
    }
    db = createDb({ connectionString, max: 1 });
  }
  try {
    const result = await purgeExpiredMedia(db, bucket);
    if (result.purged > 0 || result.more) {
      log({
        level: 'info',
        event: 'cron.media_purge.done',
        purged: result.purged,
        more: result.more,
      });
    }
  } catch (error) {
    log({
      level: 'error',
      event: 'cron.media_purge.failed',
      error_name: error instanceof Error ? error.name : typeof error,
    });
    throw error;
  } finally {
    if (!overrides.db) await db.end();
  }
}

/** Roda todos os jobs, mesmo se um falhar; relança a primeira falha no fim. */
async function runAll(jobs: readonly (() => Promise<void>)[]): Promise<void> {
  let failure: { error: unknown } | null = null;
  for (const job of jobs) {
    try {
      await job();
    } catch (error) {
      failure ??= { error };
    }
  }
  if (failure) throw failure.error;
}

async function instanceHealthJob(
  env: CronEnv,
  overrides: CronOverrides,
  log: CronLogger,
): Promise<void> {
  // Regra 9: só os tenants com `instances.live` ligada. Hoje a flag é `pilot`, então a lista sai de
  // INTERNAL_TENANT_IDS e PILOT_TENANT_IDS; quando abrir para todos, a lista vem do banco.
  const tenantIds = parseTenantIds(
    `${env.INTERNAL_TENANT_IDS ?? ''},${env.PILOT_TENANT_IDS ?? ''}`,
  ).filter((id) => liveInstancesEnabled(env, id));
  if (tenantIds.length === 0) return;

  let db = overrides.db;
  if (!db) {
    let connectionString: string;
    try {
      connectionString = connectionStringFromEnv(env);
    } catch {
      log({ level: 'warn', event: 'cron.health.db_unconfigured' });
      return;
    }
    db = createDb({ connectionString, max: 2 });
  }
  try {
    await runInstanceHealth({
      db,
      provider: overrides.provider !== undefined ? overrides.provider : providerFromEnv(env, log),
      mailer: overrides.mailer !== undefined ? overrides.mailer : mailerFromEnvSafe(env, log),
      tenantIds,
      log,
      ...(overrides.now ? { now: overrides.now } : {}),
    });
  } finally {
    if (!overrides.db) await db.end();
  }
}

/** Adapter real pelos secrets, com tempo limite curto. Sem configuração, `null`. */
function providerFromEnv(env: CronEnv, log: CronLogger): Provider | null {
  const apiKey = env.WHATSMIAU_API_KEY?.trim();
  const ingressUrl = env.WHATSMIAU_INGRESS_URL?.trim();
  const ingressSecret = env.WHATSMIAU_INGRESS_SECRET;
  if (!apiKey || !ingressUrl || !ingressSecret) return null;
  try {
    return new WhatsMiauProvider({
      apiKey,
      ingressUrl,
      ingressSecret,
      baseUrl: env.WHATSMIAU_API_URL,
      timeoutMs: CHECK_TIMEOUT_MS,
      onAlert: (alert) =>
        log({ level: 'error', event: 'cron.health.provider_alert', alert: alert.kind }),
    });
  } catch {
    return null;
  }
}

/** Envio real só com a configuração completa (chave do MillionSend, remetente, painel). */
function mailerFromEnvSafe(env: CronEnv, log: CronLogger): Mailer | null {
  try {
    return mailerFromEnv(env);
  } catch (error) {
    log({
      level: 'error',
      event: 'cron.health.mailer_invalid',
      error_name: error instanceof Error ? error.name : typeof error,
    });
    return null;
  }
}
