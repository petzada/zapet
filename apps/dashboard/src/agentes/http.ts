// `AgentesApi` de verdade: rotas de sessão do painel em `/dashboard/agents` (F8-08) e, para os
// números, `/dashboard/instances`, com o cookie de sessão (nunca uma API key: `/v1/agents` é da
// key do projeto e recusa navegador). Formato das rotas em `@zapet/contracts`
// (`dashboard-agents.ts`). Erros em problem+json (D-21): `hint` e `detail` chegam prontos.
import {
  type AgentUpdateRequest,
  DASHBOARD_AGENTS_PATH,
  DASHBOARD_INSTANCES_PATH,
  type DashboardAgent,
  type DashboardAgentCreateRequest,
  type DashboardAgentsSummaryBody,
  type DashboardInstance,
  isDashboardAgent,
  isDashboardAgentsSummaryBody,
} from '@zapet/contracts';
import { formatPhone } from '../inicio';
import type {
  AgentesApi,
  AgentMode,
  AgentNumber,
  AgentPatch,
  AgentsSummary,
  PanelAgent,
} from './api';

export { DASHBOARD_AGENTS_PATH };

export interface AgentesApiOptions {
  /** Origem da API, sem barra no fim. */
  readonly baseUrl: string;
  readonly fetch?: typeof fetch;
}

/** Resposta de erro da API (problem+json): `status`, `code` e o texto pronto para a tela. */
export class AgentesRequestError extends Error {
  readonly status: number;
  readonly code: string | null;
  readonly detail: string | null;
  readonly hint: string | null;

  constructor(status: number, problem: Record<string, unknown> | null) {
    super(`A API de agentes respondeu ${status}.`);
    this.name = 'AgentesRequestError';
    this.status = status;
    this.code = typeof problem?.code === 'string' ? problem.code : null;
    this.detail = typeof problem?.detail === 'string' ? problem.detail : null;
    this.hint = typeof problem?.hint === 'string' ? problem.hint : null;
  }
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** Agente da API → agente da tela (camelCase, telefone formatado). */
export function toAgent(body: DashboardAgent): PanelAgent {
  return {
    id: body.id,
    projectId: body.project_id,
    mode: body.mode === 'live' ? 'live' : 'test',
    name: body.name,
    template: body.template,
    instructions: body.instructions,
    schedule: body.schedule,
    tools: [...body.tools],
    routing: body.routing,
    status: body.status,
    number: body.instance && {
      id: body.instance.id,
      name: body.instance.name,
      phone: body.instance.phone === null ? null : formatPhone(body.instance.phone),
      status: body.instance.status,
      storeConversations: body.instance.store_conversations,
    },
    clientsServed: body.clients_served,
    pausedHandoff: body.paused_handoff,
    pausedPhone: body.paused_phone,
    createdAt: body.created_at,
    updatedAt: body.updated_at,
  };
}

export function toSummary(body: DashboardAgentsSummaryBody): AgentsSummary {
  return {
    plan: body.plan && { id: body.plan.id, name: body.plan.name },
    usage: body.usage && {
      served: body.usage.served,
      included: body.usage.included,
      hardLimit: body.usage.hard_limit,
      state: body.usage.state,
      percent: body.usage.percent,
      periodStart: body.usage.period_start,
      resetsAt: body.usage.resets_at,
    },
  };
}

function toNumber(body: DashboardInstance): AgentNumber {
  return {
    id: body.id,
    name: body.name,
    phone: body.connected_phone === null ? null : formatPhone(body.connected_phone),
    status: body.status,
    // A lista de instâncias não traz a Inbox; quem precisa saber lê no agente.
    storeConversations: true,
  };
}

/** Corpo do PATCH no formato da API (snake_case), só com o que veio. */
export function patchBody(patch: AgentPatch): AgentUpdateRequest {
  return {
    ...(patch.instanceId !== undefined && { instance_id: patch.instanceId }),
    ...(patch.name !== undefined && { name: patch.name }),
    ...(patch.instructions !== undefined && { instructions: patch.instructions }),
    ...(patch.schedule !== undefined && { schedule: patch.schedule }),
    ...(patch.tools !== undefined && { tools: [...patch.tools] }),
    ...(patch.routing !== undefined && { routing: patch.routing }),
    ...(patch.enabled !== undefined && { enabled: patch.enabled }),
  };
}

export function createAgentesApi(options: AgentesApiOptions): AgentesApi {
  const base = options.baseUrl.replace(/\/+$/, '');
  const doFetch = options.fetch ?? ((input, init) => fetch(input, init));

  async function call(method: string, path: string, body?: unknown): Promise<unknown> {
    const response = await doFetch(`${base}${path}`, {
      method,
      credentials: 'include',
      headers: {
        Accept: 'application/json',
        ...(body !== undefined && { 'Content-Type': 'application/json' }),
      },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });
    if (response.status === 204) return null;
    const parsed: unknown = await response.json().catch(() => null);
    if (!response.ok) {
      throw new AgentesRequestError(response.status, isObject(parsed) ? parsed : null);
    }
    return parsed;
  }

  async function agent(method: string, path: string, body?: unknown): Promise<PanelAgent> {
    const parsed = await call(method, path, body);
    if (!isDashboardAgent(parsed)) throw new AgentesRequestError(502, null);
    return toAgent(parsed);
  }

  const one = (id: string) => `${DASHBOARD_AGENTS_PATH}/${encodeURIComponent(id)}`;

  return {
    async list(projectId: string, mode: AgentMode) {
      const query = new URLSearchParams({ project_id: projectId, mode });
      const parsed = await call('GET', `${DASHBOARD_AGENTS_PATH}?${query}`);
      if (
        !isObject(parsed) ||
        !Array.isArray(parsed.data) ||
        !parsed.data.every(isDashboardAgent)
      ) {
        throw new AgentesRequestError(502, null);
      }
      return (parsed.data as DashboardAgent[]).map(toAgent);
    },
    async summary() {
      const parsed = await call('GET', `${DASHBOARD_AGENTS_PATH}/summary`);
      if (!isDashboardAgentsSummaryBody(parsed)) throw new AgentesRequestError(502, null);
      return toSummary(parsed);
    },
    get: (agentId) => agent('GET', one(agentId)),
    create: (input) =>
      agent('POST', DASHBOARD_AGENTS_PATH, {
        project_id: input.projectId,
        mode: input.mode,
        instance_id: input.instanceId,
        template: input.template,
        ...(input.name !== undefined && { name: input.name }),
      } satisfies DashboardAgentCreateRequest),
    update: (agentId, patch) => agent('PATCH', one(agentId), patchBody(patch)),
    async remove(agentId) {
      await call('DELETE', one(agentId));
    },
    async numbers(projectId: string, mode: AgentMode) {
      const query = new URLSearchParams({ project_id: projectId, mode, limit: '100' });
      const parsed = await call('GET', `${DASHBOARD_INSTANCES_PATH}?${query}`);
      if (!isObject(parsed) || !Array.isArray(parsed.data))
        throw new AgentesRequestError(502, null);
      return (parsed.data as DashboardInstance[]).map(toNumber);
    },
  };
}
