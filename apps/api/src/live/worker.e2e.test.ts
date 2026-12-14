// E2E do inspetor ao vivo no Worker local (workerd via `wrangler dev`): login de verdade (Better
// Auth + Postgres local em PGlite pelo Hyperdrive), o DO `LiveInspector` com a Hibernation API e
// o DO do sandbox publicando pelo caminho de produção. Prova o "Pronto quando" da F2-12: o
// painel de teste recebe o evento em menos de 1 s.
import { fileURLToPath } from 'node:url';
import type { WebhookEvent } from '@zapet/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Unstable_DevWorker, unstable_dev } from 'wrangler';
import type { MagicLinkMessage } from '../auth/mailer.js';
import { CURRENT_TERMS_VERSION } from '../auth/terms.js';
import { type LocalDatabase, startLocalDatabase } from '../auth/testing/harness.js';
import { TURNSTILE_TEST_SECRET_PASS, TURNSTILE_TEST_TOKEN } from '../auth/turnstile.js';
import { fromPublicId } from '../ids.js';
import { sandboxPhone } from '../instances/store.js';
import type { SandboxTarget } from '../sandbox/engine.js';
import { schema } from '../test/openapi.js';
import { e2ePersistDir } from '../testing/e2e-persist.js';
import type { LiveMessage } from './protocol.js';

const ROOT = fileURLToPath(new URL('../../', import.meta.url).href);
const validateEvent = schema('WebhookEvent');
/** O "Pronto quando" da F2-12. */
const LIVE_BUDGET_MS = 1_000;

interface Session {
  readonly cookie: string;
  readonly tenantId: string;
  /** Id público, `proj_...`. */
  readonly projectId: string;
}

/** Conexão de teste com a fila das mensagens recebidas. */
interface Panel {
  readonly ws: WebSocket;
  readonly messages: { readonly at: number; readonly data: LiveMessage | string }[];
  next(predicate: (m: LiveMessage | string) => boolean, ms?: number): Promise<number>;
  close(): void;
}

describe('E2E no Worker local: inspetor ao vivo em WebSocket (F2-12)', () => {
  let local: LocalDatabase;
  let worker: Unstable_DevWorker;
  let base: string;
  let wsBase: string;
  let ana: Session;
  let bia: Session;
  const panels: Panel[] = [];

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

  /** Abre o WebSocket como o painel abriria (cookie e origem do painel). */
  function open(
    projectId: string,
    headers: Record<string, string>,
  ): Promise<{ panel: Panel } | { failed: true }> {
    const ws = new WebSocket(`${wsBase}/dashboard/live?project_id=${projectId}`, {
      headers,
    } as unknown as string[]);
    const messages: Panel['messages'][number][] = [];
    const waiters: (() => void)[] = [];
    ws.addEventListener('message', (e) => {
      const raw = String(e.data);
      let data: LiveMessage | string = raw;
      try {
        data = JSON.parse(raw) as LiveMessage;
      } catch {
        // `pong` vem em texto puro.
      }
      messages.push({ at: performance.now(), data });
      for (const wake of waiters.splice(0)) wake();
    });
    const panel: Panel = {
      ws,
      messages,
      async next(predicate, ms = 5_000) {
        const deadline = performance.now() + ms;
        for (;;) {
          const hit = messages.find((m) => predicate(m.data));
          if (hit) return hit.at;
          const left = deadline - performance.now();
          if (left <= 0) throw new Error('tempo esgotado esperando mensagem do inspetor');
          await new Promise<void>((resolve) => {
            waiters.push(resolve);
            setTimeout(resolve, left);
          });
        }
      },
      close: () => ws.close(),
    };
    panels.push(panel);
    return new Promise((resolve) => {
      ws.addEventListener('message', () => resolve({ panel }), { once: true });
      ws.addEventListener('error', () => resolve({ failed: true }), { once: true });
      ws.addEventListener('close', () => resolve({ failed: true }), { once: true });
    });
  }

  async function openOk(session: Session, projectId = session.projectId): Promise<Panel> {
    const result = await open(projectId, { Cookie: session.cookie, Origin: base });
    if (!('panel' in result)) throw new Error('o inspetor recusou a conexão');
    return result.panel;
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
    wsBase = `ws://${worker.address}:${worker.port}`;
    ana = await signIn('ana.live@exemplo.test');
    bia = await signIn('bia.live@exemplo.test');
  }, 120_000);

  afterAll(async () => {
    for (const panel of panels) panel.close();
    await worker?.stop();
    await local?.stop();
  });

  it('o painel recebe o evento do sandbox em menos de 1 s', { timeout: 60_000 }, async () => {
    const panel = await openOk(ana);
    expect(panel.messages[0]?.data).toEqual({ type: 'ready', project_id: ana.projectId });
    const other = await openOk(bia);

    const target = targetOf(ana);
    // Aquece o DO do sandbox (o primeiro toque cria a instância e gera `instance.connected`).
    await panel.next((m) => typeof m !== 'string' && m.type === 'ready');
    const warm = await inbound(target, 'Primeira mensagem');
    await panel.next((m) => typeof m !== 'string' && m.type === 'event' && m.event.id === warm);

    const started = performance.now();
    const eventId = await inbound(target, 'Oi, vocês abrem sábado?');
    const arrived = await panel.next(
      (m) => typeof m !== 'string' && m.type === 'event' && m.event.id === eventId,
    );
    const elapsed = arrived - started;
    // biome-ignore lint/suspicious/noConsole: a prova do "Pronto quando" sai no log do teste.
    console.log(`[F2-12] evento no painel em ${elapsed.toFixed(0)} ms`);
    expect(elapsed).toBeLessThan(LIVE_BUDGET_MS);

    const message = panel.messages.find(
      (m) => typeof m.data !== 'string' && m.data.type === 'event' && m.data.event.id === eventId,
    )?.data as Extract<LiveMessage, { type: 'event' }>;
    const event: WebhookEvent = message.event;
    expect(validateEvent(event), JSON.stringify(validateEvent.errors)).toBe(true);
    expect(event).toMatchObject({
      type: 'message.received',
      project_id: ana.projectId,
      livemode: false,
    });
    // `instance.connected` também chegou: todo evento do projeto passa pelo inspetor.
    expect(
      panel.messages.some(
        (m) =>
          typeof m.data !== 'string' &&
          m.data.type === 'event' &&
          m.data.event.type === 'instance.connected',
      ),
    ).toBe(true);

    // O tenant B, conectado ao próprio projeto, não vê nada do tenant A.
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(other.messages.map((m) => m.data)).toEqual([
      { type: 'ready', project_id: bia.projectId },
    ]);

    // `ping` é respondido pelo runtime (Hibernation API).
    panel.ws.send('ping');
    await panel.next((m) => m === 'pong');
  });

  it('recusa sem sessão, de outra origem e no projeto de outro tenant', {
    timeout: 60_000,
  }, async () => {
    expect(await open(ana.projectId, { Origin: base })).toEqual({ failed: true });
    expect(
      await open(ana.projectId, { Cookie: ana.cookie, Origin: 'https://evil.exemplo.test' }),
    ).toEqual({ failed: true });
    expect(await open(bia.projectId, { Cookie: ana.cookie, Origin: base })).toEqual({
      failed: true,
    });
    // Sem `Upgrade`, a rota responde problem+json.
    const plain = await fetch(`${base}/dashboard/live?project_id=${ana.projectId}`, {
      headers: { Cookie: ana.cookie, Origin: base },
    });
    expect(plain.status).toBe(400);
    expect(plain.headers.get('Content-Type')).toBe('application/problem+json');
  });
});
