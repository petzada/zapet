// Franquia de IA (D-136): clientes atendidos no mês, compartilhada entre os números do plano,
// com tolerância de 20% e parada; e o uso do modelo (chamadas e tokens) por tenant e mês.
// Os números (franquia, tolerância, avisos) vêm de `@zapet/pricing`; aqui só a contagem no banco.
//
// O mês é o de São Paulo. A contagem acontece quando o agente começa a atender um contato no mês
// (antes de chamar o modelo), com a linha do uso travada: duas execuções juntas não passam do teto.
import type { TenantTx } from '@zapet/db';
import {
  AI_WARNING_PERCENTS,
  type AiAllowance,
  type AiUsage,
  aiAllowance,
  aiUsage,
  type PlanId,
} from '@zapet/pricing';

export const USAGE_TIMEZONE = 'America/Sao_Paulo';

/** Dia 1 do mês de São Paulo de `at`, como `YYYY-MM-01`. */
export function usageMonth(at: Date): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: USAGE_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
  }).formatToParts(at);
  const year = parts.find((p) => p.type === 'year')?.value ?? '1970';
  const month = parts.find((p) => p.type === 'month')?.value ?? '01';
  return `${year}-${month}-01`;
}

/** Início do mês seguinte em São Paulo (quando a franquia volta), como `Date`. */
export function nextMonthStart(month: string): Date {
  const [y, m] = month.split('-').map(Number) as [number, number];
  const year = m === 12 ? y + 1 : y;
  const next = m === 12 ? 1 : m + 1;
  // São Paulo não tem horário de verão desde 2019: UTC−3.
  return new Date(`${year}-${String(next).padStart(2, '0')}-01T00:00:00-03:00`);
}

export type WarningLevel = 80 | 100;

export type Reservation =
  | {
      readonly ok: true;
      /** `true` se este contato contou agora (primeiro atendimento no mês). */
      readonly counted: boolean;
      /** Uso depois da contagem; `null` sem franquia (Agência, por contrato). */
      readonly usage: AiUsage | null;
      /** Avisos que esta contagem reservou para enviar (80% e/ou 100%). */
      readonly warnings: readonly WarningLevel[];
    }
  | { readonly ok: false; readonly usage: AiUsage };

/**
 * Conta o contato `(instância, conversa)` no mês, se ainda não contou. Passou do teto (franquia
 * mais a tolerância): não conta e devolve `ok: false`; o agente para para contatos novos até o
 * upgrade ou o mês seguinte, e quem já foi atendido no mês segue sendo atendido.
 */
export async function reserveClient(
  tx: TenantTx,
  input: {
    readonly tenantId: string;
    readonly plan: PlanId;
    readonly instanceId: string;
    readonly chatId: string;
    readonly at: Date;
  },
): Promise<Reservation> {
  const month = usageMonth(input.at);
  const row = await lockUsage(tx, input.tenantId, month);
  const allowance = aiAllowance(input.plan);
  const [already] = await tx.query(
    `SELECT 1 FROM agent_clients_served
      WHERE tenant_id = $1 AND month = $2 AND instance_id = $3 AND chat_id = $4`,
    [input.tenantId, month, input.instanceId, input.chatId],
  );
  if (already) {
    return {
      ok: true,
      counted: false,
      usage: allowance ? aiUsage(allowance, row.clients_served) : null,
      warnings: [],
    };
  }
  if (allowance && !aiUsage(allowance, row.clients_served).canServeNewClient) {
    await tx.query(
      `UPDATE agent_usage_monthly SET stopped_at = COALESCE(stopped_at, now()), updated_at = now()
        WHERE tenant_id = $1 AND month = $2`,
      [input.tenantId, month],
    );
    return { ok: false, usage: aiUsage(allowance, row.clients_served) };
  }
  await tx.query(
    `INSERT INTO agent_clients_served (tenant_id, month, instance_id, chat_id)
     VALUES ($1, $2, $3, $4)`,
    [input.tenantId, month, input.instanceId, input.chatId],
  );
  const served = row.clients_served + 1;
  const warnings = allowance ? warningsToClaim(allowance, served, row) : [];
  await tx.query(
    `UPDATE agent_usage_monthly
        SET clients_served = $3,
            warned_80_at = CASE WHEN $4 THEN now() ELSE warned_80_at END,
            warned_100_at = CASE WHEN $5 THEN now() ELSE warned_100_at END,
            updated_at = now()
      WHERE tenant_id = $1 AND month = $2`,
    [input.tenantId, month, served, warnings.includes(80), warnings.includes(100)],
  );
  return {
    ok: true,
    counted: true,
    usage: allowance ? aiUsage(allowance, served) : null,
    warnings,
  };
}

/** O contato já foi atendido neste mês? (Para o gatilho responder 402 só a contato novo.) */
export async function canServe(
  tx: TenantTx,
  input: {
    readonly tenantId: string;
    readonly plan: PlanId;
    readonly instanceId: string;
    readonly chatId: string;
    readonly at: Date;
  },
): Promise<{ ok: boolean; usage: AiUsage | null }> {
  const allowance = aiAllowance(input.plan);
  if (!allowance) return { ok: true, usage: null };
  const month = usageMonth(input.at);
  const [row] = await tx.query<{ clients_served: number }>(
    'SELECT clients_served FROM agent_usage_monthly WHERE tenant_id = $1 AND month = $2',
    [input.tenantId, month],
  );
  const usage = aiUsage(allowance, Number(row?.clients_served ?? 0));
  if (usage.canServeNewClient) return { ok: true, usage };
  const [already] = await tx.query(
    `SELECT 1 FROM agent_clients_served
      WHERE tenant_id = $1 AND month = $2 AND instance_id = $3 AND chat_id = $4`,
    [input.tenantId, month, input.instanceId, input.chatId],
  );
  return { ok: already !== undefined, usage };
}

