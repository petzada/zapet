// `WebhooksApi` de verdade: as rotas `/dashboard/webhooks/*` da API (F2-10 e F2-11), com o
// cookie de sessão do painel. As respostas vêm em snake_case e viram os tipos da tela aqui.
//
// - `listen` ouve o inspetor ao vivo do projeto (F2-12, WebSocket em `/dashboard/live`).
// - `simulateInbound` usa a rota do Início (F2-15): `/dashboard/inicio/:project/simulate-inbound`.
// - `testUrl` chama `POST /dashboard/webhooks/test-url`, que a API ainda não tem: enquanto ela
//   não chega, a chamada falha e a tela oferece "Salvar mesmo assim".
//
// O segredo (`whsec_...`) passa por aqui só na resposta de criar e de trocar: nunca é guardado
// nem escrito em log.
import {
  DASHBOARD_INICIO_PATH,
  DASHBOARD_LIVE_PATH,
  DASHBOARD_LIVE_PING,
  DASHBOARD_WEBHOOKS_PATH,
  type WebhookBacklogRequest,
  type WebhookEndpointCreateRequest,
  type WebhookEndpointUpdateRequest,
  type WebhookEventType,
  type WebhookUrlTestRequest,
} from '@zapet/contracts';
import type {
  Attempt,
  Backlog,
  BacklogResult,
  Delivery,
  DeliveryDetail,
  DeliveryError,
  DeliveryKind,
  DeliveryStatus,
  Endpoint,
  EndpointWithSecret,
  LiveEvent,
  UrlTest,
  WebhooksApi,
} from './api';

// Rotas e protocolo do inspetor no contrato (`@zapet/contracts`, `dashboard-webhooks.ts`): `ping`
// em texto e mensagens JSON `{ type: 'ready' }` e `{ type: 'event', event }` (`DashboardLiveMessage`).
const WEBHOOKS_PATH = DASHBOARD_WEBHOOKS_PATH;
const LIVE_PATH = DASHBOARD_LIVE_PATH;
const LIVE_PING = DASHBOARD_LIVE_PING;

/** De quanto em quanto tempo o `ping` mantém a conexão ao vivo aberta. */
export const LIVE_PING_MS = 30_000;
/** Espera para reconectar: dobra a cada queda, até o teto. */
export const LIVE_RETRY_MS = 1000;
export const LIVE_RETRY_MAX_MS = 60_000;

/** O que o `listen` usa de um WebSocket (e o que o fake dos testes implementa). */
export interface LiveSocket {
  onmessage: ((event: { readonly data: unknown }) => void) | null;
  onclose: (() => void) | null;
  send(data: string): void;
  close(): void;
}

export interface WebhooksApiOptions {
  /** Origem da API, sem barra no fim. */
  readonly baseUrl: string;
  readonly fetch?: typeof fetch;
  /** Abre a conexão ao vivo. Padrão: o `WebSocket` do navegador. `null` desliga. */
  readonly webSocket?: ((url: string) => LiveSocket) | null;
}

/** Resposta de erro da API (problem+json): `status`, `code` e o texto pronto para a tela. */
export class WebhooksRequestError extends Error {
  readonly status: number;
  readonly code: string | null;
  readonly detail: string | null;
  readonly hint: string | null;

  constructor(status: number, problem: Record<string, unknown> | null) {
    super(`A API de webhooks respondeu ${status}.`);
    this.name = 'WebhooksRequestError';
    this.status = status;
    this.code = typeof problem?.code === 'string' ? problem.code : null;
    this.detail = typeof problem?.detail === 'string' ? problem.detail : null;
    this.hint = typeof problem?.hint === 'string' ? problem.hint : null;
  }
}

type Json = Record<string, unknown>;
type Method = 'GET' | 'POST' | 'PATCH' | 'DELETE';

const isObject = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const text = (value: unknown): string | null => (typeof value === 'string' ? value : null);
const number = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) ? value : null;

