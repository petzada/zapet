// O que a tela Agentes (F8-08) precisa do servidor: listar, criar por modelo, ajustar, ligar,
// desligar e excluir; o plano e a franquia de clientes atendidos (D-136); e os números do projeto
// para escolher onde o agente responde. É só o contrato da tela: quem fala com a API é `http.ts`;
// o servidor em memória dos testes e do `pnpm dev` é `testing/fakes.ts`.
import type {
  AgentRouting,
  AgentSchedule,
  AgentStatus,
  AgentTemplate,
  AgentTool,
  DashboardAgentsUsageState,
  InstanceStatus,
} from '@zapet/contracts';

export type { AgentRouting, AgentSchedule, AgentStatus, AgentTemplate, AgentTool };

export type AgentMode = 'test' | 'live';

/** O número onde o agente responde. */
export interface AgentNumber {
  /** `inst_...` */
  readonly id: string;
  readonly name: string;
  /** Telefone já formatado, ou `null` sem número conectado. */
  readonly phone: string | null;
  readonly status: InstanceStatus;
  /** `false` é "só relay": o agente vê só a última mensagem de cada pessoa. */
  readonly storeConversations: boolean;
}

export interface PanelAgent {
  /** `agt_...` */
  readonly id: string;
  readonly projectId: string;
  readonly mode: AgentMode;
  readonly name: string;
  readonly template: AgentTemplate;
  readonly instructions: string;
  readonly schedule: AgentSchedule | null;
  readonly tools: readonly AgentTool[];
  readonly routing: AgentRouting | null;
  readonly status: AgentStatus;
  /** `null` se a instância foi excluída. */
  readonly number: AgentNumber | null;
  /** Contatos atendidos por este agente no mês. */
  readonly clientsServed: number;
  readonly pausedHandoff: number;
  readonly pausedPhone: number;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface AgentsUsage {
  readonly served: number;
  readonly included: number;
  /** Franquia mais a folga de 20%: daí em diante, os agentes param. */
  readonly hardLimit: number;
  readonly state: DashboardAgentsUsageState;
  readonly percent: number;
  readonly periodStart: string;
  /** Quando a franquia volta. */
  readonly resetsAt: string;
}

export interface AgentsSummary {
  /** Plano da conta (`api`, `agents_1`, ...); `null` sem assinatura. */
  readonly plan: { readonly id: string; readonly name: string } | null;
  /** `null` sem franquia (API, sem plano ou Agência). */
  readonly usage: AgentsUsage | null;
}

export interface AgentCreate {
  readonly projectId: string;
  readonly mode: AgentMode;
  readonly instanceId: string;
  readonly template: AgentTemplate;
  readonly name?: string;
}

export interface AgentPatch {
  readonly instanceId?: string;
  readonly name?: string;
  readonly instructions?: string;
  readonly schedule?: AgentSchedule | null;
  readonly tools?: readonly AgentTool[];
  readonly routing?: AgentRouting | null;
  readonly enabled?: boolean;
}

export interface AgentesApi {
  /** Agentes do projeto no modo pedido, do mais novo para o mais antigo. */
  list(projectId: string, mode: AgentMode): Promise<readonly PanelAgent[]>;
  summary(): Promise<AgentsSummary>;
  get(agentId: string): Promise<PanelAgent>;
  /** Nasce desligado (`draft`), com as instruções e ferramentas do modelo. */
  create(input: AgentCreate): Promise<PanelAgent>;
  update(agentId: string, patch: AgentPatch): Promise<PanelAgent>;
  remove(agentId: string): Promise<void>;
  /** Números do projeto no modo, para escolher onde o agente responde. */
  numbers(projectId: string, mode: AgentMode): Promise<readonly AgentNumber[]>;
}
