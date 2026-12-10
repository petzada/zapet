// Health check das instâncias de produção e aviso de número desconectado (F3-10, D-83, D-95).
//
// Roda no Cron do Worker (`index.ts` desta pasta). Duas etapas por tenant:
//
// 1. Conferir: pergunta ao fornecedor (interface `Provider`, D-02) o estado das instâncias de
//    produção que o Zapet acha conectadas e das que estão num episódio de queda. A que caiu sem
//    ninguém pedir abre um episódio (`down_since`, `down_phone`, migration 0006); a que voltou
//    fecha o episódio. O `disconnect` da API grava `disconnected` antes, então desconectar de
//    propósito não abre episódio nem gera aviso.
// 2. Avisar: as quedas sem aviso passam por `planDisconnectionNotices` (@zapet/emails): só depois
//    de 10 minutos fora, e várias quedas da organização viram um e-mail só. Cada episódio é
//    avisado uma vez (`down_notified_at`); a chave de idempotência protege a repetição do envio.
//
// Regra 9 do PLANO: só os tenants com a flag `instances.live` ligada (hoje, os internos) entram.
// O fornecedor não pode cair por causa do Cron: no máximo `maxChecks` consultas por execução, poucas
// ao mesmo tempo, tempo limite por consulta e por execução, e a primeira resposta de "fornecedor
// fora" ou "devagar" encerra as consultas da execução (as que faltaram ficam para a próxima, as
// menos recentes primeiro).
//
// Log só com contagens, ids internos e nome de erro: nunca telefone, e-mail ou conteúdo (D-40, D-73).
import type { Db, TenantTx } from '@zapet/db';
import {
  type DisconnectionEvent,
  isEmailError,
  isRetryable,
  type Mailer,
  planDisconnectionNotices,
} from '@zapet/emails';
import { type InstanceState, isE164, isProviderError, type Provider } from '@zapet/provider';

export interface HealthLimits {
  /** Consultas ao fornecedor por execução, somando todos os tenants. */
  readonly maxChecks: number;
  /** Consultas ao fornecedor ao mesmo tempo. */
  readonly concurrency: number;
  /** Depois disso (ms desde o início), nenhuma consulta nova começa. */
  readonly budgetMs: number;
}

/** Constantes no código (regra 8). Por consulta, o tempo limite é `CHECK_TIMEOUT_MS` (index.ts). */
export const DEFAULT_HEALTH_LIMITS: HealthLimits = {
  maxChecks: 100,
  concurrency: 4,
  budgetMs: 25_000,
};

export interface CronLogEntry {
  readonly level: 'info' | 'warn' | 'error';
  readonly event: string;
  readonly tenant_id?: string;
  readonly error_name?: string;
  readonly error_code?: string;
  readonly [count: string]: string | number | boolean | undefined;
}

export type CronLogger = (entry: CronLogEntry) => void;

export const consoleCronLogger: CronLogger = (entry) => {
  // biome-ignore lint/suspicious/noConsole: os Workers Logs leem o console do Worker.
  console.log(JSON.stringify(entry));
};

export interface HealthDeps {
  readonly db: Db;
  /** Fornecedor de produção; `null` sem configuração (só a etapa de aviso roda). */
  readonly provider: Provider | null;
  /** E-mail; `null` sem configuração (as quedas ficam pendentes até haver mailer). */
  readonly mailer: Mailer | null;
  /** Tenants com a flag `instances.live` ligada. */
  readonly tenantIds: readonly string[];
  readonly now?: () => Date;
  readonly log?: CronLogger;
  readonly limits?: Partial<HealthLimits>;
}

export interface HealthReport {
  /** Consultas ao fornecedor que responderam. */
  checked: number;
  /** Consultas que falharam (instância pulada nesta execução). */
  failed: number;
  /** Episódios de queda abertos nesta execução. */
  dropped: number;
  /** Episódios fechados (o número voltou). */
  recovered: number;
  /** As consultas pararam antes do fim (fornecedor fora, devagar ou orçamento esgotado). */
  aborted: boolean;
  /** Lotes avisados (um por organização e janela de quedas). */
  notices: number;
  /** E-mails aceitos pelo envio. */
  emails: number;
}

