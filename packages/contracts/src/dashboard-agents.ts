// Rotas do painel para a tela Agentes (F8-08): contrato interno entre a API
// (`apps/api/src/dashboard/agents.ts`) e o painel (`apps/dashboard/src/agentes`). Como as outras
// rotas `/dashboard/*`, não é API pública e não está na OpenAPI: quem chama é o painel, com o
// cookie de sessão (nunca uma API key). As regras são as da `/v1/agents` (F8-03): o servidor usa o
// mesmo store, com o projeto e o modo do agente no lugar dos da key.
//
// - `GET    /dashboard/agents?project_id=&mode=`  → `DashboardAgentList` (até 100, mais novo antes)
// - `GET    /dashboard/agents/summary`            → `DashboardAgentsSummaryBody`: plano e franquia
//                                                   de clientes atendidos no mês (D-136)
// - `POST   /dashboard/agents`                    → `DashboardAgentCreateRequest` → `DashboardAgent`
// - `GET    /dashboard/agents/{agent_id}`         → `DashboardAgent`
// - `PATCH  /dashboard/agents/{agent_id}`         → `AgentUpdateRequest` → `DashboardAgent`
// - `DELETE /dashboard/agents/{agent_id}`         → `204`. As conversas ficam na Inbox.
//
// Campos em inglês e snake_case (D-17). Erros em problem+json (D-21); os limites do degrau
// respondem `402 plan_upgrade_required` com o plano que libera no `hint` (D-135).
import type { Agent, AgentCreateRequest, InstanceStatus } from './generated/schemas.js';

/** Prefixo das rotas de agentes do painel. */
export const DASHBOARD_AGENTS_PATH = '/dashboard/agents';

/** O número do agente como a tela mostra: nome, telefone, conexão e se guarda conversas. */
export interface DashboardAgentInstance {
  readonly id: string;
  readonly name: string;
  /** Telefone conectado (E.164), ou `null` sem número. No sandbox, o simulado. */
  readonly phone: string | null;
  readonly status: InstanceStatus;
  /** `false` é "só relay" (F3-08): o agente vê só a última mensagem de cada pessoa. */
  readonly store_conversations: boolean;
}

/** Agente como o painel recebe: o público mais o número e o uso no mês. */
export type DashboardAgent = Agent & {
  /** `null` se a instância foi excluída. */
  readonly instance: DashboardAgentInstance | null;
  /** Contatos que este agente atendeu no mês (São Paulo). Na franquia, o contato conta 1 só. */
  readonly clients_served: number;
  /** Conversas pausadas agora porque o agente passou para uma pessoa. */
  readonly paused_handoff: number;
  /** Conversas pausadas agora porque o dono respondeu pelo celular (D-138). */
  readonly paused_phone: number;
};

export interface DashboardAgentList {
  readonly data: readonly DashboardAgent[];
  readonly has_more: boolean;
}

export type DashboardAgentCreateRequest = AgentCreateRequest & {
  /** Id público do projeto dono, `proj_...`. */
  readonly project_id: string;
  readonly mode: 'test' | 'live';
};

/** Situação da franquia: as mesmas de `aiUsage` em `@zapet/pricing`. */
export type DashboardAgentsUsageState = 'ok' | 'warning' | 'tolerance' | 'stopped';

export interface DashboardAgentsUsageBody {
  /** Clientes atendidos no mês, somando todos os números da conta. */
  readonly served: number;
  /** Franquia do mês. */
  readonly included: number;
  /** Franquia com a folga de 20%: a partir dela, os agentes param. */
  readonly hard_limit: number;
  readonly state: DashboardAgentsUsageState;
  /** Uso sobre a franquia, em porcentagem inteira. */
  readonly percent: number;
  /** Início do mês contado (ISO 8601). */
  readonly period_start: string;
  /** Quando a franquia volta (início do mês seguinte, ISO 8601). */
  readonly resets_at: string;
}

export interface DashboardAgentsSummaryBody {
  /** Plano da conta; `null` sem assinatura. */
  readonly plan: { readonly id: string; readonly name: string } | null;
  /** `null` sem franquia: plano API, sem assinatura, ou Agência (por contrato). */
  readonly usage: DashboardAgentsUsageBody | null;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

export function isDashboardAgent(value: unknown): value is DashboardAgent {
  return (
    isObject(value) &&
    typeof value.id === 'string' &&
    typeof value.project_id === 'string' &&
    typeof value.name === 'string' &&
    typeof value.instructions === 'string' &&
    typeof value.status === 'string' &&
    Array.isArray(value.tools) &&
    typeof value.clients_served === 'number' &&
    (value.instance === null || (isObject(value.instance) && typeof value.instance.id === 'string'))
  );
}

export function isDashboardAgentsSummaryBody(value: unknown): value is DashboardAgentsSummaryBody {
  if (!isObject(value)) return false;
  const { plan, usage } = value;
  const planOk =
    plan === null ||
    (isObject(plan) && typeof plan.id === 'string' && typeof plan.name === 'string');
  const usageOk =
    usage === null ||
    (isObject(usage) &&
      typeof usage.served === 'number' &&
      typeof usage.included === 'number' &&
      typeof usage.hard_limit === 'number' &&
      typeof usage.state === 'string' &&
      typeof usage.resets_at === 'string');
  return planOk && usageOk;
}
