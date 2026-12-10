// Erros e casos de borda do painel (F2-27, design/telas/erros.html).
// - As rotas já ligam o 404, o 500 e a camada de conexão e sessão (`shellRoutes`).
// - As páginas usam `DeletedInstancePage`, `OtherOrgPage` e `ServerErrorPage` nos casos delas,
//   `useOnline()` para travar o que depende da rede e `reportSessionEnded()` ao receber 401.
import './erros.css';

export {
  BACK_ONLINE_TOAST_MS,
  ErrosLayer,
  type ErrosLayerProps,
  SESSION_RECHECK_MS,
} from './ErrosLayer';
export { formatDayMonth, formatHour, requestIdOf } from './format';
export {
  NotFoundOutsidePage,
  PANEL_DOWN_RETRY_MS,
  PanelDownPage,
  type PanelDownPageProps,
} from './outside';
export {
  DeletedInstancePage,
  type DeletedInstancePageProps,
  NotFoundPage,
  OtherOrgPage,
  type OtherOrgPageProps,
  ServerErrorPage,
  type ServerErrorPageProps,
} from './pages';
export { PanelDownRoute, RouteErrorPage } from './route-errors';
export {
  type ReauthActions,
  SessionEndedModal,
  type SessionEndedModalProps,
} from './SessionEndedModal';
export {
  clearSessionEnded,
  getSessionEnded,
  reportSessionEnded,
  type SessionEnded,
  type SessionEndReason,
  useSessionEnded,
} from './session-ended';
export { useOnline } from './useOnline';
