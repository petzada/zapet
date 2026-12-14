// E2E do CLI no Worker local (workerd via `wrangler dev`): login de verdade no painel (Better Auth
// + Postgres local em PGlite pelo Hyperdrive), `npx zapet login` pelo pacote `@zapet/cli` com o
// código autorizado pela rota do painel, `npx zapet listen --forward` com o túnel no DO
// `LiveInspector` e um servidor HTTP de teste no localhost. Prova o "Pronto quando" da F5-02: o
// evento do sandbox chega no `localhost` de teste, assinado, e o SDK confere a assinatura.
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { type CliIO, type ListenHandle, listen, login, run } from '@zapet/cli';
import type { WebhookEvent } from '@zapet/contracts';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { type Unstable_DevWorker, unstable_dev } from 'wrangler';
import { Webhooks } from 'zapet';
import type { MagicLinkMessage } from '../auth/mailer.js';
import { CURRENT_TERMS_VERSION } from '../auth/terms.js';
import { type LocalDatabase, startLocalDatabase } from '../auth/testing/harness.js';
import { TURNSTILE_TEST_SECRET_PASS, TURNSTILE_TEST_TOKEN } from '../auth/turnstile.js';
import { fromPublicId } from '../ids.js';
import { sandboxPhone } from '../instances/store.js';
import type { SandboxTarget } from '../sandbox/engine.js';
import { schema } from '../test/openapi.js';
import { e2ePersistDir } from '../testing/e2e-persist.js';

const ROOT = fileURLToPath(new URL('../../', import.meta.url).href);
const validateEvent = schema('WebhookEvent');

interface Session {
  readonly cookie: string;
  readonly tenantId: string;
  readonly projectId: string;
}

interface Received {
  readonly at: number;
  readonly path: string;
  readonly headers: IncomingHttpHeaders;
  readonly body: string;
}

