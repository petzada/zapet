// Rotas `/dashboard/webhooks` (F2-10): app inteiro (Hono + Better Auth de verdade) contra o
// Postgres local (PGlite). Duas pessoas se cadastram por link mágico (e-mail e Turnstile falsos)
// e configuram o webhook pelo painel.
import { PROBLEM_CONTENT_TYPE, type Problem } from '@zapet/contracts';
import { createDb, type Db } from '@zapet/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { createMemoryMailer } from '../auth/mailer.js';
import { CURRENT_TERMS_VERSION } from '../auth/terms.js';
import { type LocalDatabase, startLocalDatabase } from '../auth/testing/harness.js';
import { fakeSiteverify } from '../auth/testing/siteverify.js';
import { TURNSTILE_TEST_SECRET_PASS, TURNSTILE_TEST_TOKEN } from '../auth/turnstile.js';
import type { Env } from '../env.js';
import { fromPublicId } from '../ids.js';
import { OPEN_SIGNUP_FLAGS } from '../invites/testing.js';
import { schema } from '../test/openapi.js';

const BASE = 'http://localhost:8787';
const HOOKS = '/dashboard/webhooks';

interface EndpointBody {
  id: string;
  project_id: string;
  mode: 'test' | 'live';
  url: string;
  status: 'active' | 'paused';
  pause_reason: 'failing' | 'manual' | null;
  secret_prefix: string;
  paused_at: string | null;
  last_success_at: string | null;
  last_failure_at: string | null;
  created_at: string;
  updated_at: string;
  secret?: string;
}

interface Session {
  cookie: string;
  tenantId: string;
  defaultProjectId: string;
}

