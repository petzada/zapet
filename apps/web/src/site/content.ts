// Textos e dados do site, como estão em design/telas/site.html da F8-00 (quadros 01, 05, 06, 07
// e S4), na escada nova (D-133 a D-136, D-140).
// Agência nunca tem preço em tela (D-85) e o modelo dele é só "modelo de ponta" (D-133).
// Extras de agência ainda não prontos saem como "em breve" (D-68).
// Diferença para o quadro: o aviso do teste é só por e-mail (D-95 tirou o WhatsApp do MVP).
// Preços, franquias, add-ons e o valor do número extra vêm do @zapet/pricing: nenhum valor fica
// escrito aqui. O domínio vem de `config.ts`.

import {
  AGENCY_FROM,
  AGENCY_NAME,
  type AgentsPlanId,
  AI_CLIENTS,
  AI_TOLERANCE_PERCENT,
  BASE_RETENTION_DAYS,
  extraNumberCents,
  FRONTIER_MODEL_LABEL,
  formatBRL,
  formatCount,
  getPlan,
  hasFeature,
  MAX_EXTRAS_WITHOUT_REVIEW,
  type PlanFeature,
  type PlanId,
  planTotalCents,
  RETENTION_ADDONS,
  type SelfServePlan,
  type SelfServePlanId,
} from '@zapet/pricing';
import { SITE } from './config.ts';

const numbersLabel = (n: number): string => `${n} ${n === 1 ? 'número' : 'números'}`;
const monthly = (p: SelfServePlan): string => formatBRL(p.monthlyCents);
const unit = (p: SelfServePlan): string => formatBRL(extraNumberCents(p.id));
const clients = (id: AgentsPlanId): string => formatCount(AI_CLIENTS[id]);

const API = getPlan('api');
const AGENTS_1 = getPlan('agents_1');
const AGENTS_3 = getPlan('agents_3');
const AGENTS_10 = getPlan('agents_10');
const AGENTS_PLANS = [AGENTS_1, AGENTS_3, AGENTS_10] as const;

const ADDON_30 = RETENTION_ADDONS.find((a) => a.days === 30);
const ADDON_90 = RETENTION_ADDONS.find((a) => a.days === 90);
if (ADDON_30 === undefined || ADDON_90 === undefined) {
  throw new Error('@zapet/pricing sem os add-ons de 30 e 90 dias (D-140)');
}
const ADDON_30_PRICE = formatBRL(ADDON_30.monthlyCents);
const ADDON_90_PRICE = formatBRL(ADDON_90.monthlyCents);

/** Plano só de API: R$ 37 por número, quantos quiser (D-133). */
export const API_PRICE = monthly(API);
/** Menor preço com agente (Agentes 1). */
export const AGENTS_FROM_PRICE = monthly(AGENTS_1);
/** "Plano · N números · R$ X/mês", com o total do mês para aquela quantidade. */
export const planLine = (id: SelfServePlanId, numbers: number): string =>
  `${getPlan(id).name} · ${numbersLabel(numbers)} · ${formatBRL(planTotalCents(id, numbers))}/mês`;

export const HERO_TEXT =
  'Uma API simples para mandar e receber mensagens, e um agente de IA que responde por você. Cole um prompt no Lovable e a sua IA escreve o código.';

export const PROMPT_TAB = 'Prompt p/ Lovable';
export const PROMPT = `Quando um paciente marcar consulta, mande
uma confirmação pelo WhatsApp com a Zapet.
Use zapet.messages.send e a key do .env.
Docs: docs.${SITE.domain}/llms.txt`;

export const STEPS = ['Crie a instância', 'Conecte pelo QR', 'Cole o prompt'] as const;

/** Bloco do agente no bento (quadro 01). */
export const AGENT_TILE = {
  title: 'Agente de IA no seu WhatsApp',
  text: `Responde dúvidas com os seus arquivos, marca horário na sua agenda e chama você quando precisa. A partir de ${AGENTS_FROM_PRICE}/mês.`,
} as const;

