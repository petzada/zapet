// Agentes do painel (F8-08): lista, novo, página do agente e franquia de clientes atendidos.
// Entra nas rotas por `shellRoutes({ pages: { agentes: <Agentes /> } })`, com sub-rotas
// (`/agentes/novo`, `/agentes/:id`). O CSS da tela é `./agentes/agentes.css`, importado no
// `main.tsx` depois do kit e do CSS de Instâncias (moldura dos modais).

export { Agentes, type AgentesProps, TOAST_MS } from './Agentes';
export type {
  AgentCreate,
  AgentesApi,
  AgentMode,
  AgentNumber,
  AgentPatch,
  AgentsSummary,
  AgentsUsage,
  PanelAgent,
} from './api';
export {
  type AgentesApiOptions,
  AgentesRequestError,
  createAgentesApi,
  DASHBOARD_AGENTS_PATH,
  toAgent,
  toSummary,
} from './http';
