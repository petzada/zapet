// Textos e dados da landing, como estão em design/telas/site.html (quadros 01, 05, 06 e 07).
// Agência nunca tem preço em tela (D-85). Extras de agência saem como "em breve" (D-68).
// Diferença para o quadro: o aviso do teste é só por e-mail (D-95 tirou o WhatsApp do MVP).
import type { PlanId } from './recommend.ts';

export const PROMPT_TAB = 'Prompt p/ Lovable';
export const PROMPT = `Quando um paciente marcar consulta, mande
uma confirmação pelo WhatsApp com a Zapet.
Use zapet.messages.send e a key do .env.
Docs: docs.zapet.com.br/llms.txt`;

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
    plan: 'Solo · 1 número · R$ 37/mês',
  },
  {
    id: 'freelancer',
    label: 'Freelancer',
    use: 'Entregue sistemas para clínicas e conecte o WhatsApp de cada uma por link, sem pedir o celular emprestado.',
    plan: 'Builder · 3 números · R$ 97/mês',
  },
  {
    id: 'agencia',
    label: 'Agência',
    use: 'Um projeto por cliente, keys separadas e uma fatura só, do 1º ao 10º número.',
    plan: 'Constructor · 10 números · R$ 247/mês',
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
    a: 'Você pode somar números extras por R$ 39,90 cada ou trocar de plano. O painel mostra o que sai mais barato.',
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

export const PLANS: readonly Plan[] = [
  {
    id: 'solo',
    name: 'Solo',
    included: '1 número',
    price: 'R$ 37',
    unit: '/mês',
    perNumber: 'R$ 37 por número',
    features: ALL_PLANS,
    summary: ['1 número · R$ 37', 'Número extra R$ 39,90'],
  },
  {
    id: 'builder',
    name: 'Builder',
    included: '3 números',
    price: 'R$ 97',
    unit: '/mês',
    perNumber: 'R$ 32,33 por número',
    features: ALL_PLANS,
    summary: ['3 números · R$ 32,33 cada', 'Número extra R$ 39,90'],
  },
  {
    id: 'constructor',
    name: 'Constructor',
    included: '10 números',
    price: 'R$ 247',
    unit: '/mês',
    perNumber: 'R$ 24,70 por número',
    features: [
      { text: 'Tudo do Builder' },
      { text: 'Link de conexão com a sua marca', soon: true },
      { text: 'Membros de time', soon: true },
    ],
    summary: ['10 números · R$ 24,70 cada', 'Número extra R$ 39,90'],
  },
  {
    id: 'agencia',
    name: 'Agência',
    included: 'quantos números precisar',
    price: 'Sob medida',
    unit: '',
    perNumber: 'preço combinado por volume',
    features: [
      { text: 'Tudo do Constructor' },
      { text: 'Painel do cliente com a sua marca', soon: true },
      { text: 'Conversa direta com o fundador' },
    ],
    summary: ['Quantos números precisar', 'Preço combinado por volume'],
  },
];

/** Célula do comparativo: texto, incluído, não incluído ou "em breve". */
export type Cell = string | 'yes' | 'no' | 'soon';

export const COMPARE_HEAD = ['Solo', 'Builder', 'Constructor', 'Agência'] as const;

export const COMPARE_ROWS: readonly { label: string; cells: readonly [Cell, Cell, Cell, Cell] }[] =
  [
    { label: 'Números incluídos', cells: ['1', '3', '10', 'sob medida'] },
    { label: 'Preço por número', cells: ['R$ 37', 'R$ 32,33', 'R$ 24,70', 'combinado'] },
    { label: 'Número extra', cells: ['R$ 39,90', 'R$ 39,90', 'R$ 39,90', 'combinado'] },
    { label: 'API, webhook, MCP, Playground e Inbox', cells: ['yes', 'yes', 'yes', 'yes'] },
    { label: 'Keys separadas por projeto', cells: ['yes', 'yes', 'yes', 'yes'] },
    { label: 'Link de conexão com a marca Zapet', cells: ['yes', 'yes', 'yes', 'yes'] },
    { label: 'Link de conexão com a sua marca', cells: ['no', 'no', 'soon', 'soon'] },
    { label: 'Membros de time', cells: ['no', 'no', 'soon', 'soon'] },
    { label: 'Painel do cliente final com a sua marca', cells: ['no', 'no', 'no', 'soon'] },
  ];
