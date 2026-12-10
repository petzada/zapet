import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LiveEvent } from './api';
import {
  createWebhooksApi,
  LIVE_PING_MS,
  LIVE_RETRY_MS,
  type LiveSocket,
  toDelivery,
  toEndpoint,
  WebhooksRequestError,
} from './http';

const API = 'https://api.exemplo.test';
const SECRET = 'whsec_teste0123456789abcdefghij';

const endpointBody = {
  id: 'wh_abc',
  project_id: 'proj_abc',
  mode: 'test',
  url: 'https://app.exemplo.com/webhook',
  status: 'active',
  pause_reason: null,
  secret_prefix: 'whsec_test',
  paused_at: null,
  last_success_at: '2026-12-10T14:00:00.000Z',
  last_failure_at: null,
  created_at: '2026-12-01T10:00:00.000Z',
  updated_at: '2026-12-01T10:00:00.000Z',
};

const deliveryBody = {
  id: 'dlv_abc',
  webhook_id: 'wh_abc',
  event_id: 'evt_abc',
  event_type: 'message.received',
  event_created_at: '2026-12-10T14:31:40.000Z',
  kind: 'event',
  redelivery_of: null,
  redelivered: false,
  status: 'pending',
  attempts: 3,
  max_attempts: 8,
  next_attempt_at: '2026-12-10T14:42:10.000Z',
  last_attempt_at: '2026-12-10T14:34:10.000Z',
  last_status_code: 500,
  last_latency_ms: 2100,
  last_error: 'http_status',
  created_at: '2026-12-10T14:31:40.000Z',
};

const detailBody = {
  ...deliveryBody,
  payload: { id: 'evt_abc', type: 'message.received' },
  response_body: 'boom',
  attempt_log: [
    {
      attempt: 1,
      at: '2026-12-10T14:31:40.000Z',
      status_code: 500,
      latency_ms: 2100,
      error: 'http_status',
    },
  ],
};

interface Call {
  readonly method: string;
  readonly url: string;
  readonly body: unknown;
  readonly credentials: RequestCredentials | undefined;
}

