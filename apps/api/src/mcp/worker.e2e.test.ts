// E2E do MCP remoto (F5-03) no Worker local (workerd via `wrangler dev`): prova que o handler
// do pacote `agents` (`createMcpHandler`) e o plugin `mcp()` do Better Auth rodam no runtime de
// produção, com Postgres local em PGlite pelo Hyperdrive. O fluxo OAuth inteiro está no
// `mcp.e2e.test.ts`; aqui, descoberta, o 401 que dispara o OAuth e uma chamada com key.
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Unstable_DevWorker, unstable_dev } from 'wrangler';
import type { MagicLinkMessage } from '../auth/mailer.js';
import { CURRENT_TERMS_VERSION } from '../auth/terms.js';
import { type LocalDatabase, startLocalDatabase } from '../auth/testing/harness.js';
import { TURNSTILE_TEST_SECRET_PASS, TURNSTILE_TEST_TOKEN } from '../auth/turnstile.js';
import { e2ePersistDir } from '../testing/e2e-persist.js';

const ROOT = fileURLToPath(new URL('../../', import.meta.url).href);

describe('E2E no Worker local: MCP remoto (F5-03)', () => {
  let local: LocalDatabase;
  let worker: Unstable_DevWorker;
  let base: string;

  beforeAll(async () => {
    local = await startLocalDatabase();
    process.env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE = local.url;
    worker = await unstable_dev(`${ROOT}src/live/testing/e2e-worker.ts`, {
      config: `${ROOT}wrangler.jsonc`,
      local: true,
      persistTo: e2ePersistDir(),
      ip: '127.0.0.1',
      logLevel: 'error',
      vars: {
        // Segredo gerado na hora: nada de valor fixo no repositório.
        BETTER_AUTH_SECRET: `${crypto.randomUUID()}${crypto.randomUUID()}`,
        TURNSTILE_SECRET_KEY: TURNSTILE_TEST_SECRET_PASS,
      },
      experimental: { disableExperimentalWarning: true },
    });
    base = `http://${worker.address}:${worker.port}`;
  }, 120_000);

  afterAll(async () => {
    await worker?.stop();
    await local?.stop();
  });

  it('descoberta e 401 com WWW-Authenticate no workerd', { timeout: 60_000 }, async () => {
    const resource = await fetch(`${base}/.well-known/oauth-protected-resource/mcp`);
    expect(resource.status).toBe(200);
    expect(((await resource.json()) as { resource: string }).resource).toBe(`${base}/mcp`);
    const server = await fetch(`${base}/.well-known/oauth-authorization-server/auth`);
    expect(server.status).toBe(200);

    const unauthorized = await fetch(`${base}/mcp`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });
    expect(unauthorized.status).toBe(401);
    expect(unauthorized.headers.get('WWW-Authenticate')).toContain('resource_metadata=');
  });

  it('tools/list e tools/call com a key no workerd', { timeout: 60_000 }, async () => {
    const email = 'ana.mcp.worker@exemplo.test';
    const sent = await fetch(`${base}/auth/signup/magic-link`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: base },
      body: JSON.stringify({
        email,
        terms_accepted: true,
        terms_version: CURRENT_TERMS_VERSION,
        turnstile_token: TURNSTILE_TEST_TOKEN,
        callback_url: `${base}/painel`,
      }),
    });
    expect(sent.status).toBe(202);
    const outbox = (await (await fetch(`${base}/__e2e/outbox`)).json()) as MagicLinkMessage[];
    const message = outbox.findLast((m) => m.to === email);
    if (!message) throw new Error('nenhum e-mail');
    const clicked = await fetch(message.url, { redirect: 'manual' });
    const cookie = clicked.headers
      .getSetCookie()
      .map((c) => c.split(';')[0])
      .find((c) => c?.includes('session_token'));
    if (!cookie) throw new Error('login sem cookie');
    const created = await fetch(`${base}/dashboard/keys`, {
      method: 'POST',
      headers: { Cookie: cookie, Origin: base, 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: 'test' }),
    });
    expect(created.status).toBe(201);
    const { key } = (await created.json()) as { key: string };

    const rpc = async (method: string, params: unknown = {}) => {
      const response = await fetch(`${base}/mcp`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${key}`,
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
          'MCP-Protocol-Version': '2025-06-18',
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      });
      expect(response.status).toBe(200);
      const text = await response.text();
      const json = response.headers.get('Content-Type')?.includes('text/event-stream')
        ? text
            .split('\n')
            .filter((line) => line.startsWith('data:'))
            .map((line) => line.slice(5).trim())
            .join('')
        : text;
      return (JSON.parse(json) as { result: Record<string, unknown> }).result;
    };

    const listed = (await rpc('tools/list')) as { tools: { name: string }[] };
    expect(listed.tools.map((t) => t.name)).toContain('create_instance');
    const created2 = (await rpc('tools/call', {
      name: 'create_instance',
      arguments: { name: 'No workerd' },
    })) as { structuredContent: { mode: string; status: string }; isError?: boolean };
    expect(created2.isError).toBeFalsy();
    expect(created2.structuredContent.mode).toBe('test');
  });
});
