// Rotas do painel para a tela Webhooks (F2-10, F2-11, F2-12 e F2-26): contrato interno entre a
// API (`apps/api/src/webhooks` e `apps/api/src/live`) e o painel (`apps/dashboard/src/webhooks`).
// Como as outras rotas `/dashboard/*`, não é API pública e não está na OpenAPI: quem chama é o
// painel, com o cookie de sessão. Mora aqui pela regra 1 do PLANO §1.2.
//
// - `GET    /dashboard/webhooks?project_id=&mode=`               → `{ data: WebhookEndpointBody[] }`
// - `POST   /dashboard/webhooks`                                 → `WebhookEndpointCreateRequest`
//                                                                  → `WebhookEndpointWithSecretBody`
// - `PATCH  /dashboard/webhooks/{id}`                            → `WebhookEndpointUpdateRequest`
//                                                                  → `WebhookEndpointBody`
// - `POST   /dashboard/webhooks/{id}/rotate-secret`              → `WebhookEndpointWithSecretBody`
// - `DELETE /dashboard/webhooks/{id}`                            → `204`
// - `GET    /dashboard/webhooks/{id}/deliveries`                 → `{ data: WebhookDeliveryBody[] }`
// - `GET    /dashboard/webhooks/{id}/deliveries/{dlv}`           → `WebhookDeliveryDetailBody`
// - `POST   /dashboard/webhooks/{id}/deliveries/{dlv}/redeliver` → `WebhookDeliveryDetailBody`
// - `POST   /dashboard/webhooks/{id}/test`                       → `{ type? }` → detalhe
// - `GET    /dashboard/webhooks/{id}/backlog`                    → `WebhookBacklogBody`
// - `POST   /dashboard/webhooks/{id}/backlog`                    → `WebhookBacklogRequest`
//                                                                  → `WebhookBacklogResultBody`
//
// Inspetor ao vivo (D-27): `GET /dashboard/live?project_id=proj_...` com `Upgrade: websocket`,
// a partir da origem do painel. O servidor manda `DashboardLiveMessage` (JSON em texto); o
// painel manda `DASHBOARD_LIVE_PING` e recebe `DASHBOARD_LIVE_PONG`.
//
// Ainda não existe na API (o painel já chama e trata a falha): `POST /dashboard/webhooks/test-url`
// (`WebhookUrlTestRequest` → `WebhookUrlTestBody`). Campos em inglês e snake_case (D-17), datas em
// ISO 8601 UTC. Erros em problem+json (D-21).
import type { WebhookEvent } from './generated/schemas.js';

/** Prefixo das rotas de webhooks do painel. */
export const DASHBOARD_WEBHOOKS_PATH = '/dashboard/webhooks';
/** Rota do WebSocket do inspetor ao vivo. */
export const DASHBOARD_LIVE_PATH = '/dashboard/live';
/** Texto que o painel manda para manter a conexão ao vivo; a resposta é `DASHBOARD_LIVE_PONG`. */
export const DASHBOARD_LIVE_PING = 'ping';
export const DASHBOARD_LIVE_PONG = 'pong';

export type WebhookEndpointMode = 'test' | 'live';
export type WebhookEndpointStatus = 'active' | 'paused';
/** `failing`: pausado pelo Zapet depois de 24 h só de falhas. `manual`: a pessoa pausou. */
export type WebhookPauseReason = 'failing' | 'manual';
export type WebhookDeliveryStatus =
  | 'pending'
  | 'sending'
  | 'succeeded'
  | 'failed'
  | 'paused'
  | 'discarded'
  | 'expired';
export type WebhookDeliveryKind = 'event' | 'test' | 'redelivery';
export type WebhookDeliveryError =
  | 'timeout'
  | 'network'
  | 'http_status'
  | 'redirect'
  | 'blocked_url';
export type WebhookBacklogAction = 'redeliver_all' | 'redeliver_latest' | 'discard';

/** Um endpoint: o segredo nunca, só o começo dele. */
export interface WebhookEndpointBody {
  readonly id: string;
  readonly project_id: string;
  readonly mode: WebhookEndpointMode;
  readonly url: string;
  readonly status: WebhookEndpointStatus;
  readonly pause_reason: WebhookPauseReason | null;
  readonly secret_prefix: string;
  readonly paused_at: string | null;
  readonly last_success_at: string | null;
  readonly last_failure_at: string | null;
  readonly created_at: string;
  readonly updated_at: string;
}

/** Só na resposta que cria o endpoint e na que troca o segredo: a única vez que ele sai. */
export interface WebhookEndpointWithSecretBody extends WebhookEndpointBody {
  readonly secret: string;
}

export interface WebhookEndpointCreateRequest {
  readonly url: string;
  readonly mode: WebhookEndpointMode;
  readonly project_id?: string;
}

export interface WebhookEndpointUpdateRequest {
  readonly url?: string;
  /** `active` reativa um endpoint pausado. */
  readonly status?: WebhookEndpointStatus;
}

/** Uma entrega no log: sem o envelope nem a resposta (só no detalhe). */
export interface WebhookDeliveryBody {
  readonly id: string;
  readonly webhook_id: string;
  readonly event_id: string;
  readonly event_type: string;
  readonly event_created_at: string;
  readonly kind: WebhookDeliveryKind;
  readonly redelivery_of: string | null;
  readonly redelivered: boolean;
  readonly status: WebhookDeliveryStatus;
  readonly attempts: number;
  readonly max_attempts: number;
  readonly next_attempt_at: string | null;
  readonly last_attempt_at: string | null;
  readonly last_status_code: number | null;
  readonly last_latency_ms: number | null;
  readonly last_error: WebhookDeliveryError | null;
  readonly created_at: string;
}

export interface WebhookAttemptBody {
  readonly attempt: number;
  readonly at: string;
  readonly status_code: number | null;
  readonly latency_ms: number | null;
  readonly error: WebhookDeliveryError | null;
}

export interface WebhookDeliveryDetailBody extends WebhookDeliveryBody {
  readonly payload: unknown;
  readonly response_body: string | null;
  readonly attempt_log: readonly WebhookAttemptBody[];
}

export interface WebhookBacklogBody {
  readonly count: number;
  readonly oldest_at: string | null;
  readonly newest_at: string | null;
  readonly expires_at: string | null;
}

export interface WebhookBacklogRequest {
  readonly action: WebhookBacklogAction;
  /** Com `redeliver_latest`: quantas das mais recentes reenviar. */
  readonly limit?: number;
}

export interface WebhookBacklogResultBody {
  readonly redelivered: number;
  readonly discarded: number;
  readonly expired: number;
}

/** Rota que a API ainda não tem: testa uma URL antes de salvar. */
export interface WebhookUrlTestRequest {
  readonly url: string;
  readonly mode: WebhookEndpointMode;
  readonly project_id: string;
}

export interface WebhookUrlTestBody {
  readonly ok: boolean;
  readonly status_code: number | null;
  readonly latency_ms: number | null;
  readonly error: WebhookDeliveryError | null;
}

/** Mensagens do servidor no WebSocket do inspetor ao vivo. */
export type DashboardLiveMessage =
  | { readonly type: 'ready'; readonly project_id: string }
  | { readonly type: 'event'; readonly event: WebhookEvent };
