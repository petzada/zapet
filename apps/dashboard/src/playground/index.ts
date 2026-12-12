// Playground do painel (F2-23). Entra nas rotas por `shellRoutes({ pages: { playground: <Playground /> } })`.
// O CSS da tela é `./playground/playground.css`, importado no `main.tsx` depois do kit.
export type {
  ApiExchange,
  ChatContact,
  ChatMessage,
  Conversation,
  PlaygroundApi,
  PlaygroundInstance,
  PlaygroundMode,
  PlaygroundSetup,
  SendBody,
  SimulatedInbound,
} from './api';
export {
  type CodeSnippet,
  type ComposerType,
  codeSnippets,
  compose,
  type Draft,
  emptyDraft,
  LOCKED_TYPES,
  MAIN_TYPES,
  MAX_TEXT_LENGTH,
  MORE_TYPES,
} from './compose';
export {
  createPlaygroundApi,
  DASHBOARD_PLAYGROUND_PATH,
  type PlaygroundApiOptions,
  PlaygroundRequestError,
} from './http';
export {
  PLAYGROUND_CELEBRATION_MS,
  PLAYGROUND_POLL_MS,
  Playground,
  type PlaygroundProps,
  SLOW_SEND_MS,
} from './Playground';
