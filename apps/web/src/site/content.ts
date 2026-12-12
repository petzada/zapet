// Textos e dados da landing, como estão em design/telas/site.html (quadros 01, 05, 06 e 07).
// Agência nunca tem preço em tela (D-85). Extras de agência saem como "em breve" (D-68).
// Diferença para o quadro: o aviso do teste é só por e-mail (D-95 tirou o WhatsApp do MVP).
// Preços, franquias e o valor do número extra vêm do @zapet/pricing: nenhum valor fica escrito aqui.
// O domínio vem de `config.ts`.

import {
  AGENCY_NAME,
  type AgentsPlanId,
  AI_CLIENTS,
  BASE_RETENTION_DAYS,
  extraNumberCents,
  FEATURE_LABELS,
  formatBRL,
  formatCount,
  getPlan,
  hasFeature,
  type PlanFeature,
  type PlanId,
  type SelfServePlan,
} from '@zapet/pricing';
import { SITE } from './config.ts';

// Escada nova (D-133). Ajuste mínimo da F8-01 para o site compilar: os cards mostram a linha
// Agentes e o Agência; o API aparece na faixa abaixo dos cards. O redesenho é da F8-09.
const numbersLabel = (n: number): string => `${n} ${n === 1 ? 'número' : 'números'}`;
const monthly = (p: SelfServePlan): string => formatBRL(p.monthlyCents);
const perNumber = (p: SelfServePlan): string => formatBRL(Math.round(p.monthlyCents / p.included));
const extraPrice = (p: SelfServePlan): string => formatBRL(extraNumberCents(p.id));
const aiClients = (id: AgentsPlanId): string =>
  `${formatCount(AI_CLIENTS[id])} clientes atendidos por mês`;
const audiencePlan = (p: SelfServePlan): string =>
  `${p.name} · ${numbersLabel(p.included)} · ${monthly(p)}/mês`;

const API = getPlan('api');
const AGENTS_1 = getPlan('agents_1');
const AGENTS_3 = getPlan('agents_3');
const AGENTS_10 = getPlan('agents_10');

/** Plano só de API: R$ 37 por número, quantos quiser (D-133). */
export const API_PRICE = formatBRL(API.monthlyCents);

export const PROMPT_TAB = 'Prompt p/ Lovable';
export const PROMPT = `Quando um paciente marcar consulta, mande
uma confirmação pelo WhatsApp com a Zapet.
Use zapet.messages.send e a key do .env.
Docs: docs.${SITE.domain}/llms.txt`;

export const STEPS = ['Crie a instância', 'Conecte pelo QR', 'Cole o prompt'] as const;

export interface Audience {
  id: string;
  label: string;
  use: string;
  plan: string;
}

export const AUDIENCES: readonly Audience[] = [
  {
    id: 'vibecoder',
    label: 'Vibecoder',
    use: 'Seu app no Lovable ou no Bolt avisa os clientes no WhatsApp. Um prompt e pronto.',
    plan: audiencePlan(API),
  },
  {
    id: 'freelancer',
    label: 'Freelancer',
    use: 'Entregue sistemas para clínicas e conecte o WhatsApp de cada uma por link, sem pedir o celular emprestado.',
    plan: audiencePlan(AGENTS_3),
  },
  {
    id: 'agencia',
    label: 'Agência',
    use: 'Um projeto por cliente, keys separadas e uma fatura só, do 1º ao 10º número.',
    plan: audiencePlan(AGENTS_10),
  },
];

export const DEFAULT_AUDIENCE = 'freelancer';

export interface Question {
  q: string;
  a: string;
}

export const FAQ: readonly Question[] = [
  {
    q: 'Preciso saber programar?',
    a: 'Não. O Zapet entrega o prompt pronto para o Lovable, Bolt, Cursor ou Claude Code. Quem escreve o código é a sua IA.',
  },
  {
    q: 'Posso usar o meu número de WhatsApp?',
    a: 'Pode. Você conecta um número que já usa, escaneando um QR, como no WhatsApp Web.',
  },
  {
    q: 'Serve para mandar mensagem em massa?',
    a: 'Não. O Zapet é para conversas do seu app com quem já fala com você: confirmações, lembretes, atendimento.',
  },
  {
    q: 'Quando abre o beta?',
    a: 'Em breve. Chamamos a lista em turmas, por ordem de chegada, e avisamos por e-mail.',
  },
];

