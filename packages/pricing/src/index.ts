// Escada de planos, recursos por degrau, franquia de IA, add-ons de retenção e recomendador
// (D-133, D-134, D-135, D-136, D-140; Agência sem preço em tela, D-85).
// Funções puras: nada de I/O, relógio ou aleatoriedade. Valores sempre em centavos.
// Este é o único lugar do monorepo com preço escrito: telas, cobrança e e-mails leem daqui.

/** Linha do plano: só API, ou API com agente de IA (D-132, D-133). */
export type PlanLine = 'api' | 'agents';

export type PlanId = 'api' | 'agents_1' | 'agents_3' | 'agents_10' | 'agency';
export type SelfServePlanId = Exclude<PlanId, 'agency'>;
export type AgentsPlanId = Exclude<SelfServePlanId, 'api'>;

export interface SelfServePlan {
  readonly id: SelfServePlanId;
  readonly name: string;
  readonly line: PlanLine;
  /**
   * Números incluídos no preço do plano. No API é 1: o plano é cobrado por número, em quantidade
   * livre (`perNumber`).
   */
  readonly included: number;
  /** Preço mensal em centavos (no API, de um número). */
  readonly monthlyCents: number;
  /** `true` no API: R$ 37 por número, quantos quiser, sem franquia fixa (D-133). */
  readonly perNumber: boolean;
}

/** Escada da D-133. O Agência não tem preço público (D-85): é por contrato. */
export const PLANS: readonly SelfServePlan[] = [
  { id: 'api', name: 'API', line: 'api', included: 1, monthlyCents: 3700, perNumber: true },
  {
    id: 'agents_1',
    name: 'Agentes 1',
    line: 'agents',
    included: 1,
    monthlyCents: 9700,
    perNumber: false,
  },
  {
    id: 'agents_3',
    name: 'Agentes 3',
    line: 'agents',
    included: 3,
    monthlyCents: 19700,
    perNumber: false,
  },
  {
    id: 'agents_10',
    name: 'Agentes 10',
    line: 'agents',
    included: 10,
    monthlyCents: 49700,
    perNumber: false,
  },
];

export const AGENCY_NAME = 'Agência';

/** Como as telas se referem ao modelo do Agência (D-133): nunca pelo nome. */
export const FRONTIER_MODEL_LABEL = 'modelo de ponta';

/** Menor quantidade aceita pelo recomendador. */
export const MIN_NUMBERS = 1;

/** Extras que uma conta compra sozinha; acima disso, só depois de análise (D-86, D-134). */
export const MAX_EXTRAS_WITHOUT_REVIEW = 5;

export function getPlan(id: SelfServePlanId): SelfServePlan {
  const plan = PLANS.find((p) => p.id === id);
  if (!plan) throw new RangeError(`plano desconhecido: ${id}`);
  return plan;
}

/** Planos de uma linha, do menor para o maior. */
export function plansOf(line: PlanLine): SelfServePlan[] {
  return PLANS.filter((p) => p.line === line);
}

/**
 * Unitário do plano: o preço dividido pelos números incluídos, arredondado ao centavo. É o preço
 * de cada número extra (D-134): R$ 37 no API, R$ 97 / R$ 65,67 / R$ 49,70 nos Agentes.
 */
export function unitCents(id: SelfServePlanId): number {
  const p = getPlan(id);
  return Math.round(p.monthlyCents / p.included);
}

/** Número acima da franquia: o mesmo que um número dentro do plano (D-134). */
export function extraNumberCents(id: SelfServePlanId): number {
  return unitCents(id);
}

/**
 * Unitário do Agência pelo contrato (D-134 vale também para ele): preço combinado dividido pelos
 * números do contrato, arredondado ao centavo.
 */
export function agencyUnitCents(contract: {
  readonly included: number;
  readonly monthlyCents: number;
}): number {
  if (!Number.isInteger(contract.included) || contract.included < 1) {
    throw new RangeError('contrato do Agência sem números');
  }
  if (!Number.isInteger(contract.monthlyCents) || contract.monthlyCents < 1) {
    throw new RangeError('contrato do Agência sem preço');
  }
  return Math.round(contract.monthlyCents / contract.included);
}

/**
 * Na linha Agentes, a partir daqui o recomendador indica o Agência, sem preço (D-85): o maior
 * degrau com o teto de extras sem análise (D-86) já não cabe. 10 + 5 extras = 15; com 16, Agência.
 */
export const AGENCY_FROM =
  Math.max(...plansOf('agents').map((p) => p.included)) + MAX_EXTRAS_WITHOUT_REVIEW + 1;

