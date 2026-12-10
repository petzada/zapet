// Textos e dados da landing, como estão em design/telas/site.html (quadros 01, 05, 06 e 07).
// Agência nunca tem preço em tela (D-85). Extras de agência saem como "em breve" (D-68).
// Diferença para o quadro: o aviso do teste é só por e-mail (D-95 tirou o WhatsApp do MVP).
// Preços, franquias e o valor do número extra vêm do @zapet/pricing: nenhum valor fica escrito aqui.
// O domínio vem de `config.ts`.

import {
  AGENCY_NAME,
  EXTRA_INSTANCE_CENTS,
  formatBRL,
  type PlanId,
  PLANS as PRICE_TABLE,
  type SelfServePlan,
  type SelfServePlanId,
} from '@zapet/pricing';
import { SITE } from './config.ts';

const tier = (id: SelfServePlanId): SelfServePlan =>
  PRICE_TABLE.find((p) => p.id === id) as SelfServePlan;
const numbersLabel = (n: number): string => `${n} ${n === 1 ? 'número' : 'números'}`;
const monthly = (p: SelfServePlan): string => formatBRL(p.monthlyCents);
const perNumber = (p: SelfServePlan): string => formatBRL(Math.round(p.monthlyCents / p.included));
const audiencePlan = (p: SelfServePlan): string =>
  `${p.name} · ${numbersLabel(p.included)} · ${monthly(p)}/mês`;

/** Número extra acima da franquia (D-10). */
export const EXTRA_PRICE = formatBRL(EXTRA_INSTANCE_CENTS);

const SOLO = tier('solo');
const BUILDER = tier('builder');
const CONSTRUCTOR = tier('constructor');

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
    plan: audiencePlan(SOLO),
  },
  {
    id: 'freelancer',
    label: 'Freelancer',
    use: 'Entregue sistemas para clínicas e conecte o WhatsApp de cada uma por link, sem pedir o celular emprestado.',
    plan: audiencePlan(BUILDER),
  },
  {
    id: 'agencia',
    label: 'Agência',
    use: 'Um projeto por cliente, keys separadas e uma fatura só, do 1º ao 10º número.',
    plan: audiencePlan(CONSTRUCTOR),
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
    a: `Você pode somar números extras por ${EXTRA_PRICE} cada ou trocar de plano. O painel mostra o que sai mais barato.`,
  },
];

export interface Feature {
  text: string;
  soon?: true;
}

const ALL_PLANS: readonly Feature[] = [
  { text: 'Toda a API, webhook, MCP e Playground' },
  { text: 'Inbox com 90 dias de conversas' },
  { text: 'Keys separadas por projeto' },
  { text: 'Link de conexão com a marca Zapet' },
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
      `Número extra ${EXTRA_PRICE}`,
    ],
  };
}

export const PLANS: readonly Plan[] = [
  selfServe(SOLO, ALL_PLANS),
  selfServe(BUILDER, ALL_PLANS),
  selfServe(CONSTRUCTOR, [
    { text: `Tudo do ${BUILDER.name}` },
    { text: 'Link de conexão com a sua marca', soon: true },
    { text: 'Membros de time', soon: true },
  ]),
  {
    id: 'agency',
    name: AGENCY_NAME,
    included: 'quantos números precisar',
    price: 'Sob medida',
    unit: '',
    perNumber: 'preço combinado por volume',
    features: [
      { text: `Tudo do ${CONSTRUCTOR.name}` },
      { text: 'Painel do cliente com a sua marca', soon: true },
      { text: 'Conversa direta com o fundador' },
    ],
    summary: ['Quantos números precisar', 'Preço combinado por volume'],
  },
];

/** Célula do comparativo: texto, incluído, não incluído ou "em breve". */
export type Cell = string | 'yes' | 'no' | 'soon';

export const COMPARE_HEAD = [SOLO.name, BUILDER.name, CONSTRUCTOR.name, AGENCY_NAME] as const;

export const COMPARE_ROWS: readonly { label: string; cells: readonly [Cell, Cell, Cell, Cell] }[] =
  [
    {
      label: 'Números incluídos',
      cells: [`${SOLO.included}`, `${BUILDER.included}`, `${CONSTRUCTOR.included}`, 'sob medida'],
    },
    {
      label: 'Preço por número',
      cells: [perNumber(SOLO), perNumber(BUILDER), perNumber(CONSTRUCTOR), 'combinado'],
    },
    { label: 'Número extra', cells: [EXTRA_PRICE, EXTRA_PRICE, EXTRA_PRICE, 'combinado'] },
    { label: 'API, webhook, MCP, Playground e Inbox', cells: ['yes', 'yes', 'yes', 'yes'] },
    { label: 'Keys separadas por projeto', cells: ['yes', 'yes', 'yes', 'yes'] },
    { label: 'Link de conexão com a marca Zapet', cells: ['yes', 'yes', 'yes', 'yes'] },
    { label: 'Link de conexão com a sua marca', cells: ['no', 'no', 'soon', 'soon'] },
    { label: 'Membros de time', cells: ['no', 'no', 'soon', 'soon'] },
    { label: 'Painel do cliente final com a sua marca', cells: ['no', 'no', 'no', 'soon'] },
  ];