// ---------------------------------------------------------------------------------------------
// Para quem é (quadro 01) e páginas por público (D-144).

export type AudiencePageId = 'agencias' | 'devs' | 'empresas';

export interface Audience {
  id: string;
  label: string;
  use: string;
  plan: string;
  /** Página do público com mais detalhes. */
  page: AudiencePageId;
}

export const AUDIENCES: readonly Audience[] = [
  {
    id: 'vibecoder',
    label: 'Vibecoder',
    use: 'Seu app no Lovable ou no Bolt avisa os clientes no WhatsApp. Um prompt e pronto.',
    plan: planLine('api', 1),
    page: 'devs',
  },
  {
    id: 'freelancer',
    label: 'Freelancer',
    use: 'Entregue sistemas para clínicas e conecte o WhatsApp de cada uma por link, sem pedir o celular emprestado.',
    plan: planLine('api', 3),
    page: 'agencias',
  },
  {
    id: 'agencia',
    label: 'Agência',
    use: 'Um agente por cliente, um projeto por cliente e uma fatura só, do 1º ao 10º número.',
    plan: planLine('agents_10', AGENTS_10.included),
    page: 'agencias',
  },
  {
    id: 'empresa',
    label: 'Empresa',
    use: 'Um agente atende o seu WhatsApp, marca horário e chama você quando precisa.',
    plan: planLine('agents_1', 1),
    page: 'empresas',
  },
];

export const DEFAULT_AUDIENCE = 'freelancer';

export interface Question {
  q: string;
  a: string;
}

export interface Tile {
  title: string;
  text: string;
}

export interface AudiencePage {
  id: AudiencePageId;
  /** Caminho da página, sem barra no fim. */
  path: `/${AudiencePageId}`;
  /** Nome curto, usado no rodapé e no link da faixa "Para quem é". */
  short: string;
  eyebrow: string;
  title: string;
  lede: string;
  tiles: readonly [Tile, Tile, Tile, Tile];
  /** Como a seção de preços abre nesta página. */
  pricing: { numbers: number; agent: boolean };
  faq: readonly Question[];
  meta: { title: string; description: string };
}

