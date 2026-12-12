// Inbox do painel (F3-21). Entra nas rotas por `shellRoutes({ pages: { inbox: <Inbox /> } })`.
// O CSS da tela é `./inbox/inbox.css`, importado no `main.tsx` depois do kit.
export {
  type ChatDetail,
  type ChatPage,
  type InboxApi,
  type InboxInstance,
  type MessagePage,
  type PanelChat,
  type PanelMessage,
  SEARCH_MAX,
  SEARCH_MIN,
} from './api';
export {
  createInboxApi,
  DASHBOARD_INBOX_PATH,
  type InboxApiOptions,
  InboxRequestError,
} from './http';
export { Inbox, type InboxProps } from './Inbox';