function server(respond: (call: Call) => { status?: number; body?: unknown }) {
  const calls: Call[] = [];
  const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const call: Call = {
      method: init?.method ?? 'GET',
      url: String(input),
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
      credentials: init?.credentials,
    };
    calls.push(call);
    const { status = 200, body } = respond(call);
    return new Response(body === undefined ? null : JSON.stringify(body), {
      status,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as typeof globalThis.fetch;
  return { calls, api: createWebhooksApi({ baseUrl: `${API}/`, fetch, webSocket: null }) };
}

describe('rotas do painel (/dashboard/webhooks)', () => {
  it('busca o endpoint do projeto no modo, com o cookie de sessão', async () => {
    const { api, calls } = server(() => ({ body: { data: [endpointBody], has_more: false } }));

    const found = await api.find('proj_abc', 'test');
    expect(calls[0]).toMatchObject({
      method: 'GET',
      url: `${API}/dashboard/webhooks?project_id=proj_abc&mode=test`,
      credentials: 'include',
    });
    expect(found).toEqual({
      id: 'wh_abc',
      projectId: 'proj_abc',
      mode: 'test',
      url: 'https://app.exemplo.com/webhook',
      status: 'active',
      pauseReason: null,
      secretPrefix: 'whsec_test',
      pausedAt: null,
      lastSuccessAt: '2026-12-10T14:00:00.000Z',
      lastFailureAt: null,
    });
  });

  it('sem endpoint, devolve null', async () => {
    const { api } = server(() => ({ body: { data: [], has_more: false } }));
    expect(await api.find('proj_abc', 'live')).toBeNull();
  });

  it('criar e trocar o segredo devolvem o segredo à parte, fora do endpoint', async () => {
    const { api, calls } = server(() => ({
      status: 201,
      body: { ...endpointBody, secret: SECRET },
    }));

    const created = await api.create('proj_abc', 'test', 'https://app.exemplo.com/webhook');
    expect(calls[0]).toMatchObject({
      method: 'POST',
      url: `${API}/dashboard/webhooks`,
      body: { url: 'https://app.exemplo.com/webhook', mode: 'test', project_id: 'proj_abc' },
    });
    expect(created.secret).toBe(SECRET);
    expect(JSON.stringify(created.endpoint)).not.toContain(SECRET);

    const rotated = await api.rotateSecret('wh_abc');
    expect(calls[1]).toMatchObject({
      method: 'POST',
      url: `${API}/dashboard/webhooks/wh_abc/rotate-secret`,
    });
    expect(rotated.secret).toBe(SECRET);
  });

  it('editar URL, pausar, reativar e remover', async () => {
    const { api, calls } = server((call) =>
      call.method === 'DELETE'
        ? { status: 204 }
        : { body: { ...endpointBody, status: 'paused', pause_reason: 'manual' } },
    );

    await api.updateUrl('wh_abc', 'https://novo.exemplo.com/webhook');
    const paused = await api.setStatus('wh_abc', 'paused');
    await api.setStatus('wh_abc', 'active');
    await api.remove('wh_abc');

    expect(calls.map((call) => [call.method, call.url, call.body])).toEqual([
      ['PATCH', `${API}/dashboard/webhooks/wh_abc`, { url: 'https://novo.exemplo.com/webhook' }],
      ['PATCH', `${API}/dashboard/webhooks/wh_abc`, { status: 'paused' }],
      ['PATCH', `${API}/dashboard/webhooks/wh_abc`, { status: 'active' }],
      ['DELETE', `${API}/dashboard/webhooks/wh_abc`, undefined],
    ]);
    expect(paused.pauseReason).toBe('manual');
  });

  it('log de entregas: filtro de falhas e cursor', async () => {
    const { api, calls } = server(() => ({ body: { data: [deliveryBody], has_more: true } }));

    const page = await api.deliveries('wh_abc', { failuresOnly: true, startingAfter: 'dlv_zzz' });
    expect(calls[0]?.url).toBe(
      `${API}/dashboard/webhooks/wh_abc/deliveries?failures=true&starting_after=dlv_zzz`,
    );
    expect(page.hasMore).toBe(true);
    expect(page.data[0]).toMatchObject({
      id: 'dlv_abc',
      eventType: 'message.received',
      status: 'pending',
      attempts: 3,
      maxAttempts: 8,
      lastStatusCode: 500,
      lastError: 'http_status',
      nextAttemptAt: '2026-12-10T14:42:10.000Z',
    });

    await api.deliveries('wh_abc');
    expect(calls[1]?.url).toBe(`${API}/dashboard/webhooks/wh_abc/deliveries`);
  });

  it('detalhe, reenviar e evento de teste voltam como detalhe da entrega', async () => {
    const { api, calls } = server(() => ({ body: detailBody }));

    const detail = await api.delivery('wh_abc', 'dlv_abc');
    expect(detail.payload).toEqual({ id: 'evt_abc', type: 'message.received' });
    expect(detail.responseBody).toBe('boom');
    expect(detail.attemptLog).toEqual([
      {
        attempt: 1,
        at: '2026-12-10T14:31:40.000Z',
        statusCode: 500,
        latencyMs: 2100,
        error: 'http_status',
      },
    ]);

    await api.redeliver('wh_abc', 'dlv_abc');
    await api.sendTest('wh_abc', 'message.status');
    expect(calls.map((call) => [call.method, call.url, call.body])).toEqual([
      ['GET', `${API}/dashboard/webhooks/wh_abc/deliveries/dlv_abc`, undefined],
      ['POST', `${API}/dashboard/webhooks/wh_abc/deliveries/dlv_abc/redeliver`, undefined],
      ['POST', `${API}/dashboard/webhooks/wh_abc/test`, { type: 'message.status' }],
    ]);
  });

  it('backlog do endpoint pausado: contar e resolver', async () => {
    const { api, calls } = server((call) =>
      call.method === 'GET'
        ? {
            body: {
              count: 37,
              oldest_at: null,
              newest_at: null,
              expires_at: '2026-12-12T09:14:00.000Z',
            },
          }
        : { body: { redelivered: 10, discarded: 27, expired: 0 } },
    );

    expect(await api.backlog('wh_abc')).toEqual({
      count: 37,
      expiresAt: '2026-12-12T09:14:00.000Z',
    });
    expect(await api.resolveBacklog('wh_abc', 'redeliver_latest', 10)).toEqual({
      redelivered: 10,
      discarded: 27,
      expired: 0,
    });
    await api.resolveBacklog('wh_abc', 'discard');
    expect(calls[1]).toMatchObject({
      method: 'POST',
      url: `${API}/dashboard/webhooks/wh_abc/backlog`,
      body: { action: 'redeliver_latest', limit: 10 },
    });
    expect(calls[2]?.body).toEqual({ action: 'discard' });
  });

  it('simular mensagem recebida usa a rota do Início; testar URL, a rota própria', async () => {
    const { api, calls } = server((call) =>
      call.url.endsWith('/test-url')
        ? { body: { ok: false, status_code: 404, latency_ms: 300, error: 'http_status' } }
        : { body: {} },
    );

    await api.simulateInbound('proj_abc');
    expect(calls[0]).toMatchObject({
      method: 'POST',
      url: `${API}/dashboard/inicio/proj_abc/simulate-inbound`,
    });
    expect(await api.testUrl('proj_abc', 'live', 'https://app.exemplo.com/x')).toEqual({
      ok: false,
      statusCode: 404,
      latencyMs: 300,
      error: 'http_status',
    });
    expect(calls[1]).toMatchObject({
      url: `${API}/dashboard/webhooks/test-url`,
      body: { url: 'https://app.exemplo.com/x', mode: 'live', project_id: 'proj_abc' },
    });
  });

  it('erro da API vira WebhooksRequestError com o texto do problem+json', async () => {
    const { api } = server(() => ({
      status: 422,
      body: {
        code: 'validation_failed',
        detail: 'A URL do webhook precisa começar com https://.',
        hint: 'Use um endereço público com https.',
      },
    }));

    const error = await api.updateUrl('wh_abc', 'http://x').catch((problem: unknown) => problem);
    expect(error).toBeInstanceOf(WebhooksRequestError);
    expect(error).toMatchObject({
      status: 422,
      code: 'validation_failed',
      detail: 'A URL do webhook precisa começar com https://.',
      hint: 'Use um endereço público com https.',
    });
  });

  it('resposta fora do formato não vira dado pela metade', async () => {
    const { api } = server(() => ({ body: { data: [{ id: 'wh_abc' }], has_more: false } }));
    await expect(api.find('proj_abc', 'test')).rejects.toBeInstanceOf(WebhooksRequestError);
    expect(toEndpoint({ ...endpointBody, mode: 'outro' })).toBeNull();
    expect(toDelivery({ ...deliveryBody, status: 'inventado' })).toBeNull();
    expect(toEndpoint({ ...endpointBody, delivery_rate_24h: 0.986 })?.deliveryRate24h).toBe(0.986);
    expect(toDelivery({ ...deliveryBody, summary: 'Rafael: "Oi"' })?.summary).toBe('Rafael: "Oi"');
  });
});

describe('inspetor ao vivo (/dashboard/live)', () => {
  class FakeSocket implements LiveSocket {
    onmessage: ((event: { readonly data: unknown }) => void) | null = null;
    onclose: (() => void) | null = null;
    readonly sent: string[] = [];
    closed = false;
    constructor(readonly url: string) {}
    send(data: string): void {
      this.sent.push(data);
    }
    close(): void {
      this.closed = true;
    }
    receive(message: unknown): void {
      this.onmessage?.({ data: typeof message === 'string' ? message : JSON.stringify(message) });
    }
  }

  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  function listen() {
    const sockets: FakeSocket[] = [];
    const events: LiveEvent[] = [];
    const api = createWebhooksApi({
      baseUrl: API,
      fetch: (async () => new Response('{}')) as typeof fetch,
      webSocket: (url) => {
        const socket = new FakeSocket(url);
        sockets.push(socket);
        return socket;
      },
    });
    const stop = api.listen('proj_abc', (event) => events.push(event));
    return { sockets, events, stop };
  }

  it('abre o WebSocket do projeto e entrega cada evento', () => {
    const { sockets, events, stop } = listen();
    const socket = sockets[0] as FakeSocket;
    expect(socket.url).toBe('wss://api.exemplo.test/dashboard/live?project_id=proj_abc');

    socket.receive({ type: 'ready', project_id: 'proj_abc' });
    socket.receive('pong');
    socket.receive({
      type: 'event',
      event: { id: 'evt_1', type: 'message.received', created_at: '2026-12-10T14:32:08.000Z' },
    });
    socket.receive({ type: 'event', event: { sem: 'id' } });

    expect(events).toEqual([
      {
        id: 'evt_1',
        type: 'message.received',
        createdAt: '2026-12-10T14:32:08.000Z',
        payload: { id: 'evt_1', type: 'message.received', created_at: '2026-12-10T14:32:08.000Z' },
      },
    ]);

    vi.advanceTimersByTime(LIVE_PING_MS);
    expect(socket.sent).toEqual(['ping']);

    stop();
    expect(socket.closed).toBe(true);
    socket.receive({ type: 'event', event: { id: 'evt_2', type: 'message.sent' } });
    expect(events).toHaveLength(1);
  });

  it('reconecta quando a conexão cai, e para de vez no stop', () => {
    const { sockets, stop } = listen();
    sockets[0]?.onclose?.();
    expect(sockets).toHaveLength(1);
    vi.advanceTimersByTime(LIVE_RETRY_MS);
    expect(sockets).toHaveLength(2);

    stop();
    vi.advanceTimersByTime(60_000);
    expect(sockets).toHaveLength(2);
  });

  it('sem WebSocket disponível, não faz nada', () => {
    const api = createWebhooksApi({ baseUrl: API, webSocket: null });
    expect(() => api.listen('proj_abc', () => {})()).not.toThrow();
  });
});
