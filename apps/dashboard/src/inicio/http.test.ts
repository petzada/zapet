import type { InicioSnapshotBody } from '@zapet/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createInicioApi, formatPhone, InicioRequestError } from './http';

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
  ...over,
});

const json = (value: unknown, status = 200) =>
  new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } });

afterEach(() => {
  vi.useRealTimers();
});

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
    });
    await api.createInstance(PROJECT, 'Loja');
    await api.saveWebhook(PROJECT, 'https://app.exemplo.com/hook');
    await api.simulateInbound(PROJECT);

    expect(calls.map((c) => `${c.init?.method} ${c.url}`)).toEqual([
      `GET ${BASE}/dashboard/inicio/${PROJECT}`,
      `POST ${BASE}/dashboard/inicio/${PROJECT}/instances`,
      `PUT ${BASE}/dashboard/inicio/${PROJECT}/webhook`,
      `POST ${BASE}/dashboard/inicio/${PROJECT}/simulate-inbound`,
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

  it('formata o número brasileiro', () => {
    expect(formatPhone('+5511900001234')).toBe('+55 11 90000-1234');
    expect(formatPhone('+12025550123')).toBe('+12025550123');
  });
});