/** Soma uma chamada ao modelo no uso do mês (tokens por tenant e mês). */
export async function recordModelUsage(
  tx: TenantTx,
  tenantId: string,
  at: Date,
  tokens: ModelTokens,
): Promise<void> {
  const month = usageMonth(at);
  await tx.query(
    `INSERT INTO agent_usage_monthly
       (tenant_id, month, model_calls, input_tokens, output_tokens, cache_read_tokens,
        cache_write_tokens)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     ON CONFLICT (tenant_id, month) DO UPDATE
       SET model_calls = agent_usage_monthly.model_calls + EXCLUDED.model_calls,
           input_tokens = agent_usage_monthly.input_tokens + EXCLUDED.input_tokens,
           output_tokens = agent_usage_monthly.output_tokens + EXCLUDED.output_tokens,
           cache_read_tokens = agent_usage_monthly.cache_read_tokens + EXCLUDED.cache_read_tokens,
           cache_write_tokens = agent_usage_monthly.cache_write_tokens + EXCLUDED.cache_write_tokens,
           updated_at = now()`,
    [
      tenantId,
      month,
      tokens.calls,
      tokens.input,
      tokens.output,
      tokens.cacheRead,
      tokens.cacheWrite,
    ],
  );
}

/**
 * Desfaz a contagem do contato no mês quando a execução terminou sem enviar nada (falha definitiva
 * do modelo, recusa, resposta vazia, tentativas esgotadas). Só desfaz se nenhuma outra execução
 * da mesma conversa respondeu no mês nem está enviando agora: quem foi atendido segue contado.
 */
export async function releaseClient(
  tx: TenantTx,
  input: {
    readonly tenantId: string;
    readonly instanceId: string;
    readonly chatId: string;
    readonly runId: string;
    readonly at: Date;
  },
): Promise<boolean> {
  const month = usageMonth(input.at);
  const [served] = await tx.query(
    `SELECT 1 FROM agent_runs
      WHERE tenant_id = $1 AND instance_id = $2 AND chat_id = $3 AND id <> $4
        AND created_at >= $5::timestamptz
        AND (status IN ('replied', 'sending')
             OR (status = 'queued' AND lease_until IS NOT NULL AND lease_until > now()))
      LIMIT 1`,
    [input.tenantId, input.instanceId, input.chatId, input.runId, monthStart(month)],
  );
  if (served) return false;
  await lockUsage(tx, input.tenantId, month);
  const removed = await tx.query(
    `DELETE FROM agent_clients_served
      WHERE tenant_id = $1 AND month = $2 AND instance_id = $3 AND chat_id = $4
      RETURNING 1`,
    [input.tenantId, month, input.instanceId, input.chatId],
  );
  if (removed.length === 0) return false;
  await tx.query(
    `UPDATE agent_usage_monthly
        SET clients_served = GREATEST(clients_served - 1, 0), updated_at = now()
      WHERE tenant_id = $1 AND month = $2`,
    [input.tenantId, month],
  );
  return true;
}

/** Início do mês de São Paulo (`YYYY-MM-01`) como `Date`. */
function monthStart(month: string): Date {
  return new Date(`${month}T00:00:00-03:00`);
}

/** Desfaz a reserva de um aviso que não saiu, para a próxima contagem tentar de novo. */
export async function releaseWarning(
  tx: TenantTx,
  tenantId: string,
  month: string,
  level: WarningLevel,
): Promise<void> {
  await tx.query(
    `UPDATE agent_usage_monthly
        SET ${level === 80 ? 'warned_80_at' : 'warned_100_at'} = NULL, updated_at = now()
      WHERE tenant_id = $1 AND month = $2`,
    [tenantId, month],
  );
}

export interface ModelTokens {
  readonly calls: number;
  readonly input: number;
  readonly output: number;
  readonly cacheRead: number;
  readonly cacheWrite: number;
}

type UsageRow = {
  clients_served: number;
  warned_80_at: Date | null;
  warned_100_at: Date | null;
};

async function lockUsage(tx: TenantTx, tenantId: string, month: string): Promise<UsageRow> {
  await tx.query(
    `INSERT INTO agent_usage_monthly (tenant_id, month) VALUES ($1, $2)
     ON CONFLICT (tenant_id, month) DO NOTHING`,
    [tenantId, month],
  );
  const [row] = await tx.query<UsageRow>(
    `SELECT clients_served, warned_80_at, warned_100_at FROM agent_usage_monthly
      WHERE tenant_id = $1 AND month = $2
      FOR UPDATE`,
    [tenantId, month],
  );
  if (!row) throw new Error('agents: uso do mês sumiu depois do insert');
  return { ...row, clients_served: Number(row.clients_served) };
}

/** Avisos de 80% e 100% (D-136) que ainda não saíram e que esta contagem alcançou. */
function warningsToClaim(allowance: AiAllowance, served: number, row: UsageRow): WarningLevel[] {
  const percent = allowance.included === 0 ? 100 : Math.floor((served * 100) / allowance.included);
  const out: WarningLevel[] = [];
  const [first, second] = AI_WARNING_PERCENTS as [number, number];
  if (percent >= first && row.warned_80_at === null && percent < second) out.push(80);
  if (percent >= second && row.warned_100_at === null) out.push(100);
  return out;
}
