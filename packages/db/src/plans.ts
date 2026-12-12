// Plano da conta, franquia, extras e add-on de retenção no banco (D-133, D-134, D-140, D-45,
// D-86). As regras são as de
// `@zapet/billing` (funções puras sobre `@zapet/pricing`); aqui fica a leitura com a linha da
// assinatura travada, para duas criações ou duas compras ao mesmo tempo não passarem do teto.
// Tudo dentro de `withTenant`, com a RLS valendo (D-56, D-121).
// Direção da dependência: `@zapet/db` usa só as funções puras de `@zapet/billing`; o billing nunca
// importa o db (seria ciclo). Quem junta gateway e banco é `apps/api/billing`.
import {
  type AgencyContract,
  decideNewInstance,
  MAX_EXTRAS_WITHOUT_REVIEW,
  type NewInstanceDecision,
  type PlanState,
  type PlanUsage,
  requiredExtras,
} from '@zapet/billing';
import {
  BASE_RETENTION_DAYS,
  isRetentionDays,
  type PlanId,
  type RetentionDays,
} from '@zapet/pricing';
import { type AgentPlanSync, syncAgentsWithPlan } from './agents.js';
import { type Db, isUuid, type TenantTx } from './client.js';

export type ExtraPurchaseStatus = 'pending' | 'paid' | 'canceled';

export interface ExtraPurchase {
  id: string;
  tenantId: string;
  status: ExtraPurchaseStatus;
  method: 'card' | 'pix';
  amountCents: number;
  chargeKey: string;
  expiresAt: Date;
  paidAt: Date | null;
}

export interface PlanSnapshot {
  state: PlanState;
  usage: PlanUsage;
}

export interface CreateSubscriptionInput {
  plan: PlanId;
  /** Obrigatório no Agência (D-85). */
  agency?: AgencyContract | null;
  /** Obrigatório no API: números contratados, em quantidade livre (D-133). */
  quantity?: number | null;
  /** Dias de histórico (D-140). Padrão: a base de 7. */
  retentionDays?: RetentionDays;
  /** Extras já ativos (downgrade, D-45). Padrão 0. */
  extras?: number;
}

export interface RequestExtraInput {
  method: 'card' | 'pix';
  /** Pró-rata do unitário do plano, de `proratedExtraCents` (@zapet/billing). */
  amountCents: number;
  /** `chargeKey({ purpose: 'extra', ... })`, gravada antes de enviar ao gateway (D-126). */
  chargeKey: string;
  /** Até quando a cobrança pode cair (cartão: minutos; Pix por QR: o prazo do QR). */
  expiresAt: Date;
}

export type RequestExtraResult =
  | { status: 'pending'; purchase: ExtraPurchase }
  /** Ainda cabe na franquia: não precisa comprar extra. */
  | { status: 'not_needed'; decision: NewInstanceDecision }
  | { status: 'extras_limit_reached'; decision: NewInstanceDecision }
  | { status: 'contact_sales'; decision: NewInstanceDecision }
  | { status: 'no_subscription' };

export type ConfirmExtraResult =
  | { status: 'paid'; purchase: ExtraPurchase; extras: number }
  | { status: 'already_paid'; purchase: ExtraPurchase }
  | { status: 'canceled'; purchase: ExtraPurchase }
  | { status: 'not_found' };

interface SubscriptionRow {
  plan: PlanId;
  agency_included: number | null;
  agency_monthly_cents: number | null;
  quantity: number | null;
  extras: number;
  extras_limit: number;
  retention_days: number;
  [key: string]: unknown;
}

interface PurchaseRow {
  id: string;
  tenant_id: string;
  status: ExtraPurchaseStatus;
  method: 'card' | 'pix';
  amount_cents: number;
  charge_key: string;
  expires_at: Date;
  paid_at: Date | null;
  [key: string]: unknown;
}