const DELIVERY_STATUSES: readonly DeliveryStatus[] = [
  'pending',
  'sending',
  'succeeded',
  'failed',
  'paused',
  'discarded',
  'expired',
];
const DELIVERY_ERRORS: readonly DeliveryError[] = [
  'timeout',
  'network',
  'http_status',
  'redirect',
  'blocked_url',
];
const DELIVERY_KINDS: readonly DeliveryKind[] = ['event', 'test', 'redelivery'];

const oneOf = <T extends string>(values: readonly T[], value: unknown): T | null =>
  values.includes(value as T) ? (value as T) : null;

export function createWebhooksApi(options: WebhooksApiOptions): WebhooksApi {
  const baseUrl = options.baseUrl.replace(/\/+$/, '');
  const doFetch = options.fetch ?? ((input, init) => globalThis.fetch(input, init));

  async function call(method: Method, path: string, body?: unknown): Promise<unknown> {
    const response = await doFetch(`${baseUrl}${path}`, {
      method,
      credentials: 'include',
      headers: {
        Accept: 'application/json',
        ...(body !== undefined && { 'Content-Type': 'application/json' }),
      },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });
    const parsed: unknown =
      response.status === 204 ? null : await response.json().catch(() => null);
    if (!response.ok) {
      throw new WebhooksRequestError(response.status, isObject(parsed) ? parsed : null);
    }
    return parsed;
  }

  /** A resposta não tem o formato esperado: erro sem texto da API. */
  const malformed = (): WebhooksRequestError => new WebhooksRequestError(502, null);

  const endpointOf = (body: unknown): Endpoint => {
    const endpoint = toEndpoint(body);
    if (!endpoint) throw malformed();
    return endpoint;
  };
  const withSecret = (body: unknown): EndpointWithSecret => {
    const secret = isObject(body) ? text(body.secret) : null;
    if (!secret) throw malformed();
    return { endpoint: endpointOf(body), secret };
  };
  const detailOf = (body: unknown): DeliveryDetail => {
    const detail = toDeliveryDetail(body);
    if (!detail) throw malformed();
    return detail;
  };

  const one = (endpointId: string, rest = ''): string =>
    `${WEBHOOKS_PATH}/${encodeURIComponent(endpointId)}${rest}`;

  return {
    async find(projectId, mode) {
      const query = new URLSearchParams({ project_id: projectId, mode });
      const body = await call('GET', `${WEBHOOKS_PATH}?${query}`);
      if (!isObject(body) || !Array.isArray(body.data)) throw malformed();
      const first = body.data[0];
      return first === undefined ? null : endpointOf(first);
    },
    async create(projectId, mode, url) {
      return withSecret(
        await call('POST', WEBHOOKS_PATH, {
          url,
          mode,
          project_id: projectId,
        } satisfies WebhookEndpointCreateRequest),
      );
    },
    async updateUrl(endpointId, url) {
      return endpointOf(
        await call('PATCH', one(endpointId), { url } satisfies WebhookEndpointUpdateRequest),
      );
    },
    async setStatus(endpointId, status) {
      return endpointOf(
        await call('PATCH', one(endpointId), { status } satisfies WebhookEndpointUpdateRequest),
      );
    },
    async rotateSecret(endpointId) {
      return withSecret(await call('POST', one(endpointId, '/rotate-secret')));
    },
    async remove(endpointId) {
      await call('DELETE', one(endpointId));
    },
    async deliveries(endpointId, query = {}) {
      const params = new URLSearchParams();
      if (query.failuresOnly) params.set('failures', 'true');
      if (query.startingAfter) params.set('starting_after', query.startingAfter);
      const search = params.toString() ? `?${params.toString()}` : '';
      const body = await call('GET', one(endpointId, `/deliveries${search}`));
      if (!isObject(body) || !Array.isArray(body.data)) throw malformed();
      const data = body.data.map((item) => {
        const delivery = toDelivery(item);
        if (!delivery) throw malformed();
        return delivery;
      });
      return { data, hasMore: body.has_more === true };
    },
    async delivery(endpointId, deliveryId) {
      return detailOf(
        await call('GET', one(endpointId, `/deliveries/${encodeURIComponent(deliveryId)}`)),
      );
    },
    async redeliver(endpointId, deliveryId) {
      return detailOf(
        await call(
          'POST',
          one(endpointId, `/deliveries/${encodeURIComponent(deliveryId)}/redeliver`),
        ),
      );
    },
    async sendTest(endpointId, type: WebhookEventType) {
      return detailOf(await call('POST', one(endpointId, '/test'), { type }));
    },
    async testUrl(projectId, mode, url): Promise<UrlTest> {
      const body = await call('POST', `${WEBHOOKS_PATH}/test-url`, {
        url,
        mode,
        project_id: projectId,
      } satisfies WebhookUrlTestRequest);
      if (!isObject(body) || typeof body.ok !== 'boolean') throw malformed();
      return {
        ok: body.ok,
        statusCode: number(body.status_code),
        latencyMs: number(body.latency_ms),
        error: oneOf(DELIVERY_ERRORS, body.error),
      };
    },
    async backlog(endpointId): Promise<Backlog> {
      const body = await call('GET', one(endpointId, '/backlog'));
      if (!isObject(body)) throw malformed();
      return { count: number(body.count) ?? 0, expiresAt: text(body.expires_at) };
    },
    async resolveBacklog(endpointId, action, limit): Promise<BacklogResult> {
      const body = await call('POST', one(endpointId, '/backlog'), {
        action,
        ...(limit !== undefined && { limit }),
      } satisfies WebhookBacklogRequest);
      if (!isObject(body)) throw malformed();
      return {
        redelivered: number(body.redelivered) ?? 0,
        discarded: number(body.discarded) ?? 0,
        expired: number(body.expired) ?? 0,
      };
    },
    async simulateInbound(projectId) {
      await call(
        'POST',
        `${DASHBOARD_INICIO_PATH}/${encodeURIComponent(projectId)}/simulate-inbound`,
      );
    },
    listen(projectId, onEvent) {
      const openSocket =
        options.webSocket !== undefined
          ? options.webSocket
          : typeof WebSocket === 'undefined'
            ? null
            : browserSocket;
      if (!openSocket) return () => {};
      const url = `${baseUrl.replace(/^http/, 'ws')}${LIVE_PATH}?project_id=${encodeURIComponent(projectId)}`;
      let stopped = false;
      let socket: LiveSocket | undefined;
      let retries = 0;
      let retryTimer: ReturnType<typeof setTimeout> | undefined;
      let pingTimer: ReturnType<typeof setInterval> | undefined;

      const reconnect = (): void => {
        if (stopped) return;
        const wait = Math.min(LIVE_RETRY_MAX_MS, LIVE_RETRY_MS * 2 ** retries);
        retries += 1;
        retryTimer = setTimeout(connect, wait);
      };

      function connect(): void {
        if (stopped || !openSocket) return;
        let ws: LiveSocket;
        try {
          ws = openSocket(url);
        } catch {
          reconnect();
          return;
        }
        socket = ws;
        ws.onmessage = ({ data }) => {
          if (stopped || socket !== ws || typeof data !== 'string') return;
          let message: unknown;
          try {
            message = JSON.parse(data);
          } catch {
            return; // `pong` e qualquer texto que não seja JSON.
          }
          if (!isObject(message)) return;
          if (message.type === 'ready') {
            retries = 0;
            clearInterval(pingTimer);
            pingTimer = setInterval(() => {
              try {
                ws.send(LIVE_PING);
              } catch {
                // A conexão caiu: o `onclose` cuida de reconectar.
              }
            }, LIVE_PING_MS);
          } else if (message.type === 'event') {
            const event = toLiveEvent(message.event);
            if (event) onEvent(event);
          }
        };
        ws.onclose = () => {
          if (socket !== ws) return;
          socket = undefined;
          clearInterval(pingTimer);
          reconnect();
        };
      }

      connect();
      return () => {
        stopped = true;
        clearTimeout(retryTimer);
        clearInterval(pingTimer);
        if (socket) {
          socket.onmessage = null;
          socket.onclose = null;
          try {
            socket.close();
          } catch {
            // Já fechada.
          }
          socket = undefined;
        }
      };
    },
  };
}

