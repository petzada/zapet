// Ferramentas de IA (F5-08): a aba em API keys (`FerramentasPanel`, ligada pelo `Keys`) e a página
// `/autorizar` do OAuth do MCP (`shellRoutes({ autorizar: <Autorizar /> })`). O CSS das duas é
// `./ferramentas/ferramentas.css`, importado no `main.tsx` depois do kit.

export {
  Autorizar,
  type AutorizarProps,
  returnTarget,
  safeRedirect,
  TOOLS_TAB_PATH,
} from './Autorizar';
export type {
  AuthorizeChoice,
  AuthorizeInfo,
  AuthorizeProject,
  AuthorizeResult,
  ConnectedTool,
  FerramentasApi,
  ToolMode,
} from './api';
export {
  type CliLoginApi,
  type CliLoginStatus,
  type CliLoginView,
  createCliLoginApi,
  normalizeCliCode,
  toCliLoginView,
} from './cli';
export {
  CAN,
  CANNOT,
  cursorInstallLink,
  type InstallToolId,
  installSteps,
  mcpUrl,
  preferredTool,
  TOOL_IDS,
  TOOL_NAMES,
  toolInitials,
} from './content';
export {
  type ConnectedTools,
  FerramentasPanel,
  type FerramentasPanelProps,
  TOOLS_POLL_MS,
  TOOLS_TOAST_MS,
  type ToolsLoad,
  useConnectedTools,
} from './Ferramentas';
export {
  createFerramentasApi,
  type FerramentasApiOptions,
  FerramentasRequestError,
  toConnectedTool,
} from './http';
export { countryName, placeText, Terminal, type TerminalProps } from './Terminal';