const SUBSCRIPTION_COLUMNS =
  'plan, agency_included, agency_monthly_cents, quantity, extras, extras_limit, retention_days';

const PURCHASE_COLUMNS =
  'id, tenant_id, status, method, amount_cents, charge_key, expires_at, paid_at';

/** Cria a assinatura da conta com o teto de extras sem análise (D-86). */
export async function createSubscription(
  db: Db,
  tenantId: string,
  input: CreateSubscriptionInput,
): Promise<PlanState> {
  const agency = input.plan === 'agency' ? (input.agency ?? null) : null;
  const quantity = input.plan === 'api' ? (input.quantity ?? null) : null;
  const retentionDays = input.retentionDays ?? BASE_RETENTION_DAYS;
  if (!isRetentionDays(retentionDays)) throw new RangeError('retenção inválida');
  return db.withTenant(tenantId, async (tx) => {
    const [row] = await tx.query<SubscriptionRow>(
      `INSERT INTO subscriptions
         (tenant_id, plan, agency_included, agency_monthly_cents, quantity, extras, extras_limit,
          retention_days)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       RETURNING ${SUBSCRIPTION_COLUMNS}`,
      [
        tenantId,
        input.plan,
        agency?.included ?? null,
        agency?.monthlyCents ?? null,
        quantity,
        input.extras ?? 0,
        MAX_EXTRAS_WITHOUT_REVIEW,
        retentionDays,
      ],
    );
    if (!row) throw new Error('db: assinatura não criada');
    return toState(row);
  });
}

/**
 * Lê plano e uso da conta travando a linha da assinatura (`FOR UPDATE`) até o fim da transação.
 * Use dentro do `withTenant` que cria a instância: quem chega junto espera. `null` sem assinatura.
 */
export async function lockPlan(tx: TenantTx, tenantId: string): Promise<PlanSnapshot | null> {
  return readPlan(tx, tenantId, true);
}

async function readPlan(
  tx: TenantTx,
  tenantId: string,
  lock: boolean,
): Promise<PlanSnapshot | null> {
  const [row] = await tx.query<SubscriptionRow>(
    `SELECT ${SUBSCRIPTION_COLUMNS}
       FROM subscriptions WHERE tenant_id = $1${lock ? ' FOR UPDATE' : ''}`,
    [tenantId],
  );
  if (!row) return null;
  const [usage] = await tx.query<{ live: number; pending: number }>(
    `SELECT
       (SELECT count(*)::int FROM instances WHERE tenant_id = $1 AND mode = 'live') AS live,
       (SELECT count(*)::int FROM extra_purchases
         WHERE tenant_id = $1 AND status = 'pending' AND expires_at > now()) AS pending`,
    [tenantId],
  );
  return {
    state: toState(row),
    usage: { liveInstances: Number(usage?.live ?? 0), pendingExtras: Number(usage?.pending ?? 0) },
  };
}

/** Plano e uso da conta, sem travar (para o painel). `null` sem assinatura. */
export async function loadPlan(db: Db, tenantId: string): Promise<PlanSnapshot | null> {
  return db.withTenant(tenantId, (tx) => readPlan(tx, tenantId, false));
}

/** "Posso criar mais uma instância real?" dentro da transação, com a assinatura travada. */
export async function checkNewInstance(
  tx: TenantTx,
  tenantId: string,
): Promise<NewInstanceDecision | null> {
  const snap = await lockPlan(tx, tenantId);
  return snap ? decideNewInstance(snap.state, snap.usage) : null;
}

/**
 * Abre a compra de um extra (D-86), respeitando o teto com os pendentes contados. A instância só
 * pode ser criada depois de `confirmExtraPurchase`.
 */
