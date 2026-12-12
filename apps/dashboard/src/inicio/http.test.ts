import type { InicioSnapshotBody } from '@zapet/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createInicioApi,
  formatPhone,
  INICIO_LIVE_POLL_MS,
  INICIO_LIVE_RETRY_MS,
  InicioRequestError,
  type LiveSocket,
  toSnapshot,
} from './http';

const BASE = 'https://api.exemplo.test';
const PROJECT = 'proj_0123456789abcdefghijkl';

const body = (over: Partial<InicioSnapshotBody> = {}): InicioSnapshotBody => ({
  project_id: PROJECT,
  started_at: '2026-12-10T12:00:00.000Z',
  steps: { instance: { at: '2026-12-10T12:01:00.000Z', via: 'panel' } },
  instances: [
    { id: 'inst_0123456789abcdefghijkl', name: 'Loja', phone: '+5511900001234', connected: true },
  ],
  instance_limit: 5,
  webhook_url: null,
  first_message_delivery: null,
  production: { instance_id: null, key_prefix: null, webhook_url: null },
  ...over,
});

const json = (value: unknown, status = 200) =>
  new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } });

afterEach(() => {
  vi.useRealTimers();
});

/** WebSocket falso do inspetor ao vivo: o teste faz o papel do servidor. */
function fakeSockets() {
  const opened: (LiveSocket & { url: string; sent: string[]; closed: boolean })[] = [];
  return {
    opened,
    open(url: string): LiveSocket {
      const socket = {
        url,
        sent: [] as string[],
        closed: false,
        onmessage: null,
        onclose: null,
        send(data: string) {
          socket.sent.push(data);
        },
        close() {
          socket.closed = true;
        },
      } as (typeof opened)[number];
      opened.push(socket);
      return socket;
    },
    /** O servidor manda uma mensagem pela conexão mais nova. */
    say(message: unknown) {
      opened.at(-1)?.onmessage?.({ data: JSON.stringify(message) });
    },
    /** A conexão mais nova cai. */
    drop() {
      opened.at(-1)?.onclose?.();
    },
  };
}