export const AUDIENCE_PAGES: Readonly<Record<AudiencePageId, AudiencePage>> = {
  agencias: {
    id: 'agencias',
    path: '/agencias',
    short: 'Para agências',
    eyebrow: 'Para agências e freelancers',
    title: 'Um WhatsApp com agente para cada cliente seu',
    lede: 'Conecte o número de cada cliente por link, monte um agente para cada um e pague uma fatura só. Você cobra os seus clientes do seu jeito.',
    tiles: [
      {
        title: 'Link de conexão',
        text: 'O cliente conecta o número dele pelo celular, de onde estiver, sem você estar junto.',
      },
      {
        title: 'Um projeto por cliente',
        text: 'Keys, webhooks e agentes separados por cliente. Uma fatura só para a agência.',
      },
      {
        title: 'Um agente por cliente',
        text: `Base de conhecimento e transbordo. Agenda e vários agentes por número a partir do ${AGENTS_3.name}.`,
      },
      {
        title: 'Você define o preço',
        text: 'O Zapet fatura só a agência. Você revende pelo valor que fizer sentido para o seu cliente.',
      },
    ],
    pricing: { numbers: AGENTS_10.included, agent: true },
    faq: [
      {
        q: 'Posso revender para os meus clientes?',
        a: 'Pode. O Zapet fatura só a agência; você cobra os seus clientes por fora, do seu jeito. Não emitimos nota para o cliente final.',
      },
      {
        q: 'O cliente precisa me emprestar o celular?',
        a: 'Não. Você manda o link de conexão e ele escaneia o QR de onde estiver. O link expira e pode ser revogado.',
      },
      {
        q: `E com mais de ${AGENCY_FROM - 1} clientes?`,
        a: `A partir de ${AGENCY_FROM} números, o plano é o ${AGENCY_NAME}: preço combinado por volume, agentes com ${FRONTIER_MODEL_LABEL} e o painel do cliente com a sua marca (em breve).`,
      },
    ],
    meta: {
      title: 'Zapet para agências · Um WhatsApp com agente para cada cliente',
      description:
        'Conecte o WhatsApp de cada cliente por link, monte um agente de IA para cada um e pague uma fatura só. Você revende do seu jeito. Entre na lista de espera do beta.',
    },
  },
  devs: {
    id: 'devs',
    path: '/devs',
    short: 'Para devs',
    eyebrow: 'Para devs e vibecoders',
    title: 'WhatsApp no seu app com um prompt',
    lede: 'API, webhook e MCP prontos para o Lovable, Bolt, Cursor ou Claude Code. Cole o prompt e a sua IA escreve o código.',
    tiles: [
      {
        title: 'MCP',
        text: '"Manda um oi pro meu WhatsApp", direto do Claude Code ou do Cursor. Lê, busca e envia.',
      },
      {
        title: 'Webhook',
        text: 'Cada resposta chega no seu app. Se falhar, tentamos de novo.',
      },
      {
        title: 'Grupos e Inbox',
        text: `Crie grupos, cuide dos participantes e leia o histórico pela API. ${BASE_RETENTION_DAYS} dias de conversas em todos os planos.`,
      },
      {
        title: 'Quer um agente também?',
        text: `Nos planos Agentes, um agente de IA responde no seu número. Você configura pelo painel ou pelo MCP. A partir de ${AGENTS_FROM_PRICE}/mês.`,
      },
    ],
    pricing: { numbers: 1, agent: false },
    faq: [
      {
        q: 'Preciso saber programar?',
        a: 'Não. O Zapet entrega o prompt pronto para o Lovable, Bolt, Cursor ou Claude Code. Quem escreve o código é a sua IA.',
      },
      {
        q: 'Dá para testar antes de conectar um número?',
        a: 'Dá. Você começa numa instância de teste, manda a primeira mensagem e recebe o primeiro webhook, tudo simulado. Depois conecta o WhatsApp pelo QR.',
      },
      {
        q: 'Serve para mandar mensagem em massa?',
        a: 'Não. O Zapet é para conversas do seu app com quem já fala com você: confirmações, lembretes, atendimento.',
      },
    ],
    meta: {
      title: 'Zapet para devs · WhatsApp no seu app com um prompt',
      description: `API, webhook e MCP de WhatsApp para o Lovable, Bolt, Cursor ou Claude Code. ${API_PRICE} por número, sem fidelidade. Entre na lista de espera do beta.`,
    },
  },
  empresas: {
    id: 'empresas',
    path: '/empresas',
    short: 'Para empresas',
    eyebrow: 'Para empresas que atendem pelo WhatsApp',
    title: 'Um agente de IA atendendo o seu WhatsApp',
    lede: 'Para clínicas, consultorias e quem vende e atende pelo WhatsApp. O agente responde com os seus arquivos, marca horário e chama você quando precisa.',
    tiles: [
      {
        title: 'Responde com os seus arquivos',
        text: 'Preços, horários, regras: o agente consulta a sua base de conhecimento antes de responder.',
      },
      {
        title: 'Passa para você',
        text: 'Respondeu pelo WhatsApp do celular? O agente pausa naquela conversa e deixa com você.',
      },
      {
        title: 'Marca na sua agenda',
        text: `Consulta o seu sistema, marca no Google Agenda e salva o lead, a partir do ${AGENTS_3.name}.`,
      },
      {
        title: 'Só quem fala com você',
        text: 'O agente atende a sua base. Começa conversa só quando o seu sistema pede, como um lembrete de vencimento.',
      },
    ],
    pricing: { numbers: 1, agent: true },
    faq: [
      {
        q: 'O agente manda mensagem sozinho?',
        a: 'Não. Ele responde quem escreve para você e só começa uma conversa quando o seu sistema pede, como um lembrete de consulta ou de vencimento.',
      },
      {
        q: 'Preciso de programador?',
        a: 'Para o agente, não: você configura pelo painel. Para ligar no seu sistema, a API está pronta e o prompt também.',
      },
      {
        q: 'E se eu quiser responder pessoalmente?',
        a: 'É só responder pelo WhatsApp do celular. O agente pausa naquela conversa e você segue dali.',
      },
    ],
    meta: {
      title: 'Zapet para empresas · Um agente de IA atendendo o seu WhatsApp',
      description: `Um agente de IA responde o WhatsApp da sua empresa com os seus arquivos, marca horário e chama você quando precisa. A partir de ${AGENTS_FROM_PRICE}/mês. Entre na lista de espera do beta.`,
    },
  },
};