export async function requestExtraPurchase(
  db: Db,
  tenantId: string,
  input: RequestExtraInput,
): Promise<RequestExtraResult> {
  return db.withTenant(tenantId, async (tx) => {
    const snap = await lockPlan(tx, tenantId);
    if (!snap) return { status: 'no_subscription' };
    const decision = decideNewInstance(snap.state, snap.usage);
    if (decision.kind === 'included') return { status: 'not_needed', decision };
    if (decision.kind === 'extras_limit_reached')
      return { status: 'extras_limit_reached', decision };
    if (decision.kind === 'contact_sales') return { status: 'contact_sales', decision };
    const [row] = await tx.query<PurchaseRow>(
      `INSERT INTO extra_purchases (tenant_id, method, amount_cents, charge_key, expires_at)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING ${PURCHASE_COLUMNS}`,
      [tenantId, input.method, input.amountCents, input.chargeKey, input.expiresAt],
    );
    if (!row) throw new Error('db: compra de extra não criada');
    return { status: 'pending', purchase: toPurchase(row) };
  });
}

/**
 * O pagamento caiu: a compra vira `paid` e o extra entra na franquia. Idempotente (webhook e
 * conciliação podem chegar os dois). Dinheiro recebido libera mesmo com a pendente vencida. Se a
 * compra já foi cancelada, devolve `canceled` e nada muda: o chamador estorna (D-115).
 */
export async function confirmExtraPurchase(
  db: Db,
  tenantId: string,
  purchaseId: string,
): Promise<ConfirmExtraResult> {
  return db.withTenant(tenantId, async (tx) => {
    await tx.query('SELECT 1 FROM subscriptions WHERE tenant_id = $1 FOR UPDATE', [tenantId]);
    const purchase = await findPurchase(tx, tenantId, purchaseId);
    if (!purchase) return { status: 'not_found' };
    if (purchase.status === 'paid') return { status: 'already_paid', purchase };
    if (purchase.status === 'canceled') return { status: 'canceled', purchase };
    const [paid] = await tx.query<PurchaseRow>(
      `UPDATE extra_purchases SET status = 'paid', paid_at = now()
        WHERE tenant_id = $1 AND id = $2 AND status = 'pending'
        RETURNING ${PURCHASE_COLUMNS}`,
      [tenantId, purchaseId],
    );
    const [sub] = await tx.query<{ extras: number }>(
      `UPDATE subscriptions SET extras = extras + 1, updated_at = now()
        WHERE tenant_id = $1 RETURNING extras`,
      [tenantId],
    );
    if (!paid || !sub) throw new Error('db: confirmação do extra falhou');
    return { status: 'paid', purchase: toPurchase(paid), extras: Number(sub.extras) };
  });
}

/** Cobrança recusada ou desistência: a pendente sai do teto. `false` se não estava pendente. */
export async function cancelExtraPurchase(
  db: Db,
  tenantId: string,
  purchaseId: string,
): Promise<boolean> {
  const rows = await db.withTenant(tenantId, (tx) =>
    tx.query(
      `UPDATE extra_purchases SET status = 'canceled', canceled_at = now()
        WHERE tenant_id = $1 AND id = $2 AND status = 'pending' RETURNING id`,
      [tenantId, purchaseId],
    ),
  );
  return rows.length > 0;
}

/** Teto de extras depois da análise (admin, D-86). */
export async function setExtrasLimit(db: Db, tenantId: string, limit: number): Promise<void> {
  if (!Number.isInteger(limit) || limit < 0) throw new RangeError('teto de extras inválido');
  await db.withTenant(tenantId, (tx) =>
    tx.query(
      'UPDATE subscriptions SET extras_limit = $2, updated_at = now() WHERE tenant_id = $1',
      [tenantId, limit],
    ),
  );
}

/**
 * Add-on de retenção do plano (D-140): 7 (base), 30 ou 90 dias, para todos os números. O preço
 * entra no total do mês por `monthlyTotalCents` (@zapet/billing). Devolve o estado novo, ou
 * `null` sem assinatura.
 */
