// Servidor falso dos agentes, em memória: para os testes e para olhar a tela no `pnpm dev` sem
// API. Faz o papel de `/dashboard/agents` com o essencial das regras do degrau (D-135), que no
// servidor de verdade moram em `apps/api/src/agents/policy.ts`. Os nomes são os dos quadros de
// design (inventados).
import { agentsPerNumber, aiAllowance, aiUsage, type PlanId } from '@zapet/pricing';
import type {
  AgentCreate,
  AgentesApi,
  AgentMode,
  AgentNumber,
  AgentPatch,
  AgentsSummary,
  AgentTool,
  PanelAgent,
} from '../api';
import { lowestPlanName, planHas, TEMPLATES, TOOL_FEATURE, toolName } from '../format';
import { AgentesRequestError } from '../http';

export const FAKE_PROJECT_ID = 'proj_fake_padrao';

const SORRISO: AgentNumber = {
  id: 'inst_fake_sorriso',
  name: 'Clínica Sorriso Odontologia',
  phone: '+55 11 97777-1020',
  status: 'connected',
  storeConversations: true,
};
const AGENDA: AgentNumber = {
  id: 'inst_fake_agenda',
  name: 'Agendamentos',
  phone: '+55 11 96543-2100',
  status: 'connected',
  storeConversations: true,
};
const MOEMA: AgentNumber = {
  id: 'inst_fake_moema',
  name: 'Recepção Unidade Moema',
  phone: '+55 11 95555-4433',
  status: 'connected',
  storeConversations: true,
};

/** Os três números do quadro 01 (Agentes 3 · 3 de 3 instâncias). */
export const fakeNumbers: readonly AgentNumber[] = [SORRISO, AGENDA, MOEMA];

export const FAKE_INSTRUCTIONS = [
  'Você atende a recepção da Clínica Sorriso Odontologia.',
  '- Responda dúvidas sobre tratamentos, convênios e preços usando a base de conhecimento.',
  '- Para marcar, remarcar ou desmarcar consulta, use a Google Agenda da clínica.',
  '- Nunca dê diagnóstico. Se a pessoa falar de dor forte ou sangramento, passe para uma pessoa.',
  '- Fale de um jeito acolhedor e curto, como a recepção fala no WhatsApp.',
].join('\n');

const base = (
  id: string,
  over: Partial<PanelAgent> & Pick<PanelAgent, 'name' | 'number'>,
): PanelAgent => ({
  id,
  projectId: FAKE_PROJECT_ID,
  mode: 'live',
  template: 'support',
  instructions: FAKE_INSTRUCTIONS,
  schedule: null,
  tools: ['knowledge_base', 'handoff'],
  routing: null,
  status: 'enabled',
  clientsServed: 0,
  pausedHandoff: 0,
  pausedPhone: 0,
  createdAt: '2026-12-02T13:00:00.000Z',
  updatedAt: '2026-12-10T13:00:00.000Z',
  ...over,
});

/** Quadro 01: 4 agentes em 3 números; a Recepção divide o número com Fora do horário. */
export function fakeAgents(): PanelAgent[] {
  return [
    base('agt_fake_recepcao', {
      name: 'Recepção',
      number: SORRISO,
      tools: ['knowledge_base', 'handoff', 'google_calendar', 'labels'],
      schedule: {
        timezone: 'America/Sao_Paulo',
        windows: [
          { days: ['mon', 'tue', 'wed', 'thu', 'fri'], start: '08:00', end: '19:00' },
          { days: ['sat'], start: '08:00', end: '12:00' },
        ],
      },
      routing: { by: 'schedule', fallback: false },
      clientsServed: 1012,
      pausedHandoff: 38,
      pausedPhone: 12,
      createdAt: '2026-12-02T13:00:00.000Z',
    }),
    base('agt_fake_fora', {
      name: 'Fora do horário',
      number: SORRISO,
      routing: { by: 'schedule', fallback: true },
      clientsServed: 314,
      createdAt: '2026-12-02T12:00:00.000Z',
    }),
    base('agt_fake_agenda', {
      name: 'Agendamentos',
      number: AGENDA,
      template: 'scheduling',
      tools: ['google_calendar', 'knowledge_base', 'handoff'],
      clientsServed: 804,
      createdAt: '2026-12-01T12:00:00.000Z',
    }),
    base('agt_fake_cobranca', {
      name: 'Cobrança de mensalidade',
      number: MOEMA,
      template: 'reminders',
      tools: ['customer_api', 'handoff'],
      status: 'draft',
      createdAt: '2026-11-30T12:00:00.000Z',
    }),
  ];
}