/** O `WebSocket` do navegador, no formato que o `listen` usa. */
function browserSocket(url: string): LiveSocket {
  const ws = new WebSocket(url);
  const socket: LiveSocket = {
    onmessage: null,
    onclose: null,
    send: (data) => ws.send(data),
    close: () => ws.close(),
  };
  ws.onmessage = (event) => socket.onmessage?.(event);
  ws.onclose = () => socket.onclose?.();
  return socket;
}

/** Endpoint da API → endpoint da tela. O campo `secret`, se vier junto, fica de fora. */
export function toEndpoint(body: unknown): Endpoint | null {
  if (!isObject(body)) return null;
  const id = text(body.id);
  const projectId = text(body.project_id);
  const url = text(body.url);
  const mode = oneOf(['test', 'live'] as const, body.mode);
  const status = oneOf(['active', 'paused'] as const, body.status);
  if (!id || !projectId || !url || !mode || !status) return null;
  const rate = number(body.delivery_rate_24h);
  return {
    id,
    projectId,
    mode,
    url,
    status,
    pauseReason: oneOf(['failing', 'manual'] as const, body.pause_reason),
    secretPrefix: text(body.secret_prefix) ?? '',
    pausedAt: text(body.paused_at),
    lastSuccessAt: text(body.last_success_at),
    lastFailureAt: text(body.last_failure_at),
    ...(rate !== null && { deliveryRate24h: rate }),
  };
}

