// E2E contra o Worker local (workerd via `wrangler dev`) e o Postgres local (PGlite): o mesmo
// fluxo do "Pronto quando" da F2-01, agora com o binding HYPERDRIVE do wrangler.jsonc apontando
// para o banco local e o postgres.js rodando no runtime da Cloudflare.
import { fileURLToPath } from 'node:url';
import { createDb, type Db } from '@zapet/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Unstable_DevWorker, unstable_dev } from 'wrangler';
import { fromPublicId } from '../ids.js';
import { e2ePersistDir } from '../testing/e2e-persist.js';
import type { MagicLinkMessage } from './mailer.js';
import { CURRENT_TERMS_VERSION } from './terms.js';
import { type LocalDatabase, startLocalDatabase } from './testing/harness.js';
import { TURNSTILE_TEST_SECRET_PASS, TURNSTILE_TEST_TOKEN } from './turnstile.js';

const ROOT = fileURLToPath(new URL('../../', import.meta.url).href);

describe('E2E no Worker local: cadastro por link mágico (F2-01)', () => {
  let local: LocalDatabase;
  let worker: Unstable_DevWorker;
  let base: string;
  let db: Db;

  beforeAll(async () => {
    local = await startLocalDatabase();
    process.env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE = local.url;
    worker = await unstable_dev(`${ROOT}src/auth/testing/e2e-worker.ts`, {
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
    db = createDb({ connectionString: local.url, max: 1 });
  }, 120_000);

  afterAll(async () => {
    await worker?.stop();
    await db?.end();
    await local?.stop();
  });

  it('cria tenant + projeto padrão + aceite com versão', { timeout: 60_000 }, async () => {
    const email = 'worker@exemplo.test';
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
    const message = outbox.find((m) => m.to === email);
    if (!message) throw new Error('o Worker não enviou o link mágico');

    const clicked = await fetch(message.url, { redirect: 'manual' });
    expect(clicked.status).toBe(302);
    const cookie = clicked.headers
      .getSetCookie()
      .map((c) => c.split(';')[0])
      .find((c) => c?.includes('session_token'));
    if (!cookie) throw new Error('login sem cookie de sessão');

    const me = await fetch(`${base}/auth/me`, { headers: { Cookie: cookie } });
    expect(me.status).toBe(200);
    const body = (await me.json()) as {
      account: { tenant_id: string; default_project_id: string } | null;
      terms: { accepted_version: string | null; needs_acceptance: boolean };
    };
    expect(body.terms).toMatchObject({
      accepted_version: CURRENT_TERMS_VERSION,
      needs_acceptance: false,
    });
    const account = body.account;
    if (!account) throw new Error('sem conta');

    const rows = await db.withTenant(account.tenant_id, async (tx) => ({
      projects: await tx.query('SELECT id, name, is_default FROM projects WHERE tenant_id = $1', [
        account.tenant_id,
      ]),
      terms: await tx.query(
        'SELECT terms_version, context FROM terms_acceptances WHERE tenant_id = $1',
        [account.tenant_id],
      ),
    }));
    expect(rows.projects).toEqual([
      {
        id: fromPublicId('proj', account.default_project_id),
        name: 'Projeto padrão',
        is_default: true,
      },
    ]);
    expect(rows.terms).toEqual([{ terms_version: CURRENT_TERMS_VERSION, context: 'signup' }]);
  });
});
