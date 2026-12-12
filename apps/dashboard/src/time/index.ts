// Time e marca (F7-02). Entra nas rotas por `shellRoutes({ pages: { time: <Time /> } })`.
// O CSS da tela é `./time/time.css`, importado no `main.tsx` depois do kit.
export type { BrandUpdate, TeamInviteLinkApi, TimeApi } from './api';
export {
  createTeamInviteLinkApi,
  createTimeApi,
  type TimeApiOptions,
  TimeRequestError,
} from './http';
export { inviteFromPreview } from './invite';
export { Time, type TimeProps } from './Time';