export function toDelivery(body: unknown): Delivery | null {
  if (!isObject(body)) return null;
  const id = text(body.id);
  const eventId = text(body.event_id);
  const eventType = text(body.event_type);
  const status = oneOf(DELIVERY_STATUSES, body.status);
  const createdAt = text(body.created_at);
  if (!id || !eventId || !eventType || !status || !createdAt) return null;
  const summary = text(body.summary);
  return {
    id,
    eventId,
    eventType,
    kind: oneOf(DELIVERY_KINDS, body.kind) ?? 'event',
    redeliveryOf: text(body.redelivery_of),
    status,
    attempts: number(body.attempts) ?? 0,
    maxAttempts: number(body.max_attempts) ?? 1,
    nextAttemptAt: text(body.next_attempt_at),
    lastAttemptAt: text(body.last_attempt_at),
    lastStatusCode: number(body.last_status_code),
    lastLatencyMs: number(body.last_latency_ms),
    lastError: oneOf(DELIVERY_ERRORS, body.last_error),
    createdAt,
    ...(summary && { summary }),
  };
}

export function toDeliveryDetail(body: unknown): DeliveryDetail | null {
  const delivery = toDelivery(body);
  if (!delivery || !isObject(body)) return null;
  const log = Array.isArray(body.attempt_log) ? body.attempt_log : [];
  const attemptLog: Attempt[] = [];
  for (const item of log) {
    if (!isObject(item)) continue;
    const at = text(item.at);
    if (!at) continue;
    attemptLog.push({
      attempt: number(item.attempt) ?? attemptLog.length + 1,
      at,
      statusCode: number(item.status_code),
      latencyMs: number(item.latency_ms),
      error: oneOf(DELIVERY_ERRORS, item.error),
    });
  }
  return {
    ...delivery,
    payload: body.payload ?? null,
    responseBody: text(body.response_body),
    attemptLog,
  };
}

/** Envelope do evento (D-93.6) → evento do inspetor. Sem `id` ou `type`, fica de fora. */
export function toLiveEvent(event: unknown): LiveEvent | null {
  if (!isObject(event)) return null;
  const id = text(event.id);
  const type = text(event.type);
  if (!id || !type) return null;
  return {
    id,
    type,
    createdAt: text(event.created_at) ?? new Date().toISOString(),
    payload: event,
  };
}
