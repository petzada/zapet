// Planos e recomendador de plano (D-09, D-10, D-85).
// Funções puras: nada de I/O, relógio ou aleatoriedade. Valores sempre em centavos.

export type PlanId = 'solo' | 'builder' | 'constructor' | 'agency';
export type SelfServePlanId = Exclude<PlanId, 'agency'>;

export interface SelfServePlan {
  readonly id: SelfServePlanId;
  readonly name: string;
  /** Instâncias incluídas na franquia. */
  readonly included: number;
  /** Preço mensal em centavos. */
  readonly monthlyCents: number;
}

/** Tabela de planos da D-09. O Agência não tem preço público (D-85). */
export const PLANS: readonly SelfServePlan[] = [
  { id: 'solo', name: 'Solo', included: 1, monthlyCents: 3700 },
  { id: 'builder', name: 'Builder', included: 3, monthlyCents: 9700 },
  { id: 'constructor', name: 'Constructor', included: 10, monthlyCents: 24700 },
];

export const AGENCY_NAME = 'Agência';

/** Instância acima da franquia: R$ 39,90 fixo por mês (D-10). */
export const EXTRA_INSTANCE_CENTS = 3990;

/** Menor quantidade aceita pelo recomendador. */
export const MIN_NUMBERS = 1;

/** A partir daqui o recomendador indica o Agência, sem preço (D-85). */
export const AGENCY_FROM = 50;

/** Trecho de texto; `strong` marca o que a tela mostra em negrito. */
export interface TextSegment {
  readonly text: string;
  readonly strong: boolean;
}

export interface PlanOption {
  readonly plan: SelfServePlanId;
  readonly name: string;
  readonly extras: number;
  readonly totalCents: number;
}

export interface SelfServeRecommendation {
  readonly kind: 'self_serve';
  readonly numbers: number;
  readonly plan: SelfServePlanId;
  readonly name: string;
  readonly extras: number;
  /** Total do mês (plano + extras), em centavos. */
  readonly totalCents: number;
  /** Total dividido pelos números, arredondado ao centavo. */
  readonly perNumberCents: number;
  /** Todas as opções de autoatendimento, da mais barata para a mais cara. */
  readonly options: readonly PlanOption[];
  readonly segments: readonly TextSegment[];
  readonly text: string;
}

export interface AgencyRecommendation {
  readonly kind: 'agency';
  readonly numbers: number;
  readonly plan: 'agency';
  readonly name: string;
  readonly cta: string;
  readonly segments: readonly TextSegment[];
  readonly text: string;
}

export type Recommendation = SelfServeRecommendation | AgencyRecommendation;

/** Formata centavos em reais no padrão do design: "R$ 37", "R$ 136,90", "R$ 1.803,10". */
export function formatBRL(cents: number): string {
  if (!Number.isInteger(cents)) {
    throw new RangeError(`centavos precisam ser inteiros: ${cents}`);
  }
  const sign = cents < 0 ? '-' : '';
  const abs = Math.abs(cents);
  const reais = Math.floor(abs / 100)
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  const rest = abs % 100;
  const frac = rest === 0 ? '' : `,${rest.toString().padStart(2, '0')}`;
  return `${sign}R$ ${reais}${frac}`;
}

/** Custo mensal de cada plano de autoatendimento para `numbers` números, do mais barato ao mais caro. */
export function planOptions(numbers: number): PlanOption[] {
  assertNumbers(numbers);
  return PLANS.map((p) => {
    const extras = Math.max(0, numbers - p.included);
    return {
      plan: p.id,
      name: p.name,
      extras,
      totalCents: p.monthlyCents + extras * EXTRA_INSTANCE_CENTS,
    };
  }).sort((a, b) => a.totalCents - b.totalCents);
}

/**
 * Recomenda o plano que sai mais barato no total do mês (quadro S4 de `site.html`).
 * De 50 números em diante, indica o Agência sem mostrar preço (D-85).
 */
export function recommendPlan(numbers: number): Recommendation {
  assertNumbers(numbers);

  if (numbers >= AGENCY_FROM) {
    const segments = [
      seg('Com '),
      seg(`${AGENCY_FROM}+ números`, true),
      seg(', o plano é o '),
      seg(AGENCY_NAME, true),
      seg(', com preço combinado por volume. Fale com a gente pelo chat.'),
    ];
    return {
      kind: 'agency',
      numbers,
      plan: 'agency',
      name: AGENCY_NAME,
      cta: 'Falar com a gente',
      segments,
      text: join(segments),
    };
  }

  const options = planOptions(numbers);
  const best = options[0] as PlanOption;
  const perNumberCents = Math.round(best.totalCents / numbers);

  const extrasText =
    best.extras === 0
      ? ''
      : ` + ${best.extras} ${best.extras === 1 ? 'número extra' : 'números extras'}`;

  const segments = [
    seg(`${best.name}${extrasText}: ${formatBRL(best.totalCents)}/mês`, true),
    seg(`, ${formatBRL(perNumberCents)} por número.${tail(numbers, best, options)}`),
  ];

  return {
    kind: 'self_serve',
    numbers,
    plan: best.plan,
    name: best.name,
    extras: best.extras,
    totalCents: best.totalCents,
    perNumberCents,
    options,
    segments,
    text: join(segments),
  };
}

function tail(numbers: number, best: PlanOption, options: readonly PlanOption[]): string {
  const find = (id: SelfServePlanId) => options.find((o) => o.plan === id) as PlanOption;

  if (best.plan === 'solo' && best.extras > 0) {
    const builder = PLANS.find((p) => p.id === 'builder') as SelfServePlan;
    return ` O Builder custa ${formatBRL(builder.monthlyCents)} e já vem com ${builder.included}.`;
  }
  if (best.plan === 'builder' && best.extras > 0) {
    const diff = find('constructor').totalCents - best.totalCents;
    return ` Sai ${formatBRL(diff)} mais barato que o Constructor.`;
  }
  if (best.plan === 'constructor') {
    const included = (PLANS.find((p) => p.id === 'constructor') as SelfServePlan).included;
    if (numbers < included) {
      const left = included - numbers;
      const vagas = left === 1 ? 'sobra 1 vaga' : `sobram ${left} vagas`;
      return ` O Builder com extras daria ${formatBRL(find('builder').totalCents)}; aqui ${vagas}.`;
    }
    if (numbers > included) {
      return ` Acima de ${included}, vale conversar sobre o ${AGENCY_NAME}.`;
    }
  }
  return '';
}

function assertNumbers(numbers: number): void {
  if (!Number.isInteger(numbers) || numbers < MIN_NUMBERS) {
    throw new RangeError(`quantidade de números inválida: ${numbers}`);
  }
}

function seg(text: string, strong = false): TextSegment {
  return { text, strong };
}

function join(segments: readonly TextSegment[]): string {
  return segments.map((s) => s.text).join('');
}