describe('Webhooks pelo painel (F2-10)', () => {
  let local: LocalDatabase;
  let env: Env;
  let db: Db;
  const mailer = createMemoryMailer();
  const app = createApp({
    reporter: { bindRequest: () => {}, capture: () => {} },
    logger: () => {},
    auth: { mailer, fetch: fakeSiteverify(), signupFlags: OPEN_SIGNUP_FLAGS },
  });

  let ip = 0;
  const request = (path: string, init?: RequestInit, envOverride?: Env) => {
    const req = new Request(new URL(path, BASE), init);
    ip += 1;
    req.headers.set('cf-connecting-ip', `10.3.${Math.floor(ip / 250)}.${(ip % 250) + 1}`);
    return app.request(req, undefined, envOverride ?? env);
  };

  const call = (session: Session, method: string, path: string, body?: unknown, e?: Env) =>
    request(
      path,
      {
        method,
        headers: {
          Cookie: session.cookie,
          Origin: BASE,
          ...(body !== undefined && { 'Content-Type': 'application/json' }),
        },
        ...(body !== undefined && { body: JSON.stringify(body) }),
      },
      e,
    );

  async function signIn(email: string): Promise<Session> {
    const sent = await request('/auth/signup/magic-link', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: BASE },
      body: JSON.stringify({
        email,
        terms_accepted: true,
        terms_version: CURRENT_TERMS_VERSION,
        turnstile_token: TURNSTILE_TEST_TOKEN,
        callback_url: `${BASE}/painel`,
      }),
    });
    expect(sent.status).toBe(202);
    const message = mailer.outbox.findLast((m) => m.to === email);
    if (!message) throw new Error(`nenhum e-mail para ${email}`);
    const link = new URL(message.url);
    const verified = await request(`${link.pathname}${link.search}`, { redirect: 'manual' });
    const cookie = verified.headers
      .getSetCookie()
      .map((c) => c.split(';')[0])
      .find((c) => c?.includes('session_token'));
    if (!cookie) throw new Error('login sem cookie de sessão');
    const me = await request('/auth/me', { headers: { Cookie: cookie } });
    const body = (await me.json()) as {
      account: { tenant_id: string; default_project_id: string } | null;
    };
    if (!body.account) throw new Error('login sem conta');
    return {
      cookie,
      tenantId: body.account.tenant_id,
      defaultProjectId: body.account.default_project_id,
    };
  }

  async function expectProblem(response: Response, status: number, code: string) {
    expect(response.status).toBe(status);
    expect(response.headers.get('Content-Type')).toBe(PROBLEM_CONTENT_TYPE);
    const body = (await response.json()) as Problem;
    const validate = schema('Problem');
    expect(validate(body), JSON.stringify(validate.errors)).toBe(true);
    expect(body.code).toBe(code);
    return body;
  }

  let ana: Session;
  let bia: Session;

  beforeAll(async () => {
    local = await startLocalDatabase();
    env = {
      DATABASE_URL: local.url,
      // Segredos gerados na hora: nada de valor fixo no repositório.
      BETTER_AUTH_SECRET: `${crypto.randomUUID()}${crypto.randomUUID()}`,
      BETTER_AUTH_URL: BASE,
      TURNSTILE_SECRET_KEY: TURNSTILE_TEST_SECRET_PASS,
      WEBHOOK_SECRETS_KEY: `${crypto.randomUUID()}${crypto.randomUUID()}`,
    };
    db = createDb({ connectionString: local.url, max: 1 });
    ana = await signIn('ana@exemplo.test');
    bia = await signIn('bia@exemplo.test');
  }, 60_000);

  afterAll(async () => {
    await db?.end();
    await local?.stop();
  });

  let created: EndpointBody;

  it('sem WEBHOOK_SECRETS_KEY a rota não existe', async () => {
    const { WEBHOOK_SECRETS_KEY: _, ...without } = env;
    await expectProblem(await call(ana, 'GET', HOOKS, undefined, without), 404, 'not_found');
  });

  it('cria o webhook de teste do projeto padrão e mostra o segredo uma única vez', async () => {
    const response = await call(ana, 'POST', HOOKS, {
      mode: 'test',
      url: 'https://abc.supabase.co/functions/v1/zapet-webhook',
    });
    expect(response.status).toBe(201);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    created = (await response.json()) as EndpointBody;
    expect(created.id).toMatch(/^wh_[0-9A-Za-z]{22}$/);
    expect(created).toMatchObject({
      project_id: ana.defaultProjectId,
      mode: 'test',
      url: 'https://abc.supabase.co/functions/v1/zapet-webhook',
      status: 'active',
      pause_reason: null,
      paused_at: null,
      last_success_at: null,
    });
    const secret = String(created.secret);
    expect(secret).toMatch(/^whsec_[A-Za-z0-9_-]{43}$/);
    expect(created.secret_prefix).toBe(secret.slice(0, 10));

    const list = (await (await call(ana, 'GET', HOOKS)).json()) as { data: EndpointBody[] };
    expect(list.data.map((e) => e.id)).toEqual([created.id]);
    expect(list.data[0]).not.toHaveProperty('secret');
    const one = (await (await call(ana, 'GET', `${HOOKS}/${created.id}`)).json()) as EndpointBody;
    expect(one).not.toHaveProperty('secret');
    expect(JSON.stringify(one)).not.toContain(secret);

    // No banco, só o texto cifrado.
    const [row] = await db.withTenant(ana.tenantId, (tx) =>
      tx.query<{ secret_ciphertext: string }>(
        'SELECT secret_ciphertext FROM webhook_endpoints WHERE id = $1',
        [fromPublicId('wh', created.id)],
      ),
    );
    expect(row?.secret_ciphertext).toMatch(/^v1:/);
    expect(row?.secret_ciphertext).not.toContain(secret.slice(6));
  });

  it('um webhook por projeto e modo; o de produção é outro', async () => {
    const again = await call(ana, 'POST', HOOKS, {
      mode: 'test',
      url: 'https://outro.exemplo.com/hook',
    });
    const problem = await expectProblem(again, 422, 'validation_failed');
    expect(problem.detail).toContain(created.id);
    const live = await call(ana, 'POST', HOOKS, {
      mode: 'live',
      url: 'https://outro.exemplo.com/hook',
      project_id: ana.defaultProjectId,
    });
    expect(live.status).toBe(201);
    const filtered = (await (await call(ana, 'GET', `${HOOKS}?mode=live`)).json()) as {
      data: EndpointBody[];
    };
    expect(filtered.data.map((e) => e.mode)).toEqual(['live']);
  });

  it('recusa URL que não é https público, sem ecoar a URL', async () => {
    for (const url of [
      'http://exemplo.com/hook',
      'https://localhost/hook',
      'https://169.254.169.254/latest',
      'https://10.0.0.1/hook',
      'https://[::1]/x',
    ]) {
      const problem = await expectProblem(
        await call(bia, 'POST', HOOKS, { mode: 'test', url }),
        422,
        'validation_failed',
      );
      expect(problem.detail).not.toContain(url);
    }
    await expectProblem(
      await call(bia, 'POST', HOOKS, { mode: 'teste', url: 'https://exemplo.com' }),
      422,
      'validation_failed',
    );
  });

  it('troca URL, pausa e reativa', async () => {
    const path = `${HOOKS}/${created.id}`;
    const renamed = (await (
      await call(ana, 'PATCH', path, { url: 'https://novo.exemplo.com/hook' })
    ).json()) as EndpointBody;
    expect(renamed.url).toBe('https://novo.exemplo.com/hook');

    const paused = (await (
      await call(ana, 'PATCH', path, { status: 'paused' })
    ).json()) as EndpointBody;
    expect(paused).toMatchObject({ status: 'paused', pause_reason: 'manual' });
    expect(paused.paused_at).not.toBeNull();

    const resumed = (await (
      await call(ana, 'PATCH', path, { status: 'active' })
    ).json()) as EndpointBody;
    expect(resumed).toMatchObject({ status: 'active', pause_reason: null, paused_at: null });

    await expectProblem(await call(ana, 'PATCH', path, {}), 422, 'validation_failed');
    await expectProblem(
      await call(ana, 'PATCH', path, { url: 'http://inseguro.com' }),
      422,
      'validation_failed',
    );
  });

  it('troca o segredo: o novo aparece uma vez e o prefixo muda', async () => {
    const response = await call(ana, 'POST', `${HOOKS}/${created.id}/rotate-secret`);
    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    const rotated = (await response.json()) as EndpointBody;
    expect(rotated.secret).toMatch(/^whsec_/);
    expect(rotated.secret).not.toBe(created.secret);
    expect(rotated.secret_prefix).toBe(String(rotated.secret).slice(0, 10));
  });

  it('o tenant B não vê nem mexe no webhook do tenant A', async () => {
    const path = `${HOOKS}/${created.id}`;
    await expectProblem(await call(bia, 'GET', path), 404, 'not_found');
    await expectProblem(await call(bia, 'PATCH', path, { status: 'paused' }), 404, 'not_found');
    await expectProblem(await call(bia, 'POST', `${path}/rotate-secret`), 404, 'not_found');
    await expectProblem(await call(bia, 'DELETE', path), 404, 'not_found');
    const list = (await (await call(bia, 'GET', HOOKS)).json()) as { data: EndpointBody[] };
    expect(list.data).toEqual([]);
    // Projeto de outra conta: 404, como um projeto que não existe.
    await expectProblem(
      await call(bia, 'POST', HOOKS, {
        mode: 'test',
        url: 'https://bia.exemplo.com/hook',
        project_id: ana.defaultProjectId,
      }),
      404,
      'not_found',
    );
    await expectProblem(await call(bia, 'GET', `${HOOKS}/wh_nada`), 404, 'not_found');
  });

  it('sem sessão é 401 e mudança de fora do painel é recusada', async () => {
    await expectProblem(await request(HOOKS), 401, 'invalid_api_key');
    const foreign = await request(HOOKS, {
      method: 'POST',
      headers: {
        Cookie: ana.cookie,
        Origin: 'https://malicioso.exemplo.com',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ mode: 'test', url: 'https://x.exemplo.com' }),
    });
    await expectProblem(foreign, 400, 'invalid_request');
  });

  it('exclui', async () => {
    const path = `${HOOKS}/${created.id}`;
    const deleted = await call(ana, 'DELETE', path);
    expect(deleted.status).toBe(204);
    await expectProblem(await call(ana, 'GET', path), 404, 'not_found');
  });
});