type CandidateRow = {
  id: string;
  provider_instance_name: string;
  status: string;
};

type DownRow = {
  id: string;
  name: string;
  down_phone: string | null;
  down_since: Date | string;
};

type RecipientRow = {
  id: string;
  email: string;
};

/** Erros do fornecedor que encerram as consultas da execução (não insistir com ele). */
const STOP_CODES = new Set(['rate_limited', 'provider_unavailable']);

export async function runInstanceHealth(deps: HealthDeps): Promise<HealthReport> {
  const now = deps.now ?? (() => new Date());
  const log = deps.log ?? consoleCronLogger;
  const limits = { ...DEFAULT_HEALTH_LIMITS, ...deps.limits };
  const started = Date.now();
  const report: HealthReport = {
    checked: 0,
    failed: 0,
    dropped: 0,
    recovered: 0,
    aborted: false,
    notices: 0,
    emails: 0,
  };
  let remaining = limits.maxChecks;

  for (const tenantId of deps.tenantIds) {
    if (deps.provider && !report.aborted) {
      if (remaining <= 0) {
        report.aborted = true;
      } else {
        try {
          remaining -= await checkTenant(deps.db, deps.provider, tenantId, {
            take: remaining,
            concurrency: limits.concurrency,
            deadline: started + limits.budgetMs,
            now,
            log,
            report,
          });
        } catch (error) {
          log({
            level: 'error',
            event: 'cron.health.check_failed',
            tenant_id: tenantId,
            error_name: errorName(error),
          });
        }
      }
    }
    try {
      await notifyTenant(deps.db, deps.mailer, tenantId, now, log, report);
    } catch (error) {
      log({
        level: 'error',
        event: 'cron.health.notify_failed',
        tenant_id: tenantId,
        error_name: errorName(error),
      });
    }
  }

  log({
    level: 'info',
    event: 'cron.health.done',
    tenants: deps.tenantIds.length,
    provider: deps.provider !== null,
    mailer: deps.mailer !== null,
    ...report,
    duration_ms: Date.now() - started,
  });
  return report;
}

interface CheckContext {
  readonly take: number;
  readonly concurrency: number;
  readonly deadline: number;
  readonly now: () => Date;
  readonly log: CronLogger;
  readonly report: HealthReport;
}

/** Confere as instâncias do tenant. Devolve quantas consultas ao fornecedor começaram. */
async function checkTenant(
  db: Db,
  provider: Provider,
  tenantId: string,
  ctx: CheckContext,
): Promise<number> {
  // Transação curta só para ler; o fornecedor é chamado fora dela.
  const rows = await db.withTenant(tenantId, (tx) =>
    tx.query<CandidateRow>(
      `SELECT id, provider_instance_name, status FROM instances
        WHERE tenant_id = $1 AND mode = 'live' AND provider_instance_name IS NOT NULL
          AND (status = 'connected' OR down_since IS NOT NULL)
        ORDER BY health_checked_at ASC NULLS FIRST, id
        LIMIT $2`,
      [tenantId, ctx.take],
    ),
  );

  let started = 0;
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < rows.length) {
      if (ctx.report.aborted) return;
      if (Date.now() >= ctx.deadline) {
        ctx.report.aborted = true;
        return;
      }
      const row = rows[next++];
      if (!row) return;
      started += 1;
      let state: InstanceState;
      let phone: string | null;
      try {
        ({ state, phone } = await provider.status(row.provider_instance_name));
      } catch (error) {
        ctx.report.failed += 1;
        const code = isProviderError(error) ? error.code : undefined;
        ctx.log({
          level: 'warn',
          event: 'cron.health.status_failed',
          tenant_id: tenantId,
          error_name: errorName(error),
          ...(code ? { error_code: code } : {}),
        });
        if (code === undefined || STOP_CODES.has(code)) {
          ctx.report.aborted = true;
          return;
        }
        // Falha só desta instância (ex.: `not_found`): vai para o fim da fila.
        await db.withTenant(tenantId, (tx) => touch(tx, tenantId, row, ctx.now()));
        continue;
      }
      ctx.report.checked += 1;
      const change = await db.withTenant(tenantId, (tx) =>
        applyStatus(tx, tenantId, row, state, phone, ctx.now()),
      );
      if (change === 'dropped') ctx.report.dropped += 1;
      if (change === 'recovered') ctx.report.recovered += 1;
    }
  };
  await Promise.all(
    Array.from({ length: Math.max(1, Math.min(ctx.concurrency, rows.length)) }, worker),
  );
  return started;
}

