// Modelo de planos, franquia, extras e add-on de retenção (D-133, D-134, D-140, D-45, D-85, D-86).
// Funções puras: preços, franquias e unitários vêm de `@zapet/pricing`, nada é repetido aqui.
// Valores em centavos inteiros. A persistência (assinatura, extras comprados e o teto com trava
// de linha) fica em `@zapet/db`.
import {
  agencyUnitCents,
  BASE_RETENTION_DAYS,
  getPlan,
  isRetentionDays,
  MAX_EXTRAS_WITHOUT_REVIEW,
  type PlanId,
  type RetentionDays,
  retentionAddonCents,
  unitCents,
} from '@zapet/pricing';
import { MIN_CHARGE_CENTS } from './abacatepay/gateway.js';

/** Extras que uma conta compra sozinha (D-86, D-134). Mora no `@zapet/pricing`, que o recomendador também usa. */
export { MAX_EXTRAS_WITHOUT_REVIEW };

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
  /** Só no API: números contratados, em quantidade livre (D-133). */
  readonly quantity?: number | null;
  /** Extras pagos e ativos (comprados, ou vindos de um downgrade, D-45). */
  readonly extras: number;
  /** Teto de extras que a conta compra sozinha. `MAX_EXTRAS_WITHOUT_REVIEW`, ou mais após análise. */
  readonly extrasLimit: number;
  /** Dias de histórico para todos os números do plano (D-140). Sem valor, a base de 7. */
  readonly retentionDays?: RetentionDays;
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
 * - `extra_required`: precisa comprar um número extra pelo unitário do plano, pago antes de
 *   liberar (D-134, D-86).
 * - `extras_limit_reached`: o teto de extras sem análise foi atingido (D-86).
 * - `contact_sales`: Agência acima do contrato; muda pelo admin, não no autoatendimento.
 */
export type NewInstanceDecision =
  | { readonly kind: 'included'; readonly allowance: number }
  | {
      readonly kind: 'extra_required';
      readonly allowance: number;
      /** Unitário do plano, por mês (D-134). */
      readonly extraCents: number;
      /** Nome do plano, para o texto: "pelo unitário do plano API". */
      readonly planName: string;
    }
  | { readonly kind: 'extras_limit_reached'; readonly allowance: number; readonly limit: number }
  | { readonly kind: 'contact_sales'; readonly allowance: number };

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

function apiQuantity(state: Pick<PlanState, 'quantity'>): number {
  const q = state.quantity;
  if (typeof q !== 'number' || !Number.isInteger(q) || q < 1) {
    throw new RangeError('Plano API sem quantidade de números válida.');
  }
  return q;
}

function retentionOf(state: Pick<PlanState, 'retentionDays'>): RetentionDays {
  const days = state.retentionDays ?? BASE_RETENTION_DAYS;
  if (!isRetentionDays(days)) throw new RangeError('Retenção inválida.');
  return days;
}

function assertState(state: PlanState): void {
  assertCount(state.extras, 'extras');
  assertCount(state.extrasLimit, 'extrasLimit');
}

/** Nome do plano para textos ("API", "Agentes 3", "Agência"). */
export function planName(plan: PlanId): string {
  return plan === 'agency' ? 'Agência' : getPlan(plan).name;
}

/** Instâncias incluídas no plano, sem extras (D-133; API pela quantidade; Agência pelo contrato). */
export function includedInstances(state: Pick<PlanState, 'plan' | 'agency' | 'quantity'>): number {
  if (state.plan === 'agency') return agencyContract(state).included;
  if (state.plan === 'api') return apiQuantity(state);
  return getPlan(state.plan).included;
}

/** Instâncias reais que a conta pode ter: franquia mais extras pagos. */
export function instanceAllowance(state: PlanState): number {
  assertState(state);
  return includedInstances(state) + state.extras;
}

/** Preço do plano sem extras nem add-on, em centavos. */
export function planMonthlyCents(state: Pick<PlanState, 'plan' | 'agency' | 'quantity'>): number {
  if (state.plan === 'agency') return agencyContract(state).monthlyCents;
  if (state.plan === 'api') return apiQuantity(state) * getPlan('api').monthlyCents;
  return getPlan(state.plan).monthlyCents;
}

/** Preço de um número extra: o unitário do plano (D-134); no Agência, o do contrato. */
export function extraUnitCents(state: Pick<PlanState, 'plan' | 'agency'>): number {
  if (state.plan === 'agency') return agencyUnitCents(agencyContract(state));
  return unitCents(state.plan);
}

/** Add-on de retenção do mês (D-140): vale para todos os números, preço único. */
export function retentionMonthlyCents(state: Pick<PlanState, 'retentionDays'>): number {
  return retentionAddonCents(retentionOf(state));
}

/** Total do mês: plano, extras pelo unitário (D-134) e add-on de retenção (D-140). */
export function monthlyTotalCents(state: PlanState): number {
  assertState(state);
  return (
    planMonthlyCents(state) + state.extras * extraUnitCents(state) + retentionMonthlyCents(state)
  );
}

/** Extras necessários para `liveInstances` caberem no plano. No downgrade, o excedente vira extra (D-45). */
export function requiredExtras(
  state: Pick<PlanState, 'plan' | 'agency' | 'quantity'>,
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
  return {
    kind: 'extra_required',
    allowance,
    extraCents: extraUnitCents(state),
    planName: planName(state.plan),
  };
}

const DAY_MS = 86_400_000;

/**
 * Pró-rata do número extra comprado no meio do ciclo (D-134): o unitário do plano vezes os dias
 * que faltam sobre os dias do ciclo. Dia começado conta inteiro. Nunca abaixo de R$ 1,00 (mínimo
 * dos gateways) nem acima do valor cheio.
 */
export function proratedExtraCents(cycle: {
  /** Unitário do plano, de `extraUnitCents`. */
  readonly unitCents: number;
  readonly start: Date;
  readonly end: Date;
  readonly at: Date;
}): number {
  const full = cycle.unitCents;
  if (!Number.isInteger(full) || full < 1) throw new RangeError('Unitário inválido.');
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
  const cents = Math.round((full * remainingDays) / totalDays);
  return Math.min(full, Math.max(MIN_CHARGE_CENTS, cents));
}
