import { PROBLEM_CONTENT_TYPE, type Problem } from '@zapet/contracts';
import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { schema } from '../test/openapi.js';
import { BROWSER_BLOCKED_HINT, blockBrowserRequests, isBrowserRequest } from './browser-block.js';

const SITE = 'https://meu-app.exemplo.test';
const PANEL = 'https://painel.exemplo.test';
// Formato de key só para o teste: o bloqueio roda antes de a key ser lida.
const TEST_KEY = `zp_test_${'a'.repeat(32)}`;
const LIVE_KEY = `zp_live_${'b'.repeat(32)}`;

function setup() {
  const app = createApp({
    reporter: { bindRequest: () => {}, capture: () => {} },
    logger: () => {},
  });
  return (path: string, init?: RequestInit) => app.request(path, init, {});
}

async function expectBlocked(response: Response): Promise<Problem> {
  expect(response.status).toBe(403);
  expect(response.headers.get('Content-Type')).toBe(PROBLEM_CONTENT_TYPE);
  expect(response.headers.get('Access-Control-Allow-Origin')).toBeNull();
  const body = (await response.json()) as Problem;
  const validate = schema('Problem');
  expect(validate(body), JSON.stringify(validate.errors)).toBe(true);
  expect(body.code).toBe('browser_requests_blocked');
  expect(body.hint).toBe(BROWSER_BLOCKED_HINT);
  expect(body.request_id).toMatch(/^req_/);
  return body;
}

describe('bloqueio de navegador em /v1 (D-79)', () => {
  it('requisição com Origin de navegador recebe 403 com o prompt no hint', async () => {
    const request = setup();
    const body = await expectBlocked(await request('/v1/health', { headers: { Origin: SITE } }));
    expect(body.instance).toBe('/v1/health');
    expect(body.hint).toContain('Edge Function');
    expect(body.hint).toContain('ZAPET_API_KEY');
  });

  it.each([
    ['zp_test_', TEST_KEY],
    ['zp_live_', LIVE_KEY],
  ])('bloqueia key %s vinda do navegador, antes de autenticar', async (_prefix, key) => {
    const request = setup();
    const response = await request('/v1/instances', {
      method: 'POST',
      headers: { Origin: SITE, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: '{}',
    });
    const body = await expectBlocked(response);
    expect(JSON.stringify(body)).not.toContain(key);
  });

  it('preflight CORS recebe 403 sem nenhum Access-Control-*', async () => {
    const request = setup();
    const response = await request('/v1/instances', {
      method: 'OPTIONS',
      headers: {
        Origin: SITE,
        'Access-Control-Request-Method': 'POST',
        'Access-Control-Request-Headers': 'authorization',
      },
    });
    await expectBlocked(response);
    for (const name of response.headers.keys()) expect(name).not.toMatch(/^access-control-/i);
  });

  it('Sec-Fetch-Mode de script sem Origin também é navegador', async () => {
    const request = setup();
    await expectBlocked(
      await request('/v1/health', {
        headers: { 'Sec-Fetch-Mode': 'cors', 'Sec-Fetch-Site': 'cross-site' },
      }),
    );
  });

  it('fetch do Node (Sec-Fetch-Mode sem Sec-Fetch-Site nem Origin) passa', async () => {
    const request = setup();
    const response = await request('/v1/health', {
      headers: { 'Sec-Fetch-Mode': 'cors', 'User-Agent': 'node' },
    });
    expect(response.status).toBe(200);
  });

  it('servidor (sem Origin) e navegação pela barra de endereço passam', async () => {
    const request = setup();
    expect((await request('/v1/health')).status).toBe(200);
    expect(
      (await request('/v1/health', { headers: { 'Sec-Fetch-Mode': 'navigate' } })).status,
    ).toBe(200);
  });

  it('rotas do painel não são bloqueadas pela origem do painel', async () => {
    const request = setup();
    for (const path of ['/dashboard/projects', '/dashboard/keys', '/auth/me']) {
      const response = await request(path, { headers: { Origin: PANEL } });
      const body = (await response.json()) as Problem;
      expect(body.code).not.toBe('browser_requests_blocked');
    }
  });

  it('tira qualquer Access-Control-* que uma rota /v1 tente devolver', async () => {
    const app = new Hono();
    app.use('/v1/*', blockBrowserRequests());
    app.get('/v1/aberta', (c) => {
      c.header('Access-Control-Allow-Origin', '*');
      c.header('Access-Control-Allow-Credentials', 'true');
      return c.json({ ok: true });
    });
    const response = await app.request('/v1/aberta');
    expect(response.status).toBe(200);
    expect(response.headers.get('Access-Control-Allow-Origin')).toBeNull();
    expect(response.headers.get('Access-Control-Allow-Credentials')).toBeNull();
    expect(await response.json()).toEqual({ ok: true });
  });
});

describe('isBrowserRequest', () => {
  it.each([
    [{ Origin: SITE }, true],
    [{ Origin: 'null' }, true],
    [{ 'Sec-Fetch-Mode': 'no-cors', 'Sec-Fetch-Site': 'cross-site' }, true],
    [{ 'Sec-Fetch-Mode': 'same-origin', 'Sec-Fetch-Site': 'same-origin' }, true],
    [{ 'Sec-Fetch-Mode': 'cors', 'User-Agent': 'node' }, false],
    [{ 'Sec-Fetch-Mode': 'navigate' }, false],
    [{ 'User-Agent': 'node' }, false],
    [{}, false],
  ])('%j → %s', (headers, expected) => {
    expect(isBrowserRequest(new Headers(headers))).toBe(expected);
  });
});