async function touch(tx: TenantTx, tenantId: string, row: CandidateRow, now: Date): Promise<void> {
  await tx.query('UPDATE instances SET health_checked_at = $3 WHERE tenant_id = $1 AND id = $2', [
    tenantId,
    row.id,
    now,
  ]);
}

/**
 * Grava o estado lido no fornecedor. Abre o episódio quando a instância estava `connected` e não
 * está mais; fecha quando voltou. A condição na própria consulta cobre a corrida com a API (ex.:
 * `disconnect` pedido enquanto o Cron consultava).
 */
async function applyStatus(
  tx: TenantTx,
  tenantId: string,
  row: CandidateRow,
  state: InstanceState,
  phone: string | null,
  now: Date,
): Promise<'dropped' | 'recovered' | null> {
  if (state === 'connected') {
    const connectedPhone = phone !== null && isE164(phone) ? phone : null;
    const [updated] = await tx.query<{ recovered: boolean }>(
      `UPDATE instances AS i
          SET status = 'connected',
              connected_phone = $4,
              updated_at = CASE WHEN i.status = 'connected' AND i.connected_phone IS NOT DISTINCT FROM $4
                                THEN i.updated_at ELSE now() END,
              down_since = NULL, down_phone = NULL, down_notified_at = NULL,
              health_checked_at = $5
         FROM instances AS old
        WHERE i.tenant_id = $1 AND i.id = $2 AND i.provider_instance_name = $3
          AND old.tenant_id = i.tenant_id AND old.id = i.id
        RETURNING old.down_since IS NOT NULL AS recovered`,
      [tenantId, row.id, row.provider_instance_name, connectedPhone, now],
    );
    return updated?.recovered ? 'recovered' : null;
  }
  const status = state === 'disconnected' ? 'disconnected' : 'connecting';
  const [updated] = await tx.query<{ dropped: boolean }>(
    `UPDATE instances AS i
        SET down_since = CASE WHEN old.status = 'connected' AND old.down_since IS NULL
                              THEN $5 ELSE old.down_since END,
            down_phone = CASE WHEN old.status = 'connected' AND old.down_since IS NULL
                              THEN old.connected_phone ELSE old.down_phone END,
            status = $4,
            connected_phone = NULL,
            updated_at = CASE WHEN old.status = $4 THEN old.updated_at ELSE now() END,
            health_checked_at = $5
       FROM instances AS old
      WHERE i.tenant_id = $1 AND i.id = $2 AND i.provider_instance_name = $3
        AND old.tenant_id = i.tenant_id AND old.id = i.id
      RETURNING old.status = 'connected' AND old.down_since IS NULL AS dropped`,
    [tenantId, row.id, row.provider_instance_name, status, now],
  );
  return updated?.dropped ? 'dropped' : null;
}