/** Resumo com o plano e os clientes atendidos no mês de dezembro. */
export function fakeSummary(plan: PlanId = 'agents_3', served = 2130): AgentsSummary {
  const names: Record<PlanId, string> = {
    api: 'API',
    agents_1: 'Agentes 1',
    agents_3: 'Agentes 3',
    agents_10: 'Agentes 10',
    agency: 'Agência',
  };
  const allowance = aiAllowance(plan);
  const usage = allowance ? aiUsage(allowance, served) : null;
  return {
    plan: { id: plan, name: names[plan] },
    usage: usage && {
      served: usage.served,
      included: usage.included,
      hardLimit: usage.hardLimit,
      state: usage.state,
      percent: usage.percent,
      periodStart: '2026-12-01T03:00:00.000Z',
      resetsAt: '2027-01-01T03:00:00.000Z',
    },
  };
}

export interface FakeAgentesOptions {
  readonly agents?: readonly PanelAgent[];
  readonly numbers?: readonly AgentNumber[];
  readonly summary?: AgentsSummary;
  /** Atraso de cada chamada, em ms (para ver os esqueletos no `pnpm dev`). */
  readonly delayMs?: number;
}

export interface FakeAgentes extends AgentesApi {
  /** Agentes guardados agora (para os testes conferirem). */
  readonly agents: () => readonly PanelAgent[];
  /** Faz a próxima chamada falhar com este erro. */
  failNext(error: Error): void;
}

const upgrade = (detail: string, hint: string) =>
  new AgentesRequestError(402, { code: 'plan_upgrade_required', detail, hint });