export const BILLING_FAQ: readonly Question[] = [
  {
    q: 'Como funciona o teste de 7 dias?',
    a: 'Você cadastra Pix ou cartão e usa 1 número completo por 7 dias. Avisamos por e-mail dois dias antes de cobrar. Cancelou antes, não paga nada.',
  },
  { q: 'Aceitam Pix?', a: 'Sim, Pix ou cartão de crédito. A cobrança é mensal.' },
  {
    q: 'Posso cancelar quando quiser?',
    a: 'Pode, com 1 clique no painel. Sem multa e sem fidelidade.',
  },
  {
    q: 'E se eu me arrepender?',
    a: 'Devolvemos a primeira cobrança inteira se você pedir em até 7 dias.',
  },
  {
    q: 'O que acontece se eu passar do plano?',
    a: `Cada número extra custa o mesmo que um número do seu plano (${extraPrice(API)} no ${API.name}, ${extraPrice(AGENTS_10)} no ${AGENTS_10.name}), ou você troca de plano. O painel mostra o que sai mais barato.`,
  },
];

export interface Feature {
  text: string;
  soon?: true;
}

const ALL_PLANS: readonly Feature[] = [
  { text: 'Toda a API, webhook, MCP e Playground' },
  { text: `Inbox com ${BASE_RETENTION_DAYS} dias de conversas` },
];

export interface Plan {
  id: PlanId;
  name: string;
  /** Franquia: quantos números vêm no plano. */
  included: string;
  price: string;
  /** Sem unidade quando o preço é combinado. */
  unit: string;
  perNumber: string;
  features: readonly Feature[];
  /** Linhas da lista do celular (quadro 07), antes das `features`. */
  summary: readonly string[];
}

function selfServe(p: SelfServePlan, features: readonly Feature[]): Plan {
  const each = perNumber(p);
  return {
    id: p.id,
    name: p.name,
    included: numbersLabel(p.included),
    price: monthly(p),
    unit: '/mês',
    perNumber: `${each} por número`,
    features,
    summary: [
      p.included === 1
        ? `${numbersLabel(1)} · ${each}`
        : `${numbersLabel(p.included)} · ${each} cada`,
      `Número extra ${extraPrice(p)}`,
    ],
  };
}

/** O agente ainda não está no ar: tudo dele sai como "em breve" (D-68). */
const soon = (feature: PlanFeature): Feature => ({ text: FEATURE_LABELS[feature], soon: true });

export const PLANS: readonly Plan[] = [
  selfServe(AGENTS_1, [...ALL_PLANS, soon('agent'), { text: aiClients('agents_1'), soon: true }]),
  selfServe(AGENTS_3, [
    { text: `Tudo do ${AGENTS_1.name}` },
    soon('agent_integrations'),
    soon('multi_agent'),
    soon('branded_connect_link'),
    { text: aiClients('agents_3'), soon: true },
  ]),
  selfServe(AGENTS_10, [
    { text: `Tudo do ${AGENTS_3.name}` },
    soon('team_members'),
    { text: aiClients('agents_10'), soon: true },
  ]),
  {
    id: 'agency',
    name: AGENCY_NAME,
    included: 'quantos números precisar',
    price: 'Sob medida',
    unit: '',
    perNumber: 'preço combinado por volume',
    features: [
      { text: `Tudo do ${AGENTS_10.name}` },
      soon('white_label'),
      soon('frontier_model'),
      { text: 'Conversa direta com o fundador' },
    ],
    summary: ['Quantos números precisar', 'Preço combinado por volume'],
  },
];

/** Célula do comparativo: texto, incluído, não incluído ou "em breve". */
export type Cell = string | 'yes' | 'no' | 'soon';

export const COMPARE_HEAD = [AGENTS_1.name, AGENTS_3.name, AGENTS_10.name, AGENCY_NAME] as const;

const COMPARE_IDS: readonly PlanId[] = ['agents_1', 'agents_3', 'agents_10', 'agency'];
const SHIPPED: readonly PlanFeature[] = ['api'];
const featureRow = (feature: PlanFeature) => ({
  label: FEATURE_LABELS[feature],
  cells: COMPARE_IDS.map((id) =>
    hasFeature(id, feature) ? (SHIPPED.includes(feature) ? 'yes' : 'soon') : 'no',
  ) as unknown as readonly [Cell, Cell, Cell, Cell],
});

export const COMPARE_ROWS: readonly { label: string; cells: readonly [Cell, Cell, Cell, Cell] }[] =
  [
    {
      label: 'Números incluídos',
      cells: [
        `${AGENTS_1.included}`,
        `${AGENTS_3.included}`,
        `${AGENTS_10.included}`,
        'sob medida',
      ],
    },
    {
      label: 'Preço por número',
      cells: [perNumber(AGENTS_1), perNumber(AGENTS_3), perNumber(AGENTS_10), 'combinado'],
    },
    {
      label: 'Número extra',
      cells: [extraPrice(AGENTS_1), extraPrice(AGENTS_3), extraPrice(AGENTS_10), 'combinado'],
    },
    {
      label: 'Clientes atendidos por mês',
      cells: [
        formatCount(AI_CLIENTS.agents_1),
        formatCount(AI_CLIENTS.agents_3),
        formatCount(AI_CLIENTS.agents_10),
        'combinado',
      ],
    },
    ...(Object.keys(FEATURE_LABELS) as PlanFeature[]).map(featureRow),
  ];
