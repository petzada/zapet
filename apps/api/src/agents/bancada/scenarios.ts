// Cenários sintéticos da bancada de custo (F8-10, D-136). Empresa, pessoas, preços e base de
// conhecimento são inventados: nada aqui vem de cliente, da Inbox ou do banco. O texto é fixo
// (determinístico) para as rodadas serem comparáveis entre si.
import type { AgentTool } from '@zapet/contracts';
import { KB_CHUNK_CHARS, KB_SEARCH_RESULTS } from '../tools/knowledge.js';

export const SCENARIO_IDS = [
  'curta',
  'media',
  'longa',
  'base_grande',
  'instrucoes_longas',
] as const;

export type ScenarioId = (typeof SCENARIO_IDS)[number];

export interface Scenario {
  readonly id: ScenarioId;
  /** O que o cenário representa, para o relatório. */
  readonly label: string;
  readonly instructions: string;
  /** Ferramentas ligadas no agente (como no painel). */
  readonly tools: readonly AgentTool[];
  /** Mensagens do contato, uma por execução do agente (cada uma é uma resposta). */
  readonly turns: readonly string[];
}

const COMPANY = 'Clínica Veterinária Bicho Feliz (empresa fictícia)';

const INSTRUCTIONS = [
  `Você atende pelo WhatsApp da ${COMPANY}.`,
  'Atendimento de segunda a sábado, das 8h às 19h. Endereço: Rua das Acácias, 100, Centro.',
  'Serviços: consulta clínica (R$ 150), vacina V10 (R$ 90), vacina antirrábica (R$ 60), banho e tosa (a partir de R$ 70, depende do porte), castração (sob avaliação).',
  'Para marcar horário, peça o nome do tutor, o nome e a espécie do animal e o melhor dia. Diga que a equipe confirma o horário pelo WhatsApp.',
  'Emergência fora do horário: oriente procurar o hospital 24 h mais próximo.',
  'Seja simpático e objetivo. Não dê diagnóstico: oriente trazer o animal para consulta.',
].join('\n');

/** Instruções no limite do painel (20.000 caracteres): o cliente colou um manual inteiro. */
function longInstructions(): string {
  const lines = [INSTRUCTIONS, '', 'Manual interno de atendimento:'];
  let n = 1;
  while (lines.join('\n').length < 19_500) {
    lines.push(
      `${n}. Situação ${n}: quando o tutor perguntar sobre o procedimento ${n}, explique que o preparo leva ${(n % 5) + 1} dias, que o animal precisa de jejum de ${(n % 3) + 6} horas e que o valor parte de R$ ${80 + n * 5}. Reforce que a equipe confirma tudo na consulta de avaliação e que o pagamento aceita Pix, cartão e dinheiro.`,
    );
    n += 1;
  }
  return lines.join('\n').slice(0, 19_900);
}

const BASE_TOOLS: readonly AgentTool[] = ['handoff', 'save_lead'];

