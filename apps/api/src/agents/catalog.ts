// Modelos de agente e ferramentas (F8-03, D-135, D-138). Os modelos são receitas de partida por
// tipo de atendimento: nome, instruções e ferramentas. Que degrau libera cada ferramenta é dado
// aqui (ferramenta → recurso de `@zapet/pricing`); que degrau tem cada recurso, só no pricing.
import type { AgentTemplate, AgentTool } from '@zapet/contracts';
import type { PlanFeature } from '@zapet/pricing';

/** Recurso do plano que libera cada ferramenta (tabela da D-135). */
export const TOOL_FEATURE: Readonly<Record<AgentTool, PlanFeature>> = {
  knowledge_base: 'agent',
  handoff: 'agent',
  customer_api: 'agent_integrations',
  google_calendar: 'agent_integrations',
  save_lead: 'agent_integrations',
  labels: 'agent_integrations',
};

export const AGENT_TOOLS = Object.keys(TOOL_FEATURE) as AgentTool[];

/** Nome da ferramenta nos textos de erro. */
export const TOOL_LABELS: Readonly<Record<AgentTool, string>> = {
  knowledge_base: 'base de conhecimento',
  handoff: 'passar para uma pessoa',
  customer_api: 'chamar o seu sistema',
  google_calendar: 'Google Agenda',
  save_lead: 'salvar lead',
  labels: 'etiquetas',
};

export interface AgentRecipe {
  /** Nome inicial do agente (só para quem configura; o cliente não vê). */
  readonly name: string;
  readonly instructions: string;
  readonly tools: readonly AgentTool[];
}

/** Receitas dos modelos do quadro "Novo agente" (design/telas/agentes.html, F8-00). */
export const AGENT_TEMPLATES: Readonly<Record<AgentTemplate, AgentRecipe>> = {
  support: {
    name: 'Atendimento e dúvidas',
    instructions: [
      'Você atende os clientes pelo WhatsApp.',
      '- Responda dúvidas usando só a base de conhecimento e estas instruções.',
      '- Se não souber, diga que vai verificar e passe para uma pessoa.',
      '- Fale de um jeito acolhedor e curto, como se fala no WhatsApp.',
    ].join('\n'),
    tools: ['knowledge_base', 'handoff'],
  },
  scheduling: {
    name: 'Agendamento',
    instructions: [
      'Você marca, remarca e desmarca horários pelo WhatsApp.',
      '- Consulte os horários livres na agenda antes de oferecer.',
      '- Confirme dia, hora e local antes de marcar.',
      '- Se a pessoa pedir algo fora de agendamento, passe para uma pessoa.',
    ].join('\n'),
    tools: ['google_calendar', 'knowledge_base', 'handoff'],
  },
  reminders: {
    name: 'Cobrança e lembretes',
    instructions: [
      'Você fala com o cliente só quando o sistema avisa (ex.: "vence amanhã").',
      '- Explique o motivo do contato em uma frase.',
      '- Consulte o sistema antes de informar valores ou datas.',
      '- Nunca pressione. Se a pessoa quiser negociar, passe para uma pessoa.',
    ].join('\n'),
    tools: ['customer_api', 'handoff'],
  },
  lead_qualification: {
    name: 'Qualificar contatos',
    instructions: [
      'Você conversa com quem chega pelo WhatsApp para entender o que a pessoa procura.',
      '- Pergunte uma coisa de cada vez: nome, interesse e prazo.',
      '- Salve o contato e marque a conversa com a etiqueta do interesse.',
      '- Quando a pessoa estiver pronta para comprar, passe para uma pessoa.',
    ].join('\n'),
    tools: ['save_lead', 'labels', 'handoff'],
  },
  post_sale: {
    name: 'Pós-venda',
    instructions: [
      'Você acompanha pedidos de quem já comprou.',
      '- Consulte o sistema para dizer a situação do pedido.',
      '- Resolva dúvidas comuns com a base de conhecimento.',
      '- Troca, devolução ou reclamação: passe para uma pessoa.',
    ].join('\n'),
    tools: ['customer_api', 'knowledge_base', 'handoff'],
  },
  blank: {
    name: 'Novo agente',
    instructions: '',
    tools: [],
  },
};

export const AGENT_TEMPLATE_IDS = Object.keys(AGENT_TEMPLATES) as AgentTemplate[];
