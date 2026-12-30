import { describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import type { DatabaseProbeOptions } from './status.js';

function setup(databaseProbe: DatabaseProbeOptions) {
  const app = createApp({
    reporter: { bindRequest: () => {}, capture: () => {} },
    logger: () => {},
    databaseProbe,
  });
  return () => app.request('/_internal/status', undefined, {});
}

describe('GET /_internal/status', () => {
  it('banco respondendo: 200', async () => {
    const response = await setup({ ping: async () => {} })();
    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(await response.json()).toEqual({ status: 'ok', database: 'ok' });
  });

  it('banco com erro: 503 sem detalhe do erro', async () => {
    const response = await setup({
      ping: async () => {
        throw new Error('senha-do-banco');
      },
    })();
    expect(response.status).toBe(503);
    expect(await response.text()).toBe('{"status":"down","database":"down"}');
  });

  it('banco pendurado: 503 no tempo limite', async () => {
    const response = await setup({ ping: () => new Promise(() => {}), timeoutMs: 10 })();
    expect(response.status).toBe(503);
  });

  it('sem banco configurado: 503', async () => {
    expect((await setup({})()).status).toBe(503);
  });

  it('reaproveita o resultado por alguns segundos', async () => {
    let pings = 0;
    let now = 0;
    const request = setup({
      ping: async () => {
        pings++;
      },
      now: () => now,
    });
    await request();
    now = 9_000;
    await request();
    expect(pings).toBe(1);
    now = 10_000;
    await request();
    expect(pings).toBe(2);
  });
});