export const SCENARIOS: Readonly<Record<ScenarioId, Scenario>> = {
  curta: {
    id: 'curta',
    label: 'Curta: uma dúvida e um obrigado',
    instructions: INSTRUCTIONS,
    tools: BASE_TOOLS,
    turns: ['Oi, vocês abrem no sábado?', 'Obrigado!'],
  },
  media: {
    id: 'media',
    label: 'Média: dúvida, preço e pedido de horário',
    instructions: INSTRUCTIONS,
    tools: BASE_TOOLS,
    turns: [
      'Boa tarde! Queria saber o preço da vacina V10.',
      'É para um cachorro de 2 anos, ele nunca tomou.',
      'Precisa de consulta antes ou posso só aplicar?',
      'Entendi. Quero marcar para sábado de manhã. Meu nome é Ana e o cachorro é o Thor.',
      'Perfeito, obrigada!',
    ],
  },
  longa: {
    id: 'longa',
    label: 'Longa: atendimento com idas e vindas (14 mensagens do contato)',
    instructions: INSTRUCTIONS,
    tools: BASE_TOOLS,
    turns: [
      'Olá, bom dia. Tenho dois gatos e um cachorro e queria entender os serviços de vocês.',
      'Os gatos têm 3 e 5 anos. O cachorro é um vira-lata grande de 7 anos.',
      'Quanto fica o banho e tosa do cachorro grande?',
      'E os gatos, vocês fazem banho em gato também?',
      'O mais novo está espirrando muito desde ontem, é grave?',
      'Ele está comendo normal, só espirra e o olho está um pouco molhado.',
      'Ok, então quero marcar uma consulta para ele. Tem horário amanhã à tarde?',
      'Pode ser às 15h. Meu nome é Carlos e o gato é o Mingau.',
      'Aproveitando: a vacina antirrábica dos três está vencida. Dá para aplicar no mesmo dia?',
      'O cachorro fica muito agitado em consultório. Vocês têm alguma orientação?',
      'Vocês aceitam cartão? Parcelam?',
      'E tem estacionamento perto?',
      'Beleza. Então fica consulta do Mingau amanhã 15h e as vacinas dos três no sábado, certo?',
      'Muito obrigado pela paciência, até amanhã!',
    ],
  },
  base_grande: {
    id: 'base_grande',
    label: 'Base de conhecimento grande: o agente consulta a base a cada dúvida',
    instructions: `${INSTRUCTIONS}\nUse sempre a base de conhecimento antes de responder sobre serviços, preços e políticas.`,
    tools: ['knowledge_base', ...BASE_TOOLS],
    turns: [
      'Oi! Quais exames vocês fazem para gato idoso?',
      'Quanto custa o check-up completo?',
      'Vocês têm plano de saúde pet ou pacote mensal?',
      'Qual a política de cancelamento de consulta?',
      'E para castração, qual o preparo e o valor?',
      'Obrigada, vou pensar e volto a falar.',
    ],
  },
  instrucoes_longas: {
    id: 'instrucoes_longas',
    label: 'Instruções longas: 20.000 caracteres de instruções em toda chamada',
    instructions: longInstructions(),
    tools: BASE_TOOLS,
    turns: [
      'Oi, como funciona o preparo do procedimento 12?',
      'Precisa de jejum?',
      'Quanto custa?',
      'Obrigado!',
    ],
  },
};

const KB_TOPICS = [
  'Exames laboratoriais',
  'Check-up geriátrico',
  'Planos e pacotes',
  'Política de cancelamento',
  'Castração e pós-operatório',
  'Vacinação',
  'Banho e tosa',
  'Internação',
];

/**
 * Trechos sintéticos da base, no tamanho dos trechos reais (`KB_CHUNK_CHARS`, até
 * `KB_SEARCH_RESULTS` por busca). A escolha depende só da consulta: mesma consulta, mesmo texto.
 */
export function syntheticKnowledge(query: string): { title: string; content: string }[] {
  let seed = 0;
  for (const ch of query) seed = (seed * 31 + (ch.codePointAt(0) ?? 0)) % 9973;
  const out: { title: string; content: string }[] = [];
  for (let i = 0; i < KB_SEARCH_RESULTS; i += 1) {
    const topic = KB_TOPICS[(seed + i) % KB_TOPICS.length] as string;
    const parts: string[] = [];
    let k = 0;
    while (parts.join(' ').length < KB_CHUNK_CHARS - 150) {
      const v = (seed + i * 7 + k) % 50;
      parts.push(
        `${topic}, item ${k + 1}: o valor de referência é R$ ${60 + v * 4},00, o prazo é de ${(v % 6) + 1} dias úteis e a equipe orienta o tutor sobre preparo, jejum e retorno.`,
      );
      k += 1;
    }
    out.push({ title: `${topic} (documento ${(seed % 40) + 1})`, content: parts.join(' ') });
  }
  return out;
}