export function createFakeAgentes(options: FakeAgentesOptions = {}): FakeAgentes {
  let agents: PanelAgent[] = [...(options.agents ?? [])];
  const numbers = [...(options.numbers ?? fakeNumbers)];
  const summary = options.summary ?? fakeSummary();
  let pending: Error | null = null;
  let seq = 0;

  const planId = summary.plan?.id ?? null;

  async function step(): Promise<void> {
    if (options.delayMs) await new Promise((r) => setTimeout(r, options.delayMs));
    if (pending) {
      const error = pending;
      pending = null;
      throw error;
    }
  }

  function requireAgents(): void {
    if (planHas(planId, 'agent')) return;
    throw upgrade(
      'O plano API não tem agente de IA.',
      'Mude para um plano Agentes no painel, em Plano. Os agentes guardados voltam desligados.',
    );
  }

  function requireTools(tools: readonly AgentTool[]): void {
    const blocked = tools.filter((tool) => !planHas(planId, TOOL_FEATURE[tool]));
    const first = blocked[0];
    if (!first) return;
    throw upgrade(
      `O seu plano não libera: ${blocked.map(toolName).join(', ')}.`,
      `Vem a partir do ${lowestPlanName(TOOL_FEATURE[first])}. Mude no painel, em Plano.`,
    );
  }

  function find(id: string): PanelAgent {
    const agent = agents.find((a) => a.id === id);
    if (!agent) {
      throw new AgentesRequestError(404, {
        code: 'not_found',
        detail: 'Esse agente não existe nesta conta.',
        hint: 'Atualize a tela Agentes.',
      });
    }
    return agent;
  }

  function roomOnNumber(instanceId: string, exceptId: string | null): void {
    const limit = planHas(planId, 'agent') && planId ? agentsPerNumber(planId as PlanId) : 0;
    const others = agents.filter(
      (a) => a.number?.id === instanceId && a.status !== 'kept' && a.id !== exceptId,
    ).length;
    if (limit === null || others < (limit ?? 0)) return;
    throw upgrade(
      'O seu plano tem um agente por número, e este número já tem.',
      `Vários agentes no mesmo número vêm a partir do ${lowestPlanName('multi_agent')}. Mude no painel, em Plano, ou use outro número.`,
    );
  }

  return {
    agents: () => agents,
    failNext(error) {
      pending = error;
    },
    async list(projectId: string, mode: AgentMode) {
      await step();
      return agents
        .filter((a) => a.projectId === projectId && a.mode === mode)
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    },
    async summary() {
      await step();
      return summary;
    },
    async get(agentId) {
      await step();
      return find(agentId);
    },
    async create(input: AgentCreate) {
      await step();
      requireAgents();
      const template = TEMPLATES.find((t) => t.id === input.template) ?? TEMPLATES[0];
      if (!template) throw new Error('sem modelo');
      requireTools(template.tools);
      const number = numbers.find((n) => n.id === input.instanceId);
      if (!number) throw new AgentesRequestError(404, { code: 'not_found' });
      roomOnNumber(number.id, null);
      seq += 1;
      const now = new Date().toISOString();
      const created: PanelAgent = {
        ...base(`agt_fake_novo_${seq}`, { name: input.name ?? template.title, number }),
        projectId: input.projectId,
        mode: input.mode,
        template: template.id,
        instructions: input.template === 'blank' ? '' : FAKE_INSTRUCTIONS,
        tools: [...template.tools],
        status: 'draft',
        createdAt: now,
        updatedAt: now,
      };
      agents = [created, ...agents];
      return created;
    },
    async update(agentId, patch: AgentPatch) {
      await step();
      const current = find(agentId);
      requireAgents();
      if (patch.tools) requireTools(patch.tools);
      if (patch.routing && !planHas(planId, 'multi_agent')) {
        throw upgrade(
          'O seu plano tem um agente por número.',
          `Dividir o número vem a partir do ${lowestPlanName('multi_agent')}.`,
        );
      }
      const number =
        patch.instanceId !== undefined
          ? (numbers.find((n) => n.id === patch.instanceId) ?? null)
          : current.number;
      if (number && number.id !== current.number?.id) roomOnNumber(number.id, current.id);
      let status = current.status;
      if (patch.enabled === true) status = 'enabled';
      else if (patch.enabled === false && status !== 'kept') status = 'disabled';
      if (status === 'enabled' && (patch.instructions ?? current.instructions) === '') {
        throw new AgentesRequestError(422, {
          code: 'validation_failed',
          detail: 'O agente não tem instruções.',
          hint: 'Escreva o que ele faz e como fala, depois ligue.',
        });
      }
      const next: PanelAgent = {
        ...current,
        number,
        status,
        ...(patch.name !== undefined && { name: patch.name }),
        ...(patch.instructions !== undefined && { instructions: patch.instructions }),
        ...(patch.schedule !== undefined && { schedule: patch.schedule }),
        ...(patch.tools !== undefined && { tools: [...patch.tools] }),
        ...(patch.routing !== undefined && { routing: patch.routing }),
        updatedAt: new Date().toISOString(),
      };
      agents = agents.map((a) => (a.id === agentId ? next : a));
      return next;
    },
    async remove(agentId) {
      await step();
      find(agentId);
      agents = agents.filter((a) => a.id !== agentId);
    },
    async numbers(_projectId: string, _mode: AgentMode) {
      await step();
      return numbers;
    },
  };
}

/**
 * Cenário do `pnpm dev` (`VITE_FAKE_AGENTES`). Os agentes valem nos dois modos, para o seletor
 * Teste/Produção mostrar a mesma lista.
 */
export function fakeScenario(name: string | undefined): FakeAgentes {
  const both = (list: readonly PanelAgent[]): PanelAgent[] =>
    list.flatMap((a) => [a, { ...a, id: `${a.id}_teste`, mode: 'test' as const }]);
  const kept = (list: readonly PanelAgent[]): PanelAgent[] =>
    list.map((a) => ({ ...a, status: 'kept' as const }));
  switch (name) {
    case '80':
      return createFakeAgentes({
        agents: both(fakeAgents()),
        summary: fakeSummary('agents_3', 2412),
      });
    case 'folga':
      return createFakeAgentes({
        agents: both(fakeAgents()),
        summary: fakeSummary('agents_3', 3264),
      });
    case 'parado':
      return createFakeAgentes({
        agents: both(fakeAgents()),
        summary: fakeSummary('agents_3', 3600),
      });
    case 'api':
      return createFakeAgentes({ summary: fakeSummary('api', 0) });
    case 'guardados':
      return createFakeAgentes({
        agents: both(kept(fakeAgents())),
        summary: fakeSummary('api', 0),
      });
    case 'vazio':
      return createFakeAgentes({ summary: fakeSummary('agents_1', 0) });
    default:
      return createFakeAgentes({ agents: both(fakeAgents()) });
  }
}