export const AUDIENCE_PAGE_LIST: readonly AudiencePage[] = Object.values(AUDIENCE_PAGES);

// ---------------------------------------------------------------------------------------------
// Perguntas.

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
    a: 'Você cadastra Pix ou cartão e usa 1 número completo por 7 dias, com agente se o plano tiver. Avisamos por e-mail dois dias antes de cobrar. Cancelou antes, não paga nada.',
  },
  {
    q: 'O que é um cliente atendido?',
    a: `Cada pessoa com quem o agente conversou no mês conta 1, não importa quantas mensagens. A franquia vale para todos os números do plano (${clients('agents_1')}, ${clients('agents_3')} ou ${clients('agents_10')}). Passou dela, ainda há uma folga de ${AI_TOLERANCE_PERCENT}%; depois disso o agente para até o mês virar ou até você subir de plano, e o número e a API seguem funcionando.`,
  },
  {
    q: 'Por quanto tempo as conversas ficam guardadas?',
    a: `${BASE_RETENTION_DAYS} dias em todos os planos, texto e mídia. Dá para guardar por 30 dias (${ADDON_30_PRICE}/mês) ou 90 dias (${ADDON_90_PRICE}/mês), valendo para todos os seus números.`,
  },
  { q: 'Aceitam Pix?', a: 'Sim, Pix ou cartão de crédito. A cobrança é mensal.' },
  {
    q: 'Posso cancelar quando quiser?',
    a: 'Pode, com 1 clique no painel. Sem multa e sem fidelidade.',
  },
  {
    q: 'O que acontece se eu passar do plano?',
    a: `Cada número extra custa o mesmo que um número do seu plano (${unit(API)} no ${API.name}, ${unit(AGENTS_3)} no ${AGENTS_3.name}, ${unit(AGENTS_10)} no ${AGENTS_10.name}), ou você troca de plano. O painel mostra o que sai mais barato.`,
  },
  {
    q: 'E se eu me arrepender?',
    a: 'Devolvemos a primeira cobrança inteira se você pedir em até 7 dias.',
  },
];

// ---------------------------------------------------------------------------------------------
// Preços (quadros 06, 07 e S4).

export const PRICING_TITLE = 'Preço por número, com ou sem agente';
export const PRICING_LEDE = {
  short: 'Toda a API em todos os planos.',
  wide: 'Nos planos Agentes, um agente de IA responde o seu WhatsApp por você.',
  end: 'Teste 7 dias com 1 número, completo.',
} as const;

/** Faixa "Só a API", acima dos cards dos Agentes. */
export const API_BAND = {
  title: `Só a ${API.name}`,
  text: 'API, webhook, MCP, Inbox e Playground, sem agente. Para quem já tem o próprio bot ou só quer mandar avisos.',
  price: API_PRICE,
  unit: '/mês por número',
} as const;

