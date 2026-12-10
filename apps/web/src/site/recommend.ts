// Recomendador "Quantos números você vai conectar?" (D-09, D-10, D-85; quadros 06 e S4).
// A conta é sempre o total do mês: plano + extras a R$ 39,90. Ganha o total mais barato.
// Tudo em centavos, para não arredondar errado.
//
// A fatia F1-02 traz esta mesma conta como função pura em `@zapet/pricing`. Quando ela
// estiver no main, este arquivo passa a só reexportar de lá.

export type PlanId = 'solo' | 'builder' | 'constructor' | 'agencia';

export const PLAN_NAMES: Record<PlanId, string> = {
  solo: 'Solo',
  builder: 'Builder',
  constructor: 'Constructor',
  agencia: 'Agência',
};

export const MIN_NUMBERS = 1;
/** A partir daqui o plano é o Agência, com preço combinado (sem valor em tela, D-85). */
export const AGENCY_FROM = 50;

const EXTRA_CENTS = 3990;
const PAID_PLANS = [
  { id: 'solo', cents: 3700, included: 1 },
  { id: 'builder', cents: 9700, included: 3 },
  { id: 'constructor', cents: 24700, included: 10 },
] as const satisfies readonly { id: PlanId; cents: number; included: number }[];

export interface Recommendation {
  plan: PlanId;
  /** Números extras somados ao plano. */
  extras: number;
  /** Frase em destaque. */
  headline: string;
  /** Resto da frase, em texto normal. */
  detail: string;
}

/** "R$ 37", "R$ 76,90", "R$ 1.803,10". */
export function brl(cents: number): string {
  const rounded = Math.round(cents);
  const reais = Math.floor(rounded / 100)
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  const rest = rounded % 100;
  return rest === 0 ? `R$ ${reais}` : `R$ ${reais},${rest.toString().padStart(2, '0')}`;
}

export function clampNumbers(n: number): number {
  if (!Number.isFinite(n)) return MIN_NUMBERS;
  return Math.min(AGENCY_FROM, Math.max(MIN_NUMBERS, Math.trunc(n)));
}

export function recommend(numbers: number): Recommendation {
  const n = clampNumbers(numbers);
  if (n >= AGENCY_FROM) {
    return {
      plan: 'agencia',
      extras: 0,
      headline: `Com ${AGENCY_FROM}+ números, o plano é o Agência`,
      detail: ', com preço combinado por volume. Fale com a gente.',
    };
  }

  const options = PAID_PLANS.map((plan) => {
    const extras = Math.max(0, n - plan.included);
    return { ...plan, extras, total: plan.cents + extras * EXTRA_CENTS };
  });
  const totalOf = (id: PlanId): number => options.find((o) => o.id === id)?.total ?? 0;
  const best = options.reduce((a, b) => (b.total < a.total ? b : a));

  const plural = best.extras > 1 ? 's' : '';
  const extrasText = best.extras > 0 ? ` + ${best.extras} número${plural} extra${plural}` : '';

  let tail = '';
  if (best.id === 'builder' && best.extras > 0) {
    tail = ` Sai ${brl(totalOf('constructor') - best.total)} mais barato que o Constructor.`;
  }
  if (best.id === 'constructor' && n < 10) {
    tail = ` O Builder com extras daria ${brl(totalOf('builder'))}; aqui sobram ${10 - n} vagas.`;
  }
  if (best.id === 'constructor' && n > 10) tail = ' Acima de 10, vale conversar sobre o Agência.';
  if (best.id === 'solo' && best.extras > 0) tail = ' O Builder custa R$ 97 e já vem com 3.';
  if (best.id === 'builder' && best.extras === 0 && n < 3) {
    const left = 3 - n;
    tail = ` Sobra${left > 1 ? 'm' : ''} ${left} vaga${left > 1 ? 's' : ''} para crescer.`;
  }

  return {
    plan: best.id,
    extras: best.extras,
    headline: `${PLAN_NAMES[best.id]}${extrasText}: ${brl(best.total)}/mês`,
    detail: `, ${brl(best.total / n)} por número.${tail}`,
  };
}

/** Selo do plano em destaque nos cards. */
export function recommendedBadge(extras: number): string {
  if (extras <= 0) return 'Recomendado para você';
  return `Recomendado + ${extras} extra${extras > 1 ? 's' : ''}`;
}