/** Manda os avisos devidos do tenant: um e-mail por lote para cada dono ou admin da conta. */
async function notifyTenant(
  db: Db,
  mailer: Mailer | null,
  tenantId: string,
  now: () => Date,
  log: CronLogger,
  report: HealthReport,
): Promise<void> {
  const pending = await db.withTenant(tenantId, (tx) =>
    tx.query<DownRow>(
      `SELECT id, name, down_phone, down_since FROM instances
        WHERE tenant_id = $1 AND mode = 'live'
          AND down_since IS NOT NULL AND down_notified_at IS NULL`,
      [tenantId],
    ),
  );
  if (pending.length === 0) return;

  const at = now();
  const events: DisconnectionEvent[] = pending.map((row) => ({
    tenantId,
    instanceId: row.id,
    name: row.name,
    phone: row.down_phone ?? '',
    disconnectedAt: new Date(row.down_since),
  }));
  const batches = planDisconnectionNotices(events, at);
  if (batches.length === 0) return;
  if (!mailer) {
    log({
      level: 'warn',
      event: 'cron.health.mailer_unconfigured',
      tenant_id: tenantId,
      pending: pending.length,
    });
    return;
  }

  for (const batch of batches) {
    // Reserva os episódios antes de enviar: duas execuções ao mesmo tempo não avisam duas vezes.
    const { claimed, organization, recipients } = await db.withTenant(tenantId, async (tx) => {
      const claimedRows = await tx.query<{ id: string }>(
        `UPDATE instances SET down_notified_at = $3
          WHERE tenant_id = $1 AND id = ANY (string_to_array($2, ',')::uuid[])
            AND down_since IS NOT NULL AND down_notified_at IS NULL
          RETURNING id`,
        [tenantId, batch.instanceIds.join(','), at],
      );
      const [tenant] = await tx.query<{ name: string }>('SELECT name FROM tenants WHERE id = $1', [
        tenantId,
      ]);
      const users = await tx.query<RecipientRow>(
        `SELECT id, email FROM users
          WHERE tenant_id = $1 AND role IN ('owner', 'admin')
          ORDER BY created_at, id`,
        [tenantId],
      );
      return {
        claimed: new Set(claimedRows.map((r) => r.id)),
        organization: tenant?.name ?? '',
        recipients: users,
      };
    });
    if (claimed.size === 0) continue;
    const instances = batch.instanceIds
      .map((id, index) => (claimed.has(id) ? batch.instances[index] : undefined))
      .filter((item) => item !== undefined);
    if (recipients.length === 0) {
      log({ level: 'warn', event: 'cron.health.no_recipients', tenant_id: tenantId });
      continue;
    }

    let retry = false;
    for (const user of recipients) {
      try {
        const result = await mailer.notify(
          'instance_disconnected',
          user.email,
          { organization, instances },
          // Preferências de aviso ainda não ficam no banco: ausente vale ligado (D-83).
          { userId: user.id, idempotencyKey: `${batch.idempotencyKey}-${user.id}` },
        );
        if (result.status === 'sent') report.emails += 1;
      } catch (error) {
        log({
          level: 'error',
          event: 'cron.health.notice_failed',
          tenant_id: tenantId,
          error_name: errorName(error),
          ...(isEmailError(error) ? { error_code: error.kind } : {}),
        });
        // Erro definitivo (endereço suprimido, recusado) vale só para essa pessoa: segue.
        if (isRetryable(error) || !isEmailError(error)) {
          retry = true;
          break;
        }
      }
    }
    if (!retry) {
      report.notices += 1;
      continue;
    }
    // Devolve os episódios para a próxima execução; quem já recebeu está protegido pela chave.
    await db.withTenant(tenantId, (tx) =>
      tx.query(
        `UPDATE instances SET down_notified_at = NULL
          WHERE tenant_id = $1 AND id = ANY (string_to_array($2, ',')::uuid[])
            AND down_notified_at = $3`,
        [tenantId, [...claimed].join(','), at],
      ),
    );
  }
}

function errorName(error: unknown): string {
  return error instanceof Error ? error.name : typeof error;
}
