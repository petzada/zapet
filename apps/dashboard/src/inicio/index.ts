// Início do painel (F2-22). Entra nas rotas por `shellRoutes({ pages: { inicio: <Inicio /> } })`.
// O CSS da tela é `./inicio/inicio.css`, importado no `main.tsx` depois do kit.
export {
  doneCount,
  type InicioApi,
  type InicioSnapshot,
  type ProductionSetup,
  STEP_IDS,
  type StepDone,
  type StepId,
  type StepVia,
  type TestInstance,
} from './api';
export { CodeBlock, type CodeBlockProps } from './CodeBlock';
export {
  DEFAULT_TOOL,
  type Snippet,
  type ToolContent,
  toolContent,
} from './content';
export {
  createInicioApi,
  formatPhone,
  INICIO_POLL_MS,
  type InicioApiOptions,
  InicioRequestError,
  type LiveSocket,
  toSnapshot,
} from './http';
export {
  CELEBRATION_MS,
  Inicio,
  type InicioProps,
  SKIPPED_STORAGE_KEY,
  TOAST_MS,
} from './Inicio';
