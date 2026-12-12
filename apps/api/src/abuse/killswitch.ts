// Kill-switch automático por tenant (F6-05, D-87, D-142, substitui a D-103): a pausa acontece
// sozinha, já no beta.
//
// 1. Os sinais entram em `abuse_signals` (`signals.ts`): envio de produção pela rota de envio,
//    conexão pelo consumidor da fila de eventos.
// 2. `evaluate` conta cada tipo de sinal na sua janela (`config.ts`). Só contam os sinais depois
//    da última despausa: despausar não é pausar de novo no envio seguinte com os mesmos sinais.
// 3. Passou do limiar: `tenants.status = 'suspended'` e uma linha em `abuse_pauses`, na mesma
//    transação. A rota de envio já responde `403 account_suspended` para envio de produção de
//    conta suspensa (D-93.13); o sandbox segue funcionando.
// 4. Depois do commit, o alerta ao fundador (D-74, `alert.ts`). Pausa repetida não alerta de
//    novo: só quem mudou a conta de `active` para `suspended` alerta.
//
// Despausar é `resumeTenant`, a função que o admin (F6-06) chama: volta a conta para `active` e
// fecha a pausa aberta com quem despausou.
//
// Log só com metadados: id da conta, sinal e contagens (D-40, D-73).
import type { Db, TenantTx } from '@zapet/db';
import { type KillSwitchAlerter, sentryAlerter } from './alert.js';
import {
  KILL_SWITCH_CONFIG,
  type KillSwitchConfig,
  retentionMs,
  rulesOf,
  type SignalKind,
} from './config.js';
import { recordConnectionSignals, recordSendSignals, type SendSignalInput } from './signals.js';

export interface AbuseLogEntry {
  readonly level: 'error' | 'warn' | 'info';
  readonly event: string;
  readonly tenant_id: string;
  readonly signal?: SignalKind;
  readonly observed?: number;
  readonly threshold?: number;
  /** Só o nome da classe do erro, nunca a mensagem. */
  readonly error_name?: string;
}

export type AbuseLogger = (entry: AbuseLogEntry) => void;

export const consoleAbuseLogger: AbuseLogger = (entry) => {
  // biome-ignore lint/suspicious/noConsole: os Workers Logs leem o console do Worker.
  console.log(JSON.stringify(entry));
};

/** Pausa que a avaliação acabou de aplicar. */
export interface PauseDecision {
  readonly tenantId: string;
  readonly signal: SignalKind;
  readonly observed: number;
  readonly threshold: number;
  readonly windowMs: number;
  readonly pausedAt: Date;
}

export interface KillSwitchDeps {
  readonly config?: KillSwitchConfig;
  readonly alerter?: KillSwitchAlerter;
  readonly logger?: AbuseLogger;
  /** Relógio, para os testes. */
  readonly now?: () => Date;
}

export interface KillSwitch {
  readonly config: KillSwitchConfig;
  /**
   * Sinais de um envio de produção aceito e a avaliação logo em seguida. Devolve a pausa, se
   * este envio passou do limiar. Nunca lança: falha aqui não muda a resposta do envio (já
   * aconteceu); vai para o log e o próximo sinal avalia de novo.
   */
  afterSend(db: Db, input: Omit<SendSignalInput, 'at'>): Promise<PauseDecision | null>;
  /**
   * Sinais de conexão de uma entrega do fornecedor, dentro da transação do consumidor. Devolve
   * quantos entraram; com algum, o consumidor chama `evaluate` depois do commit.
   */
  recordEvents: typeof recordConnectionSignals;
  /** Conta os sinais da conta e pausa se algum passou do limiar. Alerta depois do commit. */
  evaluate(db: Db, tenantId: string): Promise<PauseDecision | null>;
}

export function createKillSwitch(deps: KillSwitchDeps = {}): KillSwitch {
  const config = deps.config ?? KILL_SWITCH_CONFIG;
  const alerter = deps.alerter ?? sentryAlerter;
  const logger = deps.logger ?? consoleAbuseLogger;
  const now = deps.now ?? (() => new Date());

  async function evaluate(db: Db, tenantId: string): Promise<PauseDecision | null> {
    const at = now();
    const decision = await db.withTenant(tenantId, (tx) => evaluateInTx(tx, config, tenantId, at));
    if (!decision) return null;
    logger({
      level: 'warn',
      event: 'abuse_tenant_paused',
      tenant_id: tenantId,
      signal: decision.signal,
      observed: decision.observed,
      threshold: decision.threshold,
    });
    try {
      await alerter.paused(decision);
    } catch (error) {
      // A pausa já valeu; o alerta perdido fica no log (que também é crítico).
      logger({
        level: 'error',
        event: 'abuse_alert_failed',
        tenant_id: tenantId,
        signal: decision.signal,
        error_name: errorName(error),
      });
    }
    return decision;
  }

  return {
    config,
    recordEvents: recordConnectionSignals,
    evaluate,
    async afterSend(db, input) {
      try {
        const recorded = await db.withTenant(input.tenantId, (tx) =>
          recordSendSignals(tx, config, { ...input, at: now() }),
        );
        if (!recorded.newNumber && !recorded.groupBroadcast) return null;
        return await evaluate(db, input.tenantId);
      } catch (error) {
        logger({
          level: 'error',
          event: 'abuse_send_signal_failed',
          tenant_id: input.tenantId,
          error_name: errorName(error),
        });
        return null;
      }
    },
  };
}