export const ALL_IN = {
  lead: 'Passou do plano?',
  text: `O número extra custa o mesmo que um número do seu plano, proporcional aos dias. Até ${MAX_EXTRAS_WITHOUT_REVIEW} extras, é só somar. Sem fidelidade e sem plano anual por enquanto.`,
} as const;

export interface Feature {
  text: string;
  soon?: true;
}

const yes = (text: string): Feature => ({ text });
const soon = (text: string): Feature => ({ text, soon: true });

/**
 * Recursos que já fazem parte da oferta da lista; os outros saem como "em breve" (D-68).
 * São os extras de agência, que entram na F7.
 */
const SOON: readonly PlanFeature[] = ['branded_connect_link', 'team_members', 'white_label'];

export interface Plan {
  id: PlanId;
  name: string;
  /** Franquia: quantos números vêm no plano. */
  included: string;
  price: string;
  /** Sem unidade quando o preço é combinado. */
  unit: string;
  per: string;
  features: readonly Feature[];
}

const card = (p: SelfServePlan, per: string, features: readonly Feature[]): Plan => ({
  id: p.id,
  name: p.name,
  included: `${numbersLabel(p.included)} com agente`,
  price: monthly(p),
  unit: '/mês',
  per,
  features,
});

/** Cards da linha Agentes e do Agência (quadro 06). */
export const PLANS: readonly Plan[] = [
  card(AGENTS_1, `${clients('agents_1')} clientes atendidos por mês`, [
    yes('Toda a API, webhook, MCP e Inbox'),
    yes('Agente com a sua base de conhecimento'),
    yes('Passa para você quando precisa'),
  ]),
  card(AGENTS_3, `${unit(AGENTS_3)} por número · ${clients('agents_3')} clientes atendidos`, [
    yes(`Tudo do ${AGENTS_1.name}`),
    yes('Consulta o seu sistema'),
    yes('Google Agenda, leads e etiquetas'),
    yes('Vários agentes no mesmo número'),
    soon('Link de conexão com a sua marca'),
  ]),
  card(AGENTS_10, `${unit(AGENTS_10)} por número · ${clients('agents_10')} clientes atendidos`, [
    yes(`Tudo do ${AGENTS_3.name}`),
    soon('Membros de time'),
  ]),
  {
    id: 'agency',
    name: AGENCY_NAME,
    included: 'quantos números precisar',
    price: 'Sob medida',
    unit: '',
    per: 'preço combinado por volume',
    features: [
      yes(`Tudo do ${AGENTS_10.name}`),
      yes(`Agentes com o ${FRONTIER_MODEL_LABEL}`),
      soon('Painel do cliente com a sua marca'),
      yes('Conversa direta com o fundador'),
    ],
  },
];

/** Célula do comparativo: texto, incluído, não incluído ou "em breve". */
export type Cell = string | 'yes' | 'no' | 'soon';
type Row = { label: string; cells: readonly Cell[] };

const COMPARE_IDS: readonly PlanId[] = ['api', 'agents_1', 'agents_3', 'agents_10', 'agency'];

export const COMPARE_HEAD: readonly string[] = [
  API.name,
  ...AGENTS_PLANS.map((p) => p.name),
  AGENCY_NAME,
];

/** Linhas de recurso do comparativo, com o texto do quadro 06 (a tabela é a da D-135). */
const COMPARE_FEATURES: readonly [PlanFeature, string][] = [
  ['agent', 'Agente com base de conhecimento'],
  ['agent_integrations', 'Agente consulta seu sistema, agenda, leads e etiquetas'],
  ['multi_agent', 'Vários agentes no mesmo número'],
  ['branded_connect_link', 'Link de conexão com a sua marca'],
  ['team_members', 'Membros de time'],
  [
    'frontier_model',
    `${FRONTIER_MODEL_LABEL[0]?.toUpperCase()}${FRONTIER_MODEL_LABEL.slice(1)} nos agentes`,
  ],
  ['white_label', 'Painel do cliente final com a sua marca'],
];

