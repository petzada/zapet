// Funil de ativação (F2-13, D-70, D-104): cadastro → instância de teste → 1ª mensagem → 1º webhook
// → número real → pago, em tabela própria (`funnel_events`, migration 0008). Só o primeiro de
// cada passo conta. Nada de dado pessoal: tenant, passo, data e canal.
//
// - `recordFunnelStep`: grava um marco (idempotente). Quem está numa requisição usa
//   `trackFunnel` (track.ts), que grava em segundo plano e nunca derruba a requisição.
// - `loadFunnel`: o funil de uma conta, com o tempo de cada passo desde o cadastro (o "tempo até
//   a 1ª mensagem" da North Star). É o que o Início (F2-15) lê, via `inicioProgress`.
// - `funnelSummary`: o agregado do admin (D-104), sem id de conta.
//
// `signup` e `real_number` o próprio banco grava (triggers da migration); os outros passos vêm da
// aplicação: `test_instance` e `first_message`/`live_message` pela API (F2-13), `first_webhook`
// pela entrega de webhooks (F2-10) e `paid` pelo checkout (F4).
import type { Db } from '@zapet/db';
import type postgres from 'postgres';

export const FUNNEL_STEPS = [
  'signup',
  'test_instance',
  'first_message',
  'first_webhook',
  'real_number',
  'live_message',
  'paid',
] as const;

export type FunnelStep = (typeof FUNNEL_STEPS)[number];

/** Por onde o passo aconteceu: tela do painel, API do app ou agente pelo MCP. */
export type FunnelVia = 'panel' | 'api' | 'mcp';

/** Só na 1ª mensagem: chegou num WhatsApp de verdade (D-82) ou ficou simulada no sandbox. */
export type FunnelDelivery = 'real' | 'simulated';

/** Meta da North Star (D-70): 1ª mensagem em menos de 5 minutos. */
export const FIRST_MESSAGE_TARGET_SECONDS = 5 * 60;

/** Tamanho máximo do nome do agente (coluna `agent`). */
const AGENT_MAX = 60;

export interface FunnelEvent {
  readonly tenantId: string;
  readonly step: FunnelStep;
  /** Uuid interno do projeto onde aconteceu, se houver. */
  readonly projectId?: string | null;
  readonly via?: FunnelVia | null;
  /** Nome da ferramenta no MCP (ex.: "Cursor"). Ignorado fora de `via: 'mcp'`. */
  readonly agent?: string | null;
  /** Ignorado fora de `first_message`. */
  readonly delivery?: FunnelDelivery | null;
  /** Quando aconteceu. Padrão: agora, no relógio do banco. */
  readonly at?: Date | null;
}

export interface FunnelMark {
  readonly at: Date;
  /** Segundos desde o cadastro; `null` se o cadastro não está no funil. */
  readonly sinceSignupSeconds: number | null;
  readonly projectId: string | null;
  readonly via: FunnelVia | null;
  readonly agent: string | null;
  readonly delivery: FunnelDelivery | null;
}

export interface TenantFunnel {
  readonly tenantId: string;
  readonly signupAt: Date | null;
  readonly steps: Partial<Record<FunnelStep, FunnelMark>>;
  /** Tempo até a 1ª mensagem (North Star, D-70), em segundos. `null` enquanto não houver. */
  readonly timeToFirstMessageSeconds: number | null;
}

/**
 * Grava o marco de um passo. Só o primeiro de cada passo por conta fica; os seguintes não mudam
 * nada. Devolve `true` se este foi o primeiro. Lança se o banco falhar (quem chama decide).
 */
export async function recordFunnelStep(db: Db, event: FunnelEvent): Promise<boolean> {
  const via = event.via ?? null;
  const agent = via === 'mcp' ? cleanAgent(event.agent) : null;
  const delivery = event.step === 'first_message' ? (event.delivery ?? null) : null;
  const rows = await db.withTenant(event.tenantId, (tx) =>
    tx.query(
      `INSERT INTO funnel_events (tenant_id, step, occurred_at, project_id, via, agent, delivery)
       VALUES ($1, $2, COALESCE($3::timestamptz, now()), $4, $5, $6, $7)
       ON CONFLICT (tenant_id, step) DO NOTHING
       RETURNING step`,
      [
        event.tenantId,
        event.step,
        event.at ? event.at.toISOString() : null,
        event.projectId ?? null,
        via,
        agent,
        delivery,
      ],
    ),
  );
  return rows.length > 0;
}

type MarkRow = {
  step: FunnelStep;
  occurred_at: Date | string;
  project_id: string | null;
  via: FunnelVia | null;
  agent: string | null;
  delivery: FunnelDelivery | null;
};