async function evaluateInTx(
  tx: TenantTx,
  config: KillSwitchConfig,
  tenantId: string,
  at: Date,
): Promise<PauseDecision | null> {
  const [tenant] = await tx.query<{ status: string; resumed_at: Date | string | null }>(
    `SELECT t.status,
            (SELECT max(p.resumed_at) FROM abuse_pauses p WHERE p.tenant_id = t.id) AS resumed_at
       FROM tenants t WHERE t.id = $1 FOR UPDATE`,
    [tenantId],
  );
  // Já pausada (por aqui ou por outro motivo): nada a fazer.
  if (tenant?.status !== 'active') return null;
  const resumedAt = tenant.resumed_at === null ? null : new Date(tenant.resumed_at);

  // Sinal velho não conta mais: sai da tabela (por conta, pelo índice da janela).
  await tx.query('DELETE FROM abuse_signals WHERE tenant_id = $1 AND occurred_at < $2', [
    tenantId,
    new Date(at.getTime() - retentionMs(config)).toISOString(),
  ]);

  for (const [kind, rule] of rulesOf(config)) {
    const windowStart = at.getTime() - rule.windowMs;
    const since = new Date(Math.max(windowStart, resumedAt?.getTime() ?? windowStart));
    const observed = await countSignals(tx, tenantId, kind, since);
    if (observed < rule.pauseAt) continue;

    const paused = await tx.query(
      `UPDATE tenants SET status = 'suspended', updated_at = $2
        WHERE id = $1 AND status = 'active' RETURNING id`,
      [tenantId, at.toISOString()],
    );
    if (paused.length === 0) return null;
    await tx.query(
      `INSERT INTO abuse_pauses (tenant_id, signal, observed, threshold, window_seconds, paused_at)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [tenantId, kind, observed, rule.pauseAt, Math.round(rule.windowMs / 1000), at.toISOString()],
    );
    return {
      tenantId,
      signal: kind,
      observed,
      threshold: rule.pauseAt,
      windowMs: rule.windowMs,
      pausedAt: at,
    };
  }
  return null;
}

/** Contagem de um tipo de sinal desde `since`. Aviso em grupo: o texto que foi a mais grupos. */
async function countSignals(
  tx: TenantTx,
  tenantId: string,
  kind: SignalKind,
  since: Date,
): Promise<number> {
  const sql =
    kind === 'group_broadcast'
      ? `SELECT COALESCE(max(n), 0)::int AS n FROM (
           SELECT count(*) AS n FROM abuse_signals
            WHERE tenant_id = $1 AND kind = $2 AND occurred_at >= $3
            GROUP BY content_hash
         ) per_text`
      : `SELECT count(*)::int AS n FROM abuse_signals
          WHERE tenant_id = $1 AND kind = $2 AND occurred_at >= $3`;
  const [row] = await tx.query<{ n: number }>(sql, [tenantId, kind, since.toISOString()]);
  return Number(row?.n ?? 0);
}

export interface ResumeInput {
  /** Quem despausou: o id do operador no admin (F6-06). Nunca e-mail de cliente. */
  readonly resumedBy: string;
  /** Relógio, para os testes. */
  readonly now?: Date;
}

export interface ResumeResult {
  /** `true` se havia pausa do kill-switch aberta e a conta voltou a `active`. */
  readonly resumed: boolean;
}

/**
 * Despausa a conta (o caminho do admin, F6-06): fecha a pausa aberta e volta a conta para
 * `active`. Só desfaz pausa do kill-switch: sem pausa aberta, não mexe no status da conta. Os
 * sinais de antes da despausa deixam de contar.
 */
export async function resumeTenant(
  db: Db,
  tenantId: string,
  input: ResumeInput,
): Promise<ResumeResult> {
  const by = input.resumedBy.trim();
  if (by.length === 0 || by.length > 200) {
    throw new Error('abuse: resumedBy precisa ter de 1 a 200 caracteres');
  }
  const at = (input.now ?? new Date()).toISOString();
  return db.withTenant(tenantId, async (tx) => {
    const closed = await tx.query(
      `UPDATE abuse_pauses SET resumed_at = GREATEST($2::timestamptz, paused_at), resumed_by = $3
        WHERE tenant_id = $1 AND resumed_at IS NULL RETURNING id`,
      [tenantId, at, by],
    );
    if (closed.length === 0) return { resumed: false };
    await tx.query(
      `UPDATE tenants SET status = 'active', updated_at = $2
        WHERE id = $1 AND status = 'suspended'`,
      [tenantId, at],
    );
    return { resumed: true };
  });
}

/** Pausa aberta da conta, para o admin (F6-06) e a faixa do painel. `null` se não há. */
export async function openPause(
  db: Db,
  tenantId: string,
): Promise<(Omit<PauseDecision, 'windowMs'> & { readonly windowSeconds: number }) | null> {
  const [row] = await db.withTenant(tenantId, (tx) =>
    tx.query<{
      signal: SignalKind;
      observed: number;
      threshold: number;
      window_seconds: number;
      paused_at: Date | string;
    }>(
      `SELECT signal, observed, threshold, window_seconds, paused_at FROM abuse_pauses
        WHERE tenant_id = $1 AND resumed_at IS NULL`,
      [tenantId],
    ),
  );
  if (!row) return null;
  return {
    tenantId,
    signal: row.signal,
    observed: Number(row.observed),
    threshold: Number(row.threshold),
    windowSeconds: Number(row.window_seconds),
    pausedAt: new Date(row.paused_at),
  };
}

function errorName(error: unknown): string {
  return error instanceof Error ? error.name : typeof error;
}
