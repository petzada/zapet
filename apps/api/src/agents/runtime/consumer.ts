// Consumidor da fila `zapet-agent-runs` no Worker da API (F8-04). Monta as dependências a partir
// do ambiente: banco, modelo (`ANTHROPIC_API_KEY`, `AGENT_MODEL`, `AGENT_PREMIUM_MODEL`),
// fornecedor do número (o mesmo das instâncias de produção), e-mail e o kill-switch.
//
// Regra 9 do PLANO: o agente responde pelo fornecedor real só com a flag `agents.runtime` ligada
// para o tenant (modo `internal`: só `INTERNAL_TENANT_IDS`) até a prova real no tenant interno.
import { createDbFromEnv } from '@zapet/db';
import { type EmailEnv, mailerFromEnv } from '@zapet/emails';
import { createFlags, parseTenantIds } from '@zapet/flags';
import { createKillSwitch } from '../../abuse/killswitch.js';
import type { Env } from '../../env.js';
import { whatsMiauFromEnv } from '../../instances/live.js';
import { googleCalendarApi, googleOAuthFromEnv } from '../tools/calendar.js';
import { usableAgentSecretsKey } from '../tools/secrets.js';
import { anthropicModelFromEnv, modelChoiceFromEnv } from './model.js';
import {
  type AgentLogger,
  AgentRetryLater,
  type AgentRuntimeDeps,
  processAgentMessage,
} from './run.js';

/** Flag da F8-04: o agente responde pelo número real. Só tenant interno até a prova real. */
export const AGENT_RUNTIME_FLAG = 'agents.runtime';
/** Flag da F8-05: a ferramenta Google Agenda (OAuth e API reais do Google). */
export const AGENT_CALENDAR_FLAG = 'agents.google_calendar';

const AGENT_FLAGS = {
  [AGENT_RUNTIME_FLAG]: {
    description:
      'F8-04: o agente de IA responde pelo número de produção (modelo da linha Agentes). Só tenant interno até a prova real (D-109).',
    rollout: { mode: 'internal' },
  },
  [AGENT_CALENDAR_FLAG]: {
    description:
      'F8-05: conectar a Google Agenda do agente e marcar horários pela API do Google. Só tenant interno até a prova real (D-109).',
    rollout: { mode: 'internal' },
  },
} as const;

export function agentRuntimeEnabled(
  env: { readonly INTERNAL_TENANT_IDS?: string },
  tenantId: string,
): boolean {
  return createFlags({
    internalTenantIds: parseTenantIds(env.INTERNAL_TENANT_IDS),
    definitions: AGENT_FLAGS,
  }).isEnabled(AGENT_RUNTIME_FLAG, tenantId);
}

export function agentCalendarEnabled(
  env: { readonly INTERNAL_TENANT_IDS?: string },
  tenantId: string,
): boolean {
  return createFlags({
    internalTenantIds: parseTenantIds(env.INTERNAL_TENANT_IDS),
    definitions: AGENT_FLAGS,
  }).isEnabled(AGENT_CALENDAR_FLAG, tenantId);
}

/** Espera da primeira nova tentativa (modelo fora, execução em andamento); dobra a cada uma. */
export const AGENT_RETRY_DELAY_SECONDS = 30;
/** Teto da espera entre tentativas. */
export const AGENT_RETRY_MAX_DELAY_SECONDS = 600;

/** Backoff exponencial pela contagem de entregas da fila (`attempts` começa em 1). */
export function agentRetryDelay(attempts: number | undefined): number {
  const n = Math.max(1, Math.floor(attempts ?? 1));
  return Math.min(AGENT_RETRY_DELAY_SECONDS * 2 ** (n - 1), AGENT_RETRY_MAX_DELAY_SECONDS);
}

export interface AgentBatch {
  readonly messages: readonly {
    readonly body: unknown;
    /** Entregas desta mensagem pela fila, contando a atual. */
    readonly attempts?: number;
    ack(): void;
    retry(options?: { delaySeconds?: number }): void;
  }[];
}

/** Uma mensagem por vez; falha temporária volta para a fila com atraso. */
export async function handleAgentBatch(batch: AgentBatch, deps: AgentRuntimeDeps): Promise<void> {
  for (const message of batch.messages) {
    try {
      await processAgentMessage(deps, message.body);
      message.ack();
    } catch (error) {
      deps.logger({
        level: error instanceof AgentRetryLater ? 'warn' : 'error',
        event: 'agents_run_retry',
        error_name: error instanceof Error ? error.name : typeof error,
      });
      message.retry({ delaySeconds: agentRetryDelay(message.attempts) });
    }
  }
}

export async function handleAgentQueue(
  batch: AgentBatch,
  env: Env & EmailEnv,
  logger: AgentLogger,
): Promise<void> {
  const db = createDbFromEnv(env, { max: 1 });
  try {
    await handleAgentBatch(batch, {
      db,
      model: anthropicModelFromEnv(env),
      models: modelChoiceFromEnv(env),
      provider: whatsMiauFromEnv(env, (alert) =>
        logger({ level: 'error', event: 'agents_provider_alert', error_code: alert.kind }),
      ),
      enabledFor: (tenantId) => agentRuntimeEnabled(env, tenantId),
      mailer: safeMailer(env),
      killSwitch: createKillSwitch(),
      secretsKey: usableAgentSecretsKey(env.AGENT_SECRETS_KEY),
      calendar: calendarFromEnv(env),
      calendarEnabledFor: (tenantId) => agentCalendarEnabled(env, tenantId),
      logger,
    });
  } finally {
    await db.end();
  }
}

function calendarFromEnv(env: Env) {
  const oauth = googleOAuthFromEnv(env);
  return oauth ? { api: googleCalendarApi(), oauth } : null;
}

function safeMailer(env: EmailEnv) {
  try {
    return mailerFromEnv(env);
  } catch {
    return null;
  }
}