/** O funil de uma conta, no tenant dela (RLS + filtro por `tenant_id`). */
export async function loadFunnel(db: Db, tenantId: string): Promise<TenantFunnel> {
  const rows = await db.withTenant(tenantId, (tx) =>
    tx.query<MarkRow>(
      `SELECT step, occurred_at, project_id, via, agent, delivery FROM funnel_events
        WHERE tenant_id = $1`,
      [tenantId],
    ),
  );
  const signupRow = rows.find((row) => row.step === 'signup');
  const signupAt = signupRow ? new Date(signupRow.occurred_at) : null;
  const steps: Partial<Record<FunnelStep, FunnelMark>> = {};
  for (const row of rows) {
    if (!FUNNEL_STEPS.includes(row.step)) continue;
    const at = new Date(row.occurred_at);
    steps[row.step] = {
      at,
      sinceSignupSeconds: signupAt ? secondsBetween(signupAt, at) : null,
      projectId: row.project_id === null ? null : String(row.project_id),
      via: row.via,
      agent: row.agent,
      delivery: row.delivery,
    };
  }
  return {
    tenantId,
    signupAt,
    steps,
    timeToFirstMessageSeconds: steps.first_message?.sinceSignupSeconds ?? null,
  };
}

// ---------------------------------------------------------------------------------------------
// Início (F2-15): o mesmo formato de `apps/dashboard/src/inicio/api.ts` (`InicioSnapshot`).

/** Passos do checklist do Início, na ordem da tela. */
export type InicioStepId =
  | 'instance'
  | 'first_message'
  | 'first_webhook'
  | 'real_number'
  | 'production';

/** Passo do checklist ← passo do funil. "Produção" é a 1ª mensagem por instância de produção. */
export const INICIO_STEP_SOURCE: Readonly<Record<InicioStepId, FunnelStep>> = {
  instance: 'test_instance',
  first_message: 'first_message',
  first_webhook: 'first_webhook',
  real_number: 'real_number',
  production: 'live_message',
};

export interface InicioStepDone {
  /** Data ISO do evento que concluiu o passo. */
  readonly at: string;
  readonly via?: FunnelVia;
  readonly agent?: string;
}

export interface InicioProgress {
  /** Data ISO do cadastro, de onde conta o tempo até a 1ª mensagem; `null` se não houver. */
  readonly startedAt: string | null;
  readonly steps: Partial<Record<InicioStepId, InicioStepDone>>;
  readonly firstMessageDelivery?: FunnelDelivery;
}

/** Andamento do checklist do Início a partir do funil (sem campos `undefined`). */
export function inicioProgress(funnel: TenantFunnel): InicioProgress {
  const steps: Partial<Record<InicioStepId, InicioStepDone>> = {};
  for (const [id, source] of Object.entries(INICIO_STEP_SOURCE) as [InicioStepId, FunnelStep][]) {
    const mark = funnel.steps[source];
    if (!mark) continue;
    steps[id] = {
      at: mark.at.toISOString(),
      ...(mark.via && { via: mark.via }),
      ...(mark.agent && { agent: mark.agent }),
    };
  }
  const delivery = funnel.steps.first_message?.delivery;
  return {
    startedAt: funnel.signupAt?.toISOString() ?? null,
    steps,
    ...(delivery && { firstMessageDelivery: delivery }),
  };
}

// ---------------------------------------------------------------------------------------------
// Admin (D-104): agregado por janela de cadastro. Nenhum id de conta sai daqui.

export interface FunnelSummaryRow {
  readonly step: FunnelStep;
  /** Contas da janela que chegaram ao passo. */
  readonly reached: number;
  /** Mediana do tempo desde o cadastro, em segundos; `null` se ninguém chegou. */
  readonly medianSeconds: number | null;
  /** Contas que chegaram ao passo em até `targetSeconds` do cadastro. */
  readonly withinTarget: number;
}

export interface FunnelSummaryInput {
  /** Início da janela de cadastro (inclusivo). */
  readonly from: Date;
  /** Fim da janela de cadastro (exclusivo). */
  readonly to: Date;
  /** Padrão: 5 minutos (D-70). */
  readonly targetSeconds?: number;
}

/**
 * Funil agregado das contas cadastradas na janela. Roda fora de tenant, pela função
 * `app.funnel_summary` (SECURITY DEFINER, devolve só números). Para o admin (F6).
 */
export async function funnelSummary(
  sql: postgres.Sql,
  input: FunnelSummaryInput,
): Promise<FunnelSummaryRow[]> {
  const rows = await sql.unsafe(
    'SELECT step, reached, median_seconds, within_target FROM app.funnel_summary($1, $2, $3)',
    [
      input.from.toISOString(),
      input.to.toISOString(),
      Math.trunc(input.targetSeconds ?? FIRST_MESSAGE_TARGET_SECONDS),
    ],
  );
  return rows.map((row) => ({
    step: row.step as FunnelStep,
    reached: Number(row.reached),
    medianSeconds: row.median_seconds === null ? null : Number(row.median_seconds),
    withinTarget: Number(row.within_target),
  }));
}

function secondsBetween(from: Date, to: Date): number {
  return Math.max(0, (to.getTime() - from.getTime()) / 1000);
}

function cleanAgent(agent: string | null | undefined): string | null {
  const trimmed = agent?.trim();
  return trimmed ? trimmed.slice(0, AGENT_MAX) : null;
}
