// Modelo de planos, franquia e extras (D-09, D-10, D-45, D-85, D-86).
// Funções puras: preços e franquias vêm de `@zapet/pricing`, nada é repetido aqui. Valores em
// centavos inteiros. A persistência (assinatura, extras comprados e o teto com trava de linha)
// fica em `@zapet/db`.
import { EXTRA_INSTANCE_CENTS, PLANS, type PlanId, type SelfServePlanId } from '@zapet/pricing';
import { MIN_CHARGE_CENTS } from './abacatepay/gateway.js';

/** Extras que uma conta compra sozinha. Acima disso, só depois de análise (D-86). */
export const MAX_EXTRAS_WITHOUT_REVIEW = 5;

/** Contrato do Agência: franquia e preço combinados com vendas (D-85). */
export interface AgencyContract {
  readonly included: number;
  readonly monthlyCents: number;
}

/** Estado do plano de uma conta. A franquia é da conta inteira (D-13). */
export interface PlanState {
  readonly plan: PlanId;
  /** Só no Agência. */
  readonly agency?: AgencyContract | null;
  /** Extras pagos e ativos (comprados, ou vindos de um downgrade, D-45). */
  readonly extras: number;
  /** Teto de extras que a conta compra sozinha. `MAX_EXTRAS_WITHOUT_REVIEW`, ou mais após análise. */
  readonly extrasLimit: number;
}

/** O que a conta tem em uso agora. */
export interface PlanUsage {
  /** Instâncias reais (modo `live`). As de teste (sandbox) não contam na franquia. */
  readonly liveInstances: number;
  /** Compras de extra aguardando pagamento: já ocupam lugar no teto. */
  readonly pendingExtras: number;
}

/**
 * Resultado de "posso criar mais uma instância real?".
 * - `included`: cabe na franquia mais os extras já pagos.
 * - `extra_required`: precisa comprar um extra, pago antes de liberar (D-86).
 * - `extras_limit_reached`: o teto de extras sem análise foi atingido (D-86).
 * - `contact_sales`: Agência acima do contrato; muda pelo admin, não no autoatendimento.
 */
export type NewInstanceDecision =
  | { readonly kind: 'included'; readonly allowance: number }
  | { readonly kind: 'extra_required'; readonly allowance: number; readonly extraCents: number }
  | { readonly kind: 'extras_limit_reached'; readonly allowance: number; readonly limit: number }
  | { readonly kind: 'contact_sales'; readonly allowance: number };

function selfServePlan(id: SelfServePlanId) {
  const plan = PLANS.find((p) => p.id === id);
  if (!plan) throw new RangeError(`Plano desconhecido: ${id}.`);
  return plan;
}

function assertCount(n: number, what: string): void {
  if (!Number.isInteger(n) || n < 0) {
    throw new RangeError(`${what} precisa ser inteiro e não negativo.`);
  }
}

function agencyContract(state: Pick<PlanState, 'agency'>): AgencyContract {
  const c = state.agency;
  if (!c || !Number.isInteger(c.included) || c.included < 1) {
    throw new RangeError('Agência sem contrato válido.');
  }
  if (!Number.isInteger(c.monthlyCents) || c.monthlyCents < 1) {
    throw new RangeError('Agência sem contrato válido.');
  }
  return c;
}

function assertState(state: PlanState): void {
  assertCount(state.extras, 'extras');
  assertCount(state.extrasLimit, 'extrasLimit');
}

/** Instâncias incluídas no plano, sem extras (D-09; Agência pelo contrato). */
export function includedInstances(state: Pick<PlanState, 'plan' | 'agency'>): number {
  if (state.plan === 'agency') return agencyContract(state).included;
  return selfServePlan(state.plan).included;
}

/** Instâncias reais que a conta pode ter: franquia mais extras pagos. */
export function instanceAllowance(state: PlanState): number {
  assertState(state);
  return includedInstances(state) + state.extras;
}

/** Preço do plano sem extras, em centavos. */
export function planMonthlyCents(state: Pick<PlanState, 'plan' | 'agency'>): number {
  if (state.plan === 'agency') return agencyContract(state).monthlyCents;
  return selfServePlan(state.plan).monthlyCents;
}

/** Total do mês: plano mais extras a R$ 39,90 cada (D-10). */
export function monthlyTotalCents(state: PlanState): number {
  assertState(state);
  return planMonthlyCents(state) + state.extras * EXTRA_INSTANCE_CENTS;
}

/** Extras necessários para `liveInstances` caberem no plano. No downgrade, o excedente vira extra (D-45). */
export function requiredExtras(
  state: Pick<PlanState, 'plan' | 'agency'>,
  liveInstances: number,
): number {
  assertCount(liveInstances, 'liveInstances');
  return Math.max(0, liveInstances - includedInstances(state));
}

/**
 * Decide se a conta pode criar mais uma instância real. Sem I/O: o chamador lê o estado com a
 * linha da assinatura travada, para duas criações ao mesmo tempo não passarem do teto.
 *
 * O teto (D-86) limita a compra de extras novos, contando os pendentes. Extras que vieram de um
 * downgrade (D-45) continuam valendo mesmo acima do teto; só impedem comprar outros.
 */
export function decideNewInstance(state: PlanState, usage: PlanUsage): NewInstanceDecision {
  assertState(state);
  assertCount(usage.liveInstances, 'liveInstances');
  assertCount(usage.pendingExtras, 'pendingExtras');
  const allowance = instanceAllowance(state);
  if (usage.liveInstances < allowance) return { kind: 'included', allowance };
  if (state.plan === 'agency') return { kind: 'contact_sales', allowance };
  if (state.extras + usage.pendingExtras >= state.extrasLimit) {
    return { kind: 'extras_limit_reached', allowance, limit: state.extrasLimit };
  }
  return { kind: 'extra_required', allowance, extraCents: EXTRA_INSTANCE_CENTS };
}

const DAY_MS = 86_400_000;

/**
 * Pró-rata do extra comprado no meio do ciclo (D-10): R$ 39,90 vezes os dias que faltam sobre os
 * dias do ciclo. Dia começado conta inteiro. Nunca abaixo de R$ 1,00 (mínimo dos gateways) nem
 * acima do valor cheio.
 */
export function proratedExtraCents(cycle: {
  readonly start: Date;
  readonly end: Date;
  readonly at: Date;
}): number {
  const start = cycle.start.getTime();
  const end = cycle.end.getTime();
  const at = cycle.at.getTime();
  if (![start, end, at].every(Number.isFinite) || end <= start) {
    throw new RangeError('Ciclo de cobrança inválido.');
  }
  if (at < start || at >= end) {
    throw new RangeError('A compra precisa cair dentro do ciclo.');
  }
  const totalDays = Math.max(1, Math.round((end - start) / DAY_MS));
  const remainingDays = Math.min(totalDays, Math.ceil((end - at) / DAY_MS));
  const cents = Math.round((EXTRA_INSTANCE_CENTS * remainingDays) / totalDays);
  return Math.min(EXTRA_INSTANCE_CENTS, Math.max(MIN_CHARGE_CENTS, cents));
}