describe('createInicioApi (F2-15)', () => {
  it('fala com /dashboard/inicio pela sessão e converte o retrato', async () => {
    const calls: { url: string; init: RequestInit | undefined }[] = [];
    const fetch = async (url: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ url: String(url), init });
      return json(body());
    };
    const api = createInicioApi({ baseUrl: `${BASE}/`, fetch: fetch as typeof globalThis.fetch });

    const snapshot = await api.load(PROJECT);
    expect(snapshot).toEqual({
      startedAt: '2026-12-10T12:00:00.000Z',
      steps: { instance: { at: '2026-12-10T12:01:00.000Z', via: 'panel' } },
      instances: [
        {
          id: 'inst_0123456789abcdefghijkl',
          name: 'Loja',
          phone: '+55 11 90000-1234',
          connected: true,
        },
      ],
      instanceLimit: 5,
      webhookUrl: null,
      production: { instanceId: null, keyPrefix: null, webhookUrl: null },
    });
    await api.createInstance(PROJECT, 'Loja');
    await api.saveWebhook(PROJECT, 'https://app.exemplo.com/hook');
    await api.simulateInbound(PROJECT);
    await api.createLiveKey(PROJECT);
    await api.copyWebhookToLive(PROJECT);

    expect(calls.map((c) => `${c.init?.method} ${c.url}`)).toEqual([
      `GET ${BASE}/dashboard/inicio/${PROJECT}`,
      `POST ${BASE}/dashboard/inicio/${PROJECT}/instances`,
      `PUT ${BASE}/dashboard/inicio/${PROJECT}/webhook`,
      `POST ${BASE}/dashboard/inicio/${PROJECT}/simulate-inbound`,
      `POST ${BASE}/dashboard/inicio/${PROJECT}/live-key`,
      `POST ${BASE}/dashboard/inicio/${PROJECT}/live-webhook`,
    ]);
    expect(calls.every((c) => c.init?.credentials === 'include')).toBe(true);
    expect(calls[1]?.init?.body).toBe(JSON.stringify({ name: 'Loja' }));
    expect(calls[2]?.init?.body).toBe(JSON.stringify({ url: 'https://app.exemplo.com/hook' }));
  });

  it('erro da API vira InicioRequestError com o problem+json', async () => {
    const fetch = async () =>
      json({ code: 'validation_failed', detail: 'Sem webhook.', hint: 'Salve a URL.' }, 422);
    const api = createInicioApi({ baseUrl: BASE, fetch: fetch as typeof globalThis.fetch });
    const error = await api.simulateInbound(PROJECT).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(InicioRequestError);
    expect(error).toMatchObject({ status: 422, code: 'validation_failed', hint: 'Salve a URL.' });
  });

  it('subscribe só avisa quando o retrato muda e para no unsubscribe', async () => {
    vi.useFakeTimers();
    let current = body();
    let count = 0;
    const fetch = async () => {
      count += 1;
      return json(current);
    };
    const api = createInicioApi({
      baseUrl: BASE,
      fetch: fetch as typeof globalThis.fetch,
      pollMs: 1000,
      webSocket: null,
    });
    const seen: unknown[] = [];
    const stop = api.subscribe(PROJECT, (snapshot) => seen.push(snapshot));
    await vi.advanceTimersByTimeAsync(2500);
    expect(seen).toHaveLength(0);
    current = body({
      steps: { ...current.steps, first_webhook: { at: '2026-12-10T12:05:00.000Z' } },
    });
    await vi.advanceTimersByTimeAsync(1000);
    expect(seen).toHaveLength(1);
    stop();
    const before = count;
    await vi.advanceTimersByTimeAsync(5000);
    expect(count).toBe(before);
  });

  it('evento ao vivo (F2-12) relê o retrato na hora, sem esperar a releitura', async () => {
    vi.useFakeTimers();
    let current = body();
    let count = 0;
    const fetch = async () => {
      count += 1;
      return json(current);
    };
    const sockets = fakeSockets();
    const api = createInicioApi({
      baseUrl: BASE,
      fetch: fetch as typeof globalThis.fetch,
      pollMs: 1000,
      webSocket: sockets.open,
    });
    const seen: unknown[] = [];
    const stop = api.subscribe(PROJECT, (snapshot) => seen.push(snapshot));
    expect(sockets.opened.map((socket) => socket.url)).toEqual([
      `wss://api.exemplo.test/dashboard/live?project_id=${PROJECT}`,
    ]);
    sockets.say({ type: 'ready', project_id: PROJECT });
    await vi.advanceTimersByTimeAsync(0);

    // Com a conexão aberta, a releitura fica espaçada.
    const idle = count;
    await vi.advanceTimersByTimeAsync(INICIO_LIVE_POLL_MS - 1000);
    expect(count).toBe(idle);

    current = body({
      steps: { ...current.steps, first_message: { at: '2026-12-10T12:03:00.000Z', via: 'api' } },
    });
    sockets.say({ type: 'event', event: { type: 'message.sent' } });
    await vi.advanceTimersByTimeAsync(0);
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ steps: { first_message: { via: 'api' } } });

    // O webhook é entregue depois do evento: a releitura extra pega o passo concluído.
    current = body({
      steps: { ...current.steps, first_webhook: { at: '2026-12-10T12:03:01.000Z' } },
    });
    await vi.advanceTimersByTimeAsync(1000);
    expect(seen).toHaveLength(2);

    await vi.advanceTimersByTimeAsync(30_000);
    expect(sockets.opened[0]?.sent).toContain('ping');

    stop();
    expect(sockets.opened[0]?.closed).toBe(true);
    const before = count;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(count).toBe(before);
    expect(sockets.opened).toHaveLength(1);
  });

  it('sem a conexão ao vivo, a releitura segura a tela e a conexão é refeita', async () => {
    vi.useFakeTimers();
    let current = body();
    const fetch = async () => json(current);
    const sockets = fakeSockets();
    const api = createInicioApi({
      baseUrl: BASE,
      fetch: fetch as typeof globalThis.fetch,
      pollMs: 1000,
      webSocket: sockets.open,
    });
    const seen: unknown[] = [];
    const stop = api.subscribe(PROJECT, (snapshot) => seen.push(snapshot));
    sockets.say({ type: 'ready', project_id: PROJECT });
    await vi.advanceTimersByTimeAsync(0);

    sockets.drop();
    current = body({
      steps: { ...current.steps, first_message: { at: '2026-12-10T12:03:00.000Z' } },
    });
    // Nenhum evento ao vivo chegou: quem avisa é a releitura, no ritmo normal.
    await vi.advanceTimersByTimeAsync(INICIO_LIVE_RETRY_MS);
    expect(seen).toHaveLength(1);
    expect(sockets.opened).toHaveLength(2);

    // A conexão que nunca abre (rota fora do ar) é tentada de novo, cada vez mais espaçada.
    sockets.drop();
    await vi.advanceTimersByTimeAsync(INICIO_LIVE_RETRY_MS);
    expect(sockets.opened).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(INICIO_LIVE_RETRY_MS);
    expect(sockets.opened).toHaveLength(3);
    stop();
  });

  it('o segredo do webhook só entra no retrato quando a API manda', () => {
    expect(toSnapshot(body()).webhookSecret).toBeUndefined();
    expect(toSnapshot(body({ webhook_secret: 'whsec_teste' })).webhookSecret).toBe('whsec_teste');
  });

  it('passo 5: produção do projeto; key e segredo de produção só quando a API manda', () => {
    const plain = toSnapshot(body());
    expect(plain.liveKey).toBeUndefined();
    expect(plain.liveWebhookSecret).toBeUndefined();
    const created = toSnapshot(
      body({
        production: {
          instance_id: 'inst_live',
          key_prefix: 'zp_live_7Kx2',
          webhook_url: 'https://app.exemplo.com/hook',
        },
        live_key: 'zp_live_7Kx2_resto',
        live_webhook_secret: 'whsec_live',
      }),
    );
    expect(created.production).toEqual({
      instanceId: 'inst_live',
      keyPrefix: 'zp_live_7Kx2',
      webhookUrl: 'https://app.exemplo.com/hook',
    });
    expect(created.liveKey).toBe('zp_live_7Kx2_resto');
    expect(created.liveWebhookSecret).toBe('whsec_live');
  });

  it('formata o número brasileiro', () => {
    expect(formatPhone('+5511900001234')).toBe('+55 11 90000-1234');
    expect(formatPhone('+12025550123')).toBe('+12025550123');
  });
});
