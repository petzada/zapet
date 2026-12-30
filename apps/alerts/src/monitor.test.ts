import { describe, expect, it } from 'vitest';
import type { Env } from './env.js';
import { type MonitorState, runMonitor, STATUS_URL } from './monitor.js';
import { fakeFetch, fakeLogger } from './test/fakes.js';

const ENV: Env = {
  TELEGRAM_BOT_TOKEN: '000000:token-de-teste',
  TELEGRAM_CHAT_ID: '-1000000000000',
  MILLIONSEND_API_KEY: 'ms_chave_de_teste',
  ALERTS_EMAIL_TO: 'fundador@exemplo.com',
};
const T0 = Date.parse('2026-12-30T12:00:00Z');

const up = () => Response.json({ status: 'ok', database: 'ok' });
const dbDown = () => Response.json({ status: 'down', database: 'down' }, { status: 503 });

function setup(env: Env = ENV) {
  let api: () => Response = up;
  let telegram: () => Response = () => new Response('{}');
  let email: () => Response = () => Response.json({ id: 'e1' });
  let state: MonitorState | undefined;
  let minute = 0;
  const { logger, logs } = fakeLogger();
  const { fetcher, calls } = fakeFetch((url) => {
    if (url === STATUS_URL) return api();
    return url.includes('telegram') ? telegram() : email();
  });
  const store = {
    load: async () => state,
    save: async (next: MonitorState) => {
      state = next;
    },
    clear: async () => {
      state = undefined;
    },
  };
  return {
    logs,
    state: () => state,
    set: (next: { api?: () => Response; telegram?: () => Response; email?: () => Response }) => {
      api = next.api ?? api;
      telegram = next.telegram ?? telegram;
      email = next.email ?? email;
    },
    /** Roda `times` verificações, uma por minuto, e devolve só os avisos enviados nelas. */
    async tick(times = 1) {
      const from = calls.length;
      for (let i = 0; i < times; i++) {
        const now = new Date(T0 + minute++ * 60_000);
        await runMonitor(env, store, { fetch: fetcher, logger, now: () => now });
      }
      return calls.slice(from).filter((call) => call.url !== STATUS_URL);
    },
  };
}

const textOf = (call: { json: unknown } | undefined) =>
  (call?.json as { text: string } | undefined)?.text;

describe('runMonitor', () => {
  it('com tudo no ar, não avisa nem guarda estado', async () => {
    const m = setup();
    expect(await m.tick(5)).toEqual([]);
    expect(m.state()).toBeUndefined();
  });

  it('uma falha isolada não vira alerta', async () => {
    const m = setup();
    m.set({ api: dbDown });
    expect(await m.tick()).toEqual([]);
    m.set({ api: up });
    expect(await m.tick()).toEqual([]);
    expect(m.state()).toBeUndefined();
  });

  it('banco fora: avisa uma vez na segunda falha e uma vez na volta', async () => {
    const m = setup();
    m.set({ api: dbDown });
    const down = await m.tick(10);
    expect(down).toHaveLength(1);
    expect(down[0]?.url).toContain('api.telegram.org');
    expect(textOf(down[0])).toContain('banco fora do ar');
    expect(textOf(down[0])).toContain('09:00');

    m.set({ api: up });
    const back = await m.tick(3);
    expect(back).toHaveLength(1);
    expect(textOf(back[0])).toContain('voltou ao normal');
    expect(textOf(back[0])).toContain('10 min');
    expect(m.state()).toBeUndefined();
  });

  it.each([
    ['500', () => new Response('erro', { status: 500 })],
    ['503 sem o corpo da rota', () => new Response('fora', { status: 503 })],
    ['404', () => Response.json({ code: 'not_found' }, { status: 404 })],
    ['200 que não é da rota', () => new Response('<html></html>')],
    [
      'sem resposta',
      () => {
        throw new TypeError('rede');
      },
    ],
  ])('API fora (%s)', async (_name, api) => {
    const m = setup();
    m.set({ api });
    const sent = await m.tick(2);
    expect(sent).toHaveLength(1);
    expect(textOf(sent[0])).toContain('API fora do ar');
  });

  it('Telegram recusou: manda por e-mail', async () => {
    const m = setup();
    m.set({ api: dbDown, telegram: () => new Response('{}', { status: 401 }) });
    const sent = await m.tick(5);
    expect(sent.map((call) => new URL(call.url).host)).toEqual([
      'api.telegram.org',
      'api.millionsend.com',
    ]);
    expect(sent[1]?.json).toMatchObject({
      to: 'fundador@exemplo.com',
      subject: 'Zapet: banco fora do ar',
    });
  });

  it('nenhum canal entregou: tenta de novo no minuto seguinte, na queda e na volta', async () => {
    const fail = () => new Response('{}', { status: 500 });
    const ok = () => new Response('{}');
    const m = setup();
    m.set({ api: dbDown, telegram: fail, email: fail });
    expect(await m.tick(3)).toHaveLength(4);
    expect(m.state()?.alerted).toBe(false);
    m.set({ telegram: ok });
    expect(await m.tick(2)).toHaveLength(1);

    m.set({ api: up, telegram: fail });
    await m.tick();
    expect(m.state()).toBeDefined();
    m.set({ telegram: ok });
    expect(await m.tick(2)).toHaveLength(1);
    expect(m.state()).toBeUndefined();
  });

  it('sem nenhum canal configurado, registra no log e não quebra', async () => {
    const m = setup({});
    m.set({ api: dbDown });
    expect(await m.tick(2)).toEqual([]);
    expect(m.logs.map((entry) => entry.event)).toContain('monitor_not_delivered');
  });

  it('o log não leva token, chat nem e-mail', async () => {
    const m = setup();
    m.set({ api: dbDown, telegram: () => new Response('{}', { status: 500 }) });
    await m.tick(3);
    const text = JSON.stringify(m.logs);
    for (const value of Object.values(ENV)) expect(text).not.toContain(value);
  });
});
