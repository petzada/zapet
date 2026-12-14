// E2E do status ao vivo da página de conexão (F3-05) no Worker local (workerd via `wrangler dev`):
// login de verdade, Postgres local em PGlite pelo Hyperdrive e o DO `LiveInspector` de verdade, num
// objeto próprio por link. Prova que a página recebe o estado atual ao abrir, `connected` quando
// a instância conecta e `revoked` quando o painel cancela, e que o servidor fecha depois.
// Instância de teste (sandbox, D-26): conecta na hora, sem fornecedor.
import { fileURLToPath } from 'node:url';
import {
  CONNECT_LIVE_CLOSE_DONE,
  type ConnectLinkCreatedBody,
  type ConnectLiveMessage,
} from '@zapet/contracts';
import { createDb, type Db } from '@zapet/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Unstable_DevWorker, unstable_dev } from 'wrangler';
import type { MagicLinkMessage } from '../auth/mailer.js';
import { CURRENT_TERMS_VERSION } from '../auth/terms.js';
import { type LocalDatabase, startLocalDatabase } from '../auth/testing/harness.js';
import { TURNSTILE_TEST_SECRET_PASS, TURNSTILE_TEST_TOKEN } from '../auth/turnstile.js';
import { fromPublicId, toPublicId } from '../ids.js';
import { e2ePersistDir } from '../testing/e2e-persist.js';

const ROOT = fileURLToPath(new URL('../../', import.meta.url).href);

interface Session {
  readonly cookie: string;
  readonly tenantId: string;
  readonly projectId: string;
}

interface Page {
  readonly messages: (ConnectLiveMessage | string)[];
  readonly closed: Promise<number>;
  next(predicate: (m: ConnectLiveMessage | string) => boolean, ms?: number): Promise<void>;
  close(): void;
}

describe('E2E no Worker local: status ao vivo da página de conexão (F3-05)', () => {
  let local: LocalDatabase;
  let worker: Unstable_DevWorker;
  let db: Db;
  let base: string;
  let wsBase: string;
  let ana: Session;
  const pages: Page[] = [];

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

  async function newLink(session: Session): Promise<ConnectLinkCreatedBody> {
    const [row] = await db.withTenant(session.tenantId, (tx) =>
      tx.query<{ id: string }>(
        `INSERT INTO instances (tenant_id, project_id, mode, name, status)
         VALUES ($1, $2, 'test', 'Loja', 'disconnected') RETURNING id`,
        [session.tenantId, fromPublicId('proj', session.projectId)],
      ),
    );
    const response = await fetch(`${base}/dashboard/connect-links`, {
      method: 'POST',
      headers: { Cookie: session.cookie, Origin: base, 'Content-Type': 'application/json' },
      body: JSON.stringify({ instance_id: toPublicId('inst', String(row?.id)) }),
    });
    expect(response.status).toBe(201);
    return (await response.json()) as ConnectLinkCreatedBody;
  }

  function open(token: string): Promise<Page> {
    const ws = new WebSocket(`${wsBase}/connect/${token}/live`);
    const messages: Page['messages'] = [];
    const waiters: (() => void)[] = [];
    const closed = new Promise<number>((resolve) => {
      ws.addEventListener('close', (e) => resolve(e.code));
    });
    ws.addEventListener('message', (e) => {
      const raw = String(e.data);
      try {
        messages.push(JSON.parse(raw) as ConnectLiveMessage);
      } catch {
        messages.push(raw);
      }
      for (const wake of waiters.splice(0)) wake();
    });
    const page: Page = {
      messages,
      closed,
      async next(predicate, ms = 5_000) {
        const deadline = performance.now() + ms;
        for (;;) {
          if (messages.some(predicate)) return;
          const left = deadline - performance.now();
          if (left <= 0) throw new Error('tempo esgotado esperando mensagem da página');
          await new Promise<void>((resolve) => {
            waiters.push(resolve);
            setTimeout(resolve, left);
          });
        }
      },
      close: () => ws.close(),
    };
    pages.push(page);
    return new Promise((resolve, reject) => {
      ws.addEventListener('message', () => resolve(page), { once: true });
      ws.addEventListener('error', () => reject(new Error('a página não conectou')), {
        once: true,
      });
    });
  }

  const isStatus = (status: string) => (m: ConnectLiveMessage | string) =>
    typeof m !== 'string' && m.type === 'status' && m.status === status;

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
    db = createDb({ connectionString: local.url, max: 1 });
    ana = await signIn('ana.conectar@exemplo.test');
  }, 120_000);

  afterAll(async () => {
    for (const page of pages) page.close();
    await db?.end();
    await worker?.stop();
    await local?.stop();
  });

  it('abre com `waiting`, recebe `connected` quando conecta e o servidor fecha', {
    timeout: 60_000,
  }, async () => {
    const link = await newLink(ana);
    const page = await open(link.token);
    expect(page.messages[0]).toMatchObject({ type: 'status', status: 'waiting' });
    const other = await open((await newLink(ana)).token);

    // O sandbox conecta na hora pelo QR: a página recebe `connected` pelo DO do link.
    const qr = await fetch(`${base}/connect/${link.token}/qr`, { method: 'POST' });
    expect(qr.status).toBe(200);
    await page.next(isStatus('connected'));
    const connected = page.messages.find(isStatus('connected')) as ConnectLiveMessage;
    expect(connected.connected_phone_masked).toMatch(/^\+55 11 •+-\d{4}$/);
    expect(await page.closed).toBe(CONNECT_LIVE_CLOSE_DONE);

    // A página de outro link não recebe nada.
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(other.messages).toHaveLength(1);
  });

  it('cancelar pelo painel avisa `revoked` e fecha; o link cancelado não abre mais', {
    timeout: 60_000,
  }, async () => {
    const link = await newLink(ana);
    const page = await open(link.token);
    const revoked = await fetch(`${base}/dashboard/connect-links/${link.id}/revoke`, {
      method: 'POST',
      headers: { Cookie: ana.cookie, Origin: base },
    });
    expect(revoked.status).toBe(200);
    await page.next(isStatus('revoked'));
    expect(await page.closed).toBe(CONNECT_LIVE_CLOSE_DONE);
    await expect(open(link.token)).rejects.toThrow();
  });
});