/** Total do mês de um plano de autoatendimento com `numbers` números (plano + extras). */
export function planTotalCents(id: SelfServePlanId, numbers: number): number {
  assertNumbers(numbers);
  const p = getPlan(id);
  if (p.perNumber) return numbers * p.monthlyCents;
  return p.monthlyCents + Math.max(0, numbers - p.included) * unitCents(id);
}

// ---------------------------------------------------------------------------------------------
// Retenção do histórico (D-140): 7 dias de base; add-ons mensais para todos os números do plano.

export type RetentionDays = 7 | 30 | 90;

/** Histórico incluído em todos os planos. */
export const BASE_RETENTION_DAYS = 7;

export interface RetentionAddon {
  readonly days: Exclude<RetentionDays, 7>;
  readonly name: string;
  /** Preço mensal, um só para todos os números do plano. */
  readonly monthlyCents: number;
}

export const RETENTION_ADDONS: readonly RetentionAddon[] = [
  { days: 30, name: 'Histórico de 30 dias', monthlyCents: 990 },
  { days: 90, name: 'Histórico de 90 dias', monthlyCents: 1990 },
];

export function isRetentionDays(days: unknown): days is RetentionDays {
  return days === 7 || days === 30 || days === 90;
}

/** Preço do add-on de retenção no mês; 0 na base de 7 dias. */
export function retentionAddonCents(days: RetentionDays): number {
  if (!isRetentionDays(days)) throw new RangeError(`retenção inválida: ${String(days)}`);
  if (days === BASE_RETENTION_DAYS) return 0;
  return (RETENTION_ADDONS.find((a) => a.days === days) as RetentionAddon).monthlyCents;
}

// ---------------------------------------------------------------------------------------------
// Franquia de IA (D-136, provisória): clientes atendidos pelo agente no mês, compartilhada entre
// os números do plano. Extras não aumentam a franquia. Tolerância de 20%; depois o agente para
// (o número, a API e o MCP continuam). Sem compra avulsa de conversas.

/** Clientes atendidos por mês em cada degrau da linha Agentes. */
export const AI_CLIENTS: Readonly<Record<AgentsPlanId, number>> = {
  agents_1: 1000,
  agents_3: 3000,
  agents_10: 8000,
};

/** Tolerância acima da franquia, em porcentagem. */
export const AI_TOLERANCE_PERCENT = 20;

/** Avisos por e-mail e banner ao chegar nestas porcentagens (D-136, D-95). */
export const AI_WARNING_PERCENTS: readonly number[] = [80, 100];

export interface AiAllowance {
  /** Franquia do mês. */
  readonly included: number;
  /** Teto com a tolerância: a partir dele, o agente não atende cliente novo. */
  readonly hardLimit: number;
}

/** Franquia de IA do plano. `null` no API (sem agente) e no Agência (por contrato). */
export function aiAllowance(plan: PlanId): AiAllowance | null {
  if (plan === 'api' || plan === 'agency') return null;
  const included = AI_CLIENTS[plan];
  return { included, hardLimit: withTolerance(included) };
}

/** Franquia mais a tolerância de 20%, arredondada para baixo. */
export function withTolerance(included: number): number {
  if (!Number.isInteger(included) || included < 0) {
    throw new RangeError(`franquia inválida: ${included}`);
  }
  return Math.floor((included * (100 + AI_TOLERANCE_PERCENT)) / 100);
}

/**
 * Situação do uso da franquia de IA:
 * - `ok`: abaixo de 80%;
 * - `warning`: de 80% até antes de 100% (aviso de 80%);
 * - `tolerance`: passou da franquia, dentro dos 20% (aviso de 100%; o agente segue);
 * - `stopped`: chegou ao teto; o agente para até o upgrade.
 */
export type AiUsageState = 'ok' | 'warning' | 'tolerance' | 'stopped';

export interface AiUsage extends AiAllowance {
  readonly served: number;
  readonly state: AiUsageState;
  /** Uso sobre a franquia, em porcentagem inteira (arredondada para baixo). */
  readonly percent: number;
  /** O agente ainda pode atender um cliente novo neste mês. */
  readonly canServeNewClient: boolean;
}

/** Uso da franquia com `served` clientes já atendidos no mês. `allowance` vem de `aiAllowance`. */
export function aiUsage(allowance: AiAllowance, served: number): AiUsage {
  if (!Number.isInteger(served) || served < 0) {
    throw new RangeError(`clientes atendidos inválidos: ${served}`);
  }
  const { included, hardLimit } = allowance;
  const percent = included === 0 ? 0 : Math.floor((served * 100) / included);
  const warnAt = AI_WARNING_PERCENTS[0] as number;
  let state: AiUsageState;
  if (served >= hardLimit) state = 'stopped';
  else if (served >= included) state = 'tolerance';
  else if (percent >= warnAt) state = 'warning';
  else state = 'ok';
  return { included, hardLimit, served, state, percent, canServeNewClient: served < hardLimit };
}