const featureRow = ([feature, label]: [PlanFeature, string]): Row => ({
  label,
  cells: COMPARE_IDS.map((id) => {
    if (!hasFeature(id, feature)) return 'no';
    return SOON.includes(feature) ? 'soon' : 'yes';
  }),
});

const history = `${BASE_RETENTION_DAYS} dias`;

export const COMPARE_ROWS: readonly Row[] = [
  {
    label: 'Números incluídos',
    cells: ['quantos quiser', ...AGENTS_PLANS.map((p) => `${p.included}`), 'sob medida'],
  },
  {
    label: 'Preço por número e número extra',
    cells: [unit(API), ...AGENTS_PLANS.map(unit), 'combinado'],
  },
  {
    label: 'Clientes atendidos pelo agente por mês',
    cells: ['no', ...AGENTS_PLANS.map((p) => clients(p.id as AgentsPlanId)), 'combinado'],
  },
  {
    label: 'API, webhook, MCP, Playground e Inbox',
    cells: COMPARE_IDS.map((id) => (hasFeature(id, 'api') ? 'yes' : 'no')),
  },
  { label: 'Histórico das conversas', cells: COMPARE_IDS.map(() => history) },
  {
    label: `Histórico de 30 ou 90 dias (${ADDON_30_PRICE} ou ${ADDON_90_PRICE})`,
    cells: COMPARE_IDS.map(() => 'yes'),
  },
  ...COMPARE_FEATURES.map(featureRow),
];

/** Lista por plano do celular (quadro 07): título, resumo fechado e linhas quando aberto. */
export interface MobilePlan {
  id: PlanId;
  head: string;
  fr: string;
  items: readonly Feature[];
}

const agentsMobile = (p: SelfServePlan, fr: string, more: readonly Feature[]): MobilePlan => {
  const each = unit(p);
  return {
    id: p.id,
    head: `${p.name} · ${monthly(p)}`,
    fr,
    items: [
      yes(
        p.included === 1
          ? `${numbersLabel(1)} com agente · ${each}`
          : `${numbersLabel(p.included)} com agente · ${each} cada`,
      ),
      yes(`${clients(p.id as AgentsPlanId)} clientes atendidos por mês`),
      yes(`Número extra ${each}`),
      ...more,
      yes(`Histórico de ${BASE_RETENTION_DAYS} dias; 30 ou 90 como adicional`),
    ],
  };
};

export const MOBILE_PLANS: readonly MobilePlan[] = [
  {
    id: 'api',
    head: `${API.name} · ${API_PRICE}`,
    fr: `sem agente · ${API_PRICE} por número`,
    items: [
      yes(`Quantos números quiser · ${API_PRICE} cada`),
      yes('API, webhook, MCP, Playground e Inbox'),
      yes(`Histórico de ${BASE_RETENTION_DAYS} dias; 30 ou 90 como adicional`),
    ],
  },
  agentsMobile(AGENTS_1, `${numbersLabel(1)} com agente · ${clients('agents_1')} clientes`, [
    yes('Agente com base de conhecimento e transbordo'),
  ]),
  agentsMobile(AGENTS_3, numbersLabel(AGENTS_3.included), [
    yes('Consulta o seu sistema, agenda, leads e etiquetas'),
  ]),
  agentsMobile(AGENTS_10, `${numbersLabel(AGENTS_10.included)} · ${unit(AGENTS_10)} por número`, [
    yes(`Tudo do ${AGENTS_3.name}`),
    soon('Membros de time'),
  ]),
  {
    id: 'agency',
    head: `${AGENCY_NAME} · sob medida`,
    fr: `${FRONTIER_MODEL_LABEL} · preço combinado`,
    items: [
      yes('Quantos números precisar'),
      yes('Preço combinado por volume'),
      yes(`Agentes com o ${FRONTIER_MODEL_LABEL}`),
      soon('Painel do cliente com a sua marca'),
      yes('Conversa direta com o fundador'),
    ],
  },
];
