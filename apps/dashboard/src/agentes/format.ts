// Textos e dados da tela Agentes (design/telas/agentes.html, F8-00): modelos, ferramentas, horário
// e a franquia de clientes atendidos. Planos, recursos por degrau e preços vêm só de
// `@zapet/pricing`; quem decide de verdade é o servidor (402 `plan_upgrade_required`, D-135): aqui
// a tela só mostra o cadeado com o degrau escrito, no lugar de esconder.
import type { AgentWeekday } from '@zapet/contracts';
import {
  formatBRL,
  formatCount,
  hasFeature,
  type PlanFeature,
  type PlanId,
  plansOf,
} from '@zapet/pricing';
import type { IconName } from '@zapet/ui';
import type { AgentSchedule, AgentsUsage, AgentTemplate, AgentTool, PanelAgent } from './api';

/** Recurso do plano que libera cada ferramenta (tabela da D-135, como na API). */
export const TOOL_FEATURE: Readonly<Record<AgentTool, PlanFeature>> = {
  knowledge_base: 'agent',
  handoff: 'agent',
  customer_api: 'agent_integrations',
  google_calendar: 'agent_integrations',
  save_lead: 'agent_integrations',
  labels: 'agent_integrations',
};

export interface ToolInfo {
  readonly id: AgentTool;
  readonly icon: IconName;
  readonly name: string;
  /** Linha de baixo, com a ferramenta liberada. */
  readonly description: string;
  /** Linha de baixo quando o plano não libera (folha S1, "ferramentas travadas"). */
  readonly lockedDescription: string;
}

/** Ferramentas, na ordem do quadro 05. */
export const TOOLS: readonly ToolInfo[] = [
  {
    id: 'handoff',
    icon: 'user',
    name: 'Passar para uma pessoa',
    description:
      'Avisa o cliente, para de responder nesta conversa e marca a conversa na Inbox. Quando você responde pelo celular, ele também pausa.',
    lockedDescription: 'Para de responder e chama a sua equipe.',
  },
  {
    id: 'knowledge_base',
    icon: 'book',
    name: 'Base de conhecimento',
    description: 'Responde com os seus arquivos, páginas e perguntas escritas.',
    lockedDescription: 'Responde com os seus arquivos.',
  },
  {
    id: 'google_calendar',
    icon: 'cal',
    name: 'Google Agenda',
    description: 'Consulta horários livres e marca, remarca e desmarca na sua agenda.',
    lockedDescription: 'Consultar e marcar horários.',
  },
  {
    id: 'customer_api',
    icon: 'plug',
    name: 'Chamar o seu sistema',
    description: 'O agente pede, o Zapet chama a sua URL e confere a resposta antes de usar.',
    lockedDescription: 'O agente consulta o seu app por uma URL sua.',
  },
  {
    id: 'save_lead',
    icon: 'users',
    name: 'Salvar lead',
    description: 'Guarda nome, interesse e telefone e manda para o seu webhook.',
    lockedDescription: 'Guarda nome e interesse do contato.',
  },
  {
    id: 'labels',
    icon: 'tag',
    name: 'Etiquetas',
    description: 'Marca a conversa; as etiquetas aparecem na Inbox e na API.',
    lockedDescription: 'Marca as conversas por assunto.',
  },
];

export const toolName = (tool: AgentTool): string => TOOLS.find((t) => t.id === tool)?.name ?? tool;

export interface TemplateInfo {
  readonly id: AgentTemplate;
  readonly icon: IconName;
  readonly title: string;
  readonly description: string;
  /** Ferramentas que o modelo liga (as mesmas da receita da API, F8-03). */
  readonly tools: readonly AgentTool[];
}

/** Modelos do quadro 02, na ordem do quadro. */
export const TEMPLATES: readonly TemplateInfo[] = [
  {
    id: 'support',
    icon: 'smile',
    title: 'Atendimento e dúvidas',
    description: 'Responde perguntas com a base de conhecimento e chama você quando não sabe.',
    tools: ['knowledge_base', 'handoff'],
  },
  {
    id: 'scheduling',
    icon: 'cal',
    title: 'Agendamento',
    description: 'Marca, remarca e desmarca horários na sua Google Agenda.',
    tools: ['google_calendar', 'knowledge_base', 'handoff'],
  },
  {
    id: 'reminders',
    icon: 'clock',
    title: 'Cobrança e lembretes',
    description: 'Fala com o cliente só quando o seu sistema avisa, como "vence amanhã".',
    tools: ['customer_api', 'handoff'],
  },
  {
    id: 'lead_qualification',
    icon: 'tag',
    title: 'Qualificar contatos',
    description: 'Faz as perguntas certas, salva o contato e põe etiquetas.',
    tools: ['save_lead', 'labels', 'handoff'],
  },
  {
    id: 'post_sale',
    icon: 'refresh',
    title: 'Pós-venda',
    description: 'Acompanha pedidos consultando o seu sistema e resolve o comum.',
    tools: ['customer_api', 'knowledge_base', 'handoff'],
  },
  {
    id: 'blank',
    icon: 'plus',
    title: 'Do zero',
    description: 'Você escreve as instruções e escolhe as ferramentas.',
    tools: [],
  },
];

/** Etiquetas de uso do card do modelo: as ferramentas, sem o transbordo (que todo modelo tem). */
export const templateUses = (template: TemplateInfo): string[] =>
  template.tools.filter((tool) => tool !== 'handoff').map(toolName);