// ---------------------------------------------------------------------------------------------
// Recursos por degrau (D-135). O API fica sem agente de propósito: o agente é o motivo para subir.

export type PlanFeature =
  /** API completa, webhook, MCP, playground e Inbox. */
  | 'api'
  /** Agente com base de conhecimento e transbordo. */
  | 'agent'
  /** Agente chamando o sistema do cliente, Google Agenda, salvar lead e etiquetas. */
  | 'agent_integrations'
  /** Vários agentes por número (roteamento por horário ou assunto). */
  | 'multi_agent'
  /** Link de conexão com marca própria. */
  | 'branded_connect_link'
  | 'team_members'
  /** Painel do cliente final com a marca da agência (white label). */
  | 'white_label'
  /** Agente no modelo de ponta, em vez do modelo padrão. */
  | 'frontier_model';

export const FEATURE_LABELS: Readonly<Record<PlanFeature, string>> = {
  api: 'API completa, webhook, MCP, playground e Inbox',
  agent: 'Agente: base de conhecimento e transbordo',
  agent_integrations: 'Agente: chamar o seu sistema, Google Agenda, salvar lead e etiquetas',
  multi_agent: 'Vários agentes por número',
  branded_connect_link: 'Link de conexão com a sua marca',
  team_members: 'Membros de time',
  white_label: 'Painel do cliente final com a sua marca',
  frontier_model: `Agente com ${FRONTIER_MODEL_LABEL}`,
};

const API_FEATURES: readonly PlanFeature[] = ['api'];
const AGENTS_1_FEATURES: readonly PlanFeature[] = [...API_FEATURES, 'agent'];
const AGENTS_3_FEATURES: readonly PlanFeature[] = [
  ...AGENTS_1_FEATURES,
  'agent_integrations',
  'multi_agent',
  'branded_connect_link',
];
const AGENTS_10_FEATURES: readonly PlanFeature[] = [...AGENTS_3_FEATURES, 'team_members'];
const AGENCY_FEATURES: readonly PlanFeature[] = [
  ...AGENTS_10_FEATURES,
  'white_label',
  'frontier_model',
];

/** Tabela da D-135, cumulativa: cada degrau tem tudo do anterior. */
export const PLAN_FEATURES: Readonly<Record<PlanId, readonly PlanFeature[]>> = {
  api: API_FEATURES,
  agents_1: AGENTS_1_FEATURES,
  agents_3: AGENTS_3_FEATURES,
  agents_10: AGENTS_10_FEATURES,
  agency: AGENCY_FEATURES,
};

export function hasFeature(plan: PlanId, feature: PlanFeature): boolean {
  return PLAN_FEATURES[plan].includes(feature);
}

/** Agentes por número: 0 no API, 1 no Agentes 1, sem limite (`null`) do Agentes 3 em diante. */
export function agentsPerNumber(plan: PlanId): number | null {
  if (!hasFeature(plan, 'agent')) return 0;
  return hasFeature(plan, 'multi_agent') ? null : 1;
}

// ---------------------------------------------------------------------------------------------
// Recomendador.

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
  readonly line: PlanLine;
  readonly numbers: number;
  readonly plan: SelfServePlanId;
  readonly name: string;
  /** Números acima da franquia, pelo unitário do plano. Sempre 0 no API (quantidade livre). */
  readonly extras: number;
  /** Total do mês (plano + extras), em centavos. */
  readonly totalCents: number;
  /** Total dividido pelos números, arredondado ao centavo. */
  readonly perNumberCents: number;
  /** Franquia de IA do mês; `null` no API. */
  readonly aiClients: number | null;
  /** Opções de autoatendimento da linha, da mais barata para a mais cara. */
  readonly options: readonly PlanOption[];
  readonly segments: readonly TextSegment[];
  readonly text: string;
}

export interface AgencyRecommendation {
  readonly kind: 'agency';
  readonly line: 'agents';
  readonly numbers: number;
  readonly plan: 'agency';
  readonly name: string;
  readonly cta: string;
  readonly segments: readonly TextSegment[];
  readonly text: string;
}

export type Recommendation = SelfServeRecommendation | AgencyRecommendation;

/** Formata centavos em reais no padrão do design: "R$ 37", "R$ 65,67", "R$ 1.803,10". */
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

/** Formata inteiros com milhar: 8000 → "8.000". */
export function formatCount(n: number): string {
  return n.toString().replace(/\B(?=(\d{3})+(?!\d))/g, '.');
}