describe('E2E no Worker local: npx zapet login e listen --forward (F5-02)', () => {
  let local: LocalDatabase;
  let worker: Unstable_DevWorker;
  let base: string;
  let ana: Session;
  let bia: Session;
  let configDir: string;
  let server: Server;
  let port = 0;
  const received: Received[] = [];
  const waiters: (() => void)[] = [];
  let tunnel: ListenHandle | null = null;

  async function signIn(email: string): Promise<Session> {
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
    if (!message) throw new Error(`nenhum e-mail para ${email}`);
    const clicked = await fetch(message.url, { redirect: 'manual' });
    const cookie = clicked.headers
      .getSetCookie()
      .map((c) => c.split(';')[0])
      .find((c) => c?.includes('session_token'));
    if (!cookie) throw new Error('login sem cookie de sessão');
    const me = await fetch(`${base}/auth/me`, { headers: { Cookie: cookie } });
    const body = (await me.json()) as {
      account: { tenant_id: string; default_project_id: string } | null;
    };
    if (!body.account) throw new Error('login sem conta');
    return { cookie, tenantId: body.account.tenant_id, projectId: body.account.default_project_id };
  }

  function targetOf(session: Session): SandboxTarget {
    const instanceId = crypto.randomUUID();
    return {
      tenantId: session.tenantId,
      projectId: fromPublicId('proj', session.projectId) ?? '',
      instanceId,
      phone: sandboxPhone(instanceId),
    };
  }

  async function inbound(target: SandboxTarget, text: string): Promise<string> {
    const response = await fetch(`${base}/__e2e/inbound`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ target, text }),
    });
    expect(response.status).toBe(200);
    return ((await response.json()) as { eventId: string }).eventId;
  }

  /** Espera o localhost de teste receber o evento `id`. */
  async function arrival(id: string, ms = 10_000): Promise<Received> {
    const deadline = performance.now() + ms;
    for (;;) {
      const hit = received.find((r) => (JSON.parse(r.body) as WebhookEvent).id === id);
      if (hit) return hit;
      const left = deadline - performance.now();
      if (left <= 0) throw new Error(`o evento ${id} não chegou no localhost`);
      await new Promise<void>((resolve) => {
        waiters.push(resolve);
        setTimeout(resolve, left);
      });
    }
  }

  /** IO do CLI: rede de verdade, navegador = a pessoa autorizando na página do painel. */
  function cliIO(
    out: string[],
    approveAs: Session | null,
  ): CliIO & { approvals: Promise<unknown>[] } {
    const approvals: Promise<unknown>[] = [];
    return {
      approvals,
      out: (line) => out.push(line),
      err: (line) => out.push(line),
      env: { ZAPET_CONFIG_DIR: configDir },
      fetch: (input, init) => fetch(input, init),
      openBrowser: (url) => {
        if (!approveAs) return;
        const code = new URL(url).searchParams.get('code') ?? '';
        approvals.push(
          fetch(`${base}/dashboard/cli-login/${code}/approve`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Cookie: approveAs.cookie, Origin: base },
            body: JSON.stringify({ project_id: approveAs.projectId }),
          }).then(async (r) => {
            expect(r.status).toBe(200);
            expect(((await r.json()) as { status: string }).status).toBe('approved');
          }),
        );
      },
      sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
      hostname: () => 'Notebook de teste',
    };
  }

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
    ana = await signIn('ana.cli.e2e@exemplo.test');
    bia = await signIn('bia.cli.e2e@exemplo.test');
    configDir = await mkdtemp(join(tmpdir(), 'zapet-cli-e2e-'));

    // O `localhost` de teste: o endpoint de webhook do app da pessoa.
    server = createServer((req, res) => {
      let body = '';
      req.on('data', (chunk) => {
        body += chunk;
      });
      req.on('end', () => {
        received.push({ at: performance.now(), path: req.url ?? '', headers: req.headers, body });
        for (const wake of waiters.splice(0)) wake();
        res.statusCode = 200;
        res.end('ok');
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    port = (server.address() as { port: number }).port;
  }, 120_000);

  afterAll(async () => {
    tunnel?.stop();
    await new Promise((resolve) => server?.close(resolve));
    await worker?.stop();
    await local?.stop();
    if (configDir) await rm(configDir, { recursive: true, force: true });
  });

  it('login por código, listen --forward e o evento do sandbox chega no localhost', {
    timeout: 90_000,
  }, async () => {
    // 1. `npx zapet login`: o código vai para a página do painel, que a Ana autoriza.
    const out: string[] = [];
    const io = cliIO(out, ana);
    const config = await login(io, { apiUrl: base, openBrowser: true });
    await Promise.all(io.approvals);
    expect(config).toMatchObject({ project_id: ana.projectId, mode: 'test' });
    expect(config.api_key).toMatch(/^zp_test_/);
    expect(out.join('\n')).toContain('✓ Autorizado como ana.cli.e2e@exemplo.test');
    expect(out.join('\n')).not.toContain(config.api_key);

    // 2. `npx zapet listen --forward 127.0.0.1:<porta>/api/webhook`.
    tunnel = await listen(io, { forward: `127.0.0.1:${port}/api/webhook` });
    await tunnel.ready;

    // 3. Um evento do sandbox (mensagem recebida) chega no localhost, assinado.
    const target = targetOf(ana);
    const started = performance.now();
    const eventId = await inbound(target, 'Oi, vocês abrem sábado?');
    const hit = await arrival(eventId);
    // biome-ignore lint/suspicious/noConsole: a prova do "Pronto quando" sai no log do teste.
    console.log(`[F5-02] evento ${eventId} no localhost em ${(hit.at - started).toFixed(0)} ms`);

    expect(hit.path).toBe('/api/webhook');
    expect(hit.headers['content-type']).toBe('application/json');
    const event = await new Webhooks(config.webhook_secret).verify({
      payload: hit.body,
      signature: String(hit.headers['zapet-signature']),
    });
    expect(validateEvent(event), JSON.stringify(validateEvent.errors)).toBe(true);
    expect(event).toMatchObject({
      id: eventId,
      type: 'message.received',
      project_id: ana.projectId,
      livemode: false,
    });
    // `instance.connected` (o primeiro toque na instância) também passou pelo túnel.
    expect(
      received.some((r) => (JSON.parse(r.body) as WebhookEvent).type === 'instance.connected'),
    ).toBe(true);
    // A CLI imprime a linha só depois que o localhost responde: espera em vez de ler na hora.
    await vi.waitFor(
      () =>
        expect(out.some((line) => line.includes(`message.received  ${eventId}  → 200`))).toBe(true),
      { timeout: 5_000, interval: 50 },
    );

    // 4. O tenant B não aparece no túnel da Ana.
    const before = received.length;
    await inbound(targetOf(bia), 'mensagem da Bia');
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(received.length).toBe(before);

    tunnel.stop();
    await tunnel.done;
    tunnel = null;

    // 5. `npx zapet logout` revoga a key: o túnel não abre mais com ela.
    const after: string[] = [];
    expect(await run(['logout'], cliIO(after, null))).toBe(0);
    expect(after.at(-1)).toContain('Key revogada');
    const whoami = await fetch(`${base}/cli/whoami`, {
      headers: { Authorization: `Bearer ${config.api_key}` },
    });
    expect(whoami.status).toBe(401);
  });
});
