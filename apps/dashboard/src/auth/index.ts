// Entrada do painel (F2-21). Entra nas rotas por `shellRoutes({ entrada: <Entrada /> })`.
// O Início (F2-22) lê as respostas do 1º acesso com `getAnswers()`.
export {
  type AuthApi,
  type AuthApiOptions,
  AuthRequestError,
  type CallbackUrls,
  createAuthApi,
  type GoogleResult,
  type MagicLinkResult,
} from './api';
export type { Invite } from './cards';
export { Entrada, type EntradaServices, safeNext } from './Entrada';
export {
  ANSWERS_STORAGE_KEY,
  BUILDING_OPTIONS,
  type BuildingId,
  getAnswers,
  getLastLogin,
  LAST_LOGIN_STORAGE_KEY,
  type LastLogin,
  type LoginMethod,
  type OnboardingAnswers,
  saveAnswers,
  TOOL_OPTIONS,
  type ToolId,
} from './onboarding';
export { createTurnstile, TURNSTILE_TEST_SITE_KEY, type Turnstile } from './turnstile';
export type { ConfirmCodeResult, SendCodeResult, WhatsappVerifier } from './WhatsappStep';