/** Custo mensal de cada plano da linha para `numbers` números, do mais barato ao mais caro. */
export function planOptions(numbers: number, line: PlanLine = 'api'): PlanOption[] {
  assertNumbers(numbers);
  return plansOf(line)
    .map((p) => ({
      plan: p.id,
      name: p.name,
      extras: p.perNumber ? 0 : Math.max(0, numbers - p.included),
      totalCents: planTotalCents(p.id, numbers),
    }))
    .sort((a, b) => a.totalCents - b.totalCents);
}

/**
 * Recomenda o plano da linha que sai mais barato no total do mês.
 * - API: R$ 37 por número, qualquer quantidade; a frase compara com o agente de IA.
 * - Agentes: o degrau mais barato com extras pelo unitário (D-134), sem passar do teto de extras
 *   sem análise (D-86); quando nenhum degrau cabe (a partir de `AGENCY_FROM`), indica o Agência
 *   sem mostrar preço (D-85).
 */
export function recommendPlan(numbers: number, line: PlanLine = 'api'): Recommendation {
  assertNumbers(numbers);

  const options = planOptions(numbers, line);
  const best = options.find((o) => o.extras <= MAX_EXTRAS_WITHOUT_REVIEW);
  if (!best) return agencyRecommendation(numbers);
  const perNumberCents = Math.round(best.totalCents / numbers);

  const extrasText =
    best.extras === 0
      ? ''
      : ` + ${best.extras} ${best.extras === 1 ? 'número extra' : 'números extras'}`;

  const segments = [
    seg(`${best.name}${extrasText}: ${formatBRL(best.totalCents)}/mês`, true),
    seg(
      `, ${formatBRL(perNumberCents)} por número.${
        line === 'api' ? apiTail(numbers) : agentsTail(numbers, best, options)
      }`,
    ),
  ];

  return {
    kind: 'self_serve',
    line,
    numbers,
    plan: best.plan,
    name: best.name,
    extras: best.extras,
    totalCents: best.totalCents,
    perNumberCents,
    aiClients: best.plan === 'api' ? null : AI_CLIENTS[best.plan],
    options,
    segments,
    text: join(segments),
  };
}

function agencyRecommendation(numbers: number): AgencyRecommendation {
  const segments = [
    seg('Com '),
    seg(`${AGENCY_FROM}+ números`, true),
    seg(', o plano é o '),
    seg(AGENCY_NAME, true),
    seg(`, com ${FRONTIER_MODEL_LABEL} e preço combinado por volume. Fale com a gente pelo chat.`),
  ];
  return {
    kind: 'agency',
    line: 'agents',
    numbers,
    plan: 'agency',
    name: AGENCY_NAME,
    cta: 'Falar com a gente',
    segments,
    text: join(segments),
  };
}

/** No API, a comparação é com a linha Agentes para a mesma quantidade. */
function apiTail(numbers: number): string {
  if (numbers >= AGENCY_FROM) {
    return ` Com agente de IA, fale com a gente sobre o ${AGENCY_NAME}.`;
  }
  const agents = planOptions(numbers, 'agents')[0] as PlanOption;
  const extras =
    agents.extras === 0 ? '' : ` + ${agents.extras} ${agents.extras === 1 ? 'extra' : 'extras'}`;
  return ` Com agente de IA, o ${agents.name}${extras} sai ${formatBRL(agents.totalCents)}.`;
}

function agentsTail(numbers: number, best: PlanOption, options: readonly PlanOption[]): string {
  const find = (id: SelfServePlanId) => options.find((o) => o.plan === id) as PlanOption;
  const a3 = getPlan('agents_3');
  const a10 = getPlan('agents_10');

  if (best.plan === 'agents_1' && best.extras > 0) {
    const diff = find('agents_3').totalCents - best.totalCents;
    return ` Por ${formatBRL(diff)} a mais, o ${a3.name} vem com ${a3.included} números e ${formatCount(
      AI_CLIENTS.agents_3,
    )} clientes atendidos.`;
  }
  if (best.plan === 'agents_3' && best.extras > 0) {
    const diff = find('agents_10').totalCents - best.totalCents;
    return ` Sai ${formatBRL(diff)} mais barato que o ${a10.name}.`;
  }
  if (best.plan === 'agents_10') {
    if (numbers < a10.included) {
      const left = a10.included - numbers;
      const vagas = left === 1 ? 'sobra 1 vaga' : `sobram ${left} vagas`;
      return ` O ${a3.name} com extras daria ${formatBRL(find('agents_3').totalCents)}; aqui ${vagas}.`;
    }
    if (numbers > a10.included) {
      return ` Acima de ${a10.included}, vale conversar sobre o ${AGENCY_NAME}.`;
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