const isPlanId = (id: string | undefined | null): id is PlanId =>
  id === 'api' || id === 'agents_1' || id === 'agents_3' || id === 'agents_10' || id === 'agency';

/** O plano tem o recurso? Sem plano conhecido, não. */
export function planHas(planId: string | null | undefined, feature: PlanFeature): boolean {
  return isPlanId(planId) && hasFeature(planId, feature);
}

/** "Agentes 3": o primeiro degrau que libera o recurso, para o cadeado. */
export function lowestPlanName(feature: PlanFeature): string {
  return plansOf('agents').find((plan) => hasFeature(plan.id, feature))?.name ?? 'Agência';
}

/** Ferramenta travada no plano: o nome do degrau que libera; `null` se liberada. */
export function toolLock(planId: string | null | undefined, tool: AgentTool): string | null {
  return planHas(planId, TOOL_FEATURE[tool]) ? null : lowestPlanName(TOOL_FEATURE[tool]);
}

/** Modelo travado: o degrau da primeira ferramenta que o plano não libera. */
export function templateLock(
  planId: string | null | undefined,
  template: TemplateInfo,
): string | null {
  for (const tool of template.tools) {
    const lock = toolLock(planId, tool);
    if (lock) return lock;
  }
  return null;
}

/** "a partir de R$ 97/mês com 1 número": o primeiro plano Agentes, para a oferta do plano API. */
export function agentsEntryOffer(): string {
  const entry = plansOf('agents')[0];
  if (!entry) return '';
  return `a partir de ${formatBRL(entry.monthlyCents)}/mês com ${entry.included} ${entry.included === 1 ? 'número' : 'números'}`;
}

/** "2.130": número com o separador de milhar do pt-BR. */
export { formatCount };

const SAO_PAULO_DAY = new Intl.DateTimeFormat('pt-BR', {
  timeZone: 'America/Sao_Paulo',
  day: '2-digit',
  month: '2-digit',
});

/** "16/12" no fuso de São Paulo, o mesmo em que a franquia vira o mês (F8-04). */
export function day(iso: string): string {
  const at = new Date(iso);
  return Number.isNaN(at.getTime()) ? '' : SAO_PAULO_DAY.format(at);
}

/** "mês de 01/12 a 31/12": a franquia é por mês de calendário (F8-04). */
export function periodText(usage: AgentsUsage): string {
  const end = new Date(new Date(usage.resetsAt).getTime() - 1);
  return `mês de ${day(usage.periodStart)} a ${day(end.toISOString())}`;
}

/** Largura da barra e posição do traço dos 100% no trilho que vai até a folga (D-136). */
export function meterGeometry(usage: AgentsUsage): { fill: number; mark: number } {
  const top = Math.max(1, usage.hardLimit);
  return {
    fill: Math.min(100, (usage.served / top) * 100),
    mark: (usage.included / top) * 100,
  };
}

export const WEEKDAYS: readonly AgentWeekday[] = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];

const DAY_SHORT: Readonly<Record<AgentWeekday, string>> = {
  mon: 'seg',
  tue: 'ter',
  wed: 'qua',
  thu: 'qui',
  fri: 'sex',
  sat: 'sáb',
  sun: 'dom',
};

/** "8h", "19h", "12h30". */
export function hourText(hhmm: string): string {
  const [h = '0', m = '00'] = hhmm.split(':');
  const hour = Number(h);
  return m === '00' ? `${hour}h` : `${hour}h${m}`;
}

function daysText(days: readonly AgentWeekday[]): string {
  const sorted = WEEKDAYS.filter((d) => days.includes(d));
  const first = sorted[0];
  const last = sorted[sorted.length - 1];
  if (!first || !last) return '';
  if (sorted.length === 1) return DAY_SHORT[first];
  const contiguous = WEEKDAYS.indexOf(last) - WEEKDAYS.indexOf(first) === sorted.length - 1;
  return contiguous
    ? `${DAY_SHORT[first]} a ${DAY_SHORT[last]}`
    : sorted.map((d) => DAY_SHORT[d]).join(', ');
}

/** "seg a sex, 8h às 19h · sáb, 8h às 12h", ou "o tempo todo". */
export function scheduleText(schedule: AgentSchedule | null): string {
  if (!schedule || schedule.windows.length === 0) return 'o tempo todo';
  return schedule.windows
    .map((w) => `${daysText(w.days)}, ${hourText(w.start)} às ${hourText(w.end)}`)
    .join(' · ');
}

/** O que a linha da lista diz embaixo do nome (quadro 01 e folha S1). */
export function whenText(agent: PanelAgent): string {
  if (agent.status === 'kept') return `guardado em ${day(agent.updatedAt)}`;
  if (agent.number === null) return 'sem número · escolha um em Número e horário';
  if (agent.status === 'enabled' && agent.number.status !== 'connected' && agent.mode === 'live') {
    return 'o número caiu · reconectar em Instâncias';
  }
  if (agent.status === 'draft') return 'falta testar e ligar';
  if (agent.routing?.fallback) return 'quando os outros agentes do número não atendem';
  if (agent.routing?.by === 'topic' && agent.routing.topics?.length) {
    return `assuntos: ${agent.routing.topics.join(', ')}`;
  }
  return scheduleText(agent.schedule);
}