export async function setRetentionDays(
  db: Db,
  tenantId: string,
  days: RetentionDays,
): Promise<PlanState | null> {
  if (!isRetentionDays(days)) throw new RangeError('retenção inválida');
  const [row] = await db.withTenant(tenantId, (tx) =>
    tx.query<SubscriptionRow>(
      `UPDATE subscriptions SET retention_days = $2, updated_at = now()
        WHERE tenant_id = $1 RETURNING ${SUBSCRIPTION_COLUMNS}`,
      [tenantId, days],
    ),
  );
  return row ? toState(row) : null;
}

export interface ChangePlanInput {
  plan: PlanId;
  /** Obrigatório no Agência (D-85). */
  agency?: AgencyContract | null;
  /** Obrigatório no API: números contratados, em quantidade livre (D-133). */
  quantity?: number | null;
}

export interface ChangePlanResult {
  state: PlanState;
  /** O que aconteceu com os agentes (D-137): no API, todos ficam guardados e desligados. */
  agents: AgentPlanSync;
}

/**
 * Troca o plano da conta (upgrade ou downgrade, D-44, D-45, D-137) numa transação só, com a
 * assinatura travada. Os extras passam a ser os necessários para as instâncias reais caberem no
 * plano novo (no downgrade, o excedente vira extra, D-45). Os agentes acompanham o plano: ao
 * voltar para o API, são desligados e a configuração fica guardada. `null` sem assinatura.
 */
export async function changePlan(
  db: Db,
  tenantId: string,
  input: ChangePlanInput,
): Promise<ChangePlanResult | null> {
  const agency = input.plan === 'agency' ? (input.agency ?? null) : null;
  const quantity = input.plan === 'api' ? (input.quantity ?? null) : null;
  return db.withTenant(tenantId, async (tx) => {
    const snap = await lockPlan(tx, tenantId);
    if (!snap) return null;
    const extras = requiredExtras({ plan: input.plan, agency, quantity }, snap.usage.liveInstances);
    const [row] = await tx.query<SubscriptionRow>(
      `UPDATE subscriptions
          SET plan = $2, agency_included = $3, agency_monthly_cents = $4, quantity = $5,
              extras = $6, updated_at = now()
        WHERE tenant_id = $1
        RETURNING ${SUBSCRIPTION_COLUMNS}`,
      [
        tenantId,
        input.plan,
        agency?.included ?? null,
        agency?.monthlyCents ?? null,
        quantity,
        extras,
      ],
    );
    if (!row) throw new Error('db: troca de plano sem linha');
    const agents = await syncAgentsWithPlan(tx, tenantId, input.plan);
    return { state: toState(row), agents };
  });
}

async function findPurchase(
  tx: TenantTx,
  tenantId: string,
  purchaseId: string,
): Promise<ExtraPurchase | null> {
  if (!isUuid(purchaseId)) return null;
  const [row] = await tx.query<PurchaseRow>(
    `SELECT ${PURCHASE_COLUMNS} FROM extra_purchases WHERE tenant_id = $1 AND id = $2`,
    [tenantId, purchaseId],
  );
  return row ? toPurchase(row) : null;
}

function toState(row: SubscriptionRow): PlanState {
  return {
    plan: row.plan,
    agency:
      row.plan === 'agency'
        ? { included: Number(row.agency_included), monthlyCents: Number(row.agency_monthly_cents) }
        : null,
    quantity: row.plan === 'api' ? Number(row.quantity) : null,
    extras: Number(row.extras),
    extrasLimit: Number(row.extras_limit),
    retentionDays: Number(row.retention_days) as RetentionDays,
  };
}

function toPurchase(row: PurchaseRow): ExtraPurchase {
  return {
    id: String(row.id),
    tenantId: String(row.tenant_id),
    status: row.status,
    method: row.method,
    amountCents: Number(row.amount_cents),
    chargeKey: row.charge_key,
    expiresAt: new Date(row.expires_at),
    paidAt: row.paid_at ? new Date(row.paid_at) : null,
  };
}
