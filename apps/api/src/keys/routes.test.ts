// "Pronto quando" da F2-03: key revogada → 401; key de um projeto não alcança outro. App inteiro
// (Hono + Better Auth de verdade) contra o Postgres local (PGlite): duas pessoas se cadastram por
// link mágico (e-mail e Turnstile falsos), criam keys pelo painel e chamam uma rota de prova
// protegida pelo middleware Bearer.
import { PROBLEM_CONTENT_TYPE, type Problem } from '@zapet/contracts';
import { createDb, type Db } from '@zapet/db';
import { Hono } from 'hono';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { createMemoryMailer } from '../auth/mailer.js';
import { CURRENT_TERMS_VERSION } from '../auth/terms.js';
import { type LocalDatabase, startLocalDatabase } from '../auth/testing/harness.js';
import { fakeSiteverify } from '../auth/testing/siteverify.js';
import { TURNSTILE_TEST_SECRET_PASS, TURNSTILE_TEST_TOKEN } from '../auth/turnstile.js';
import type { Env } from '../env.js';
import { ApiError } from '../errors.js';
import { fromPublicId, toPublicId } from '../ids.js';
import { OPEN_SIGNUP_FLAGS } from '../invites/testing.js';
import { schema } from '../test/openapi.js';
import { type ApiKeyEnv, apiKeyAuth, assertSameProject } from './middleware.js';

const BASE = 'http://localhost:8787';
const KEYS = '/dashboard/keys';
const PROBE = '/v1/_probe';

interface KeyBody {
  id: string;
  project_id: string;
  mode: 'test' | 'live';
  name: string | null;
  prefix: string;
  status: 'active' | 'revoked';
  last_used_at: string | null;
  revoked_at: string | null;
  created_at: string;
  key?: string;
}

interface Session {
  cookie: string;
  tenantId: string;
  defaultProjectId: string;
}

/**
 * Rota de prova, só no teste: o que as rotas `/v1` das próximas fatias farão com a key. Lê uma
 * instância pelo id, filtrando por tenant e projeto da key; `whoami` mostra o que a key libera.
 */
function probeRoutes(): Hono<ApiKeyEnv> {
  const probe = new Hono<ApiKeyEnv>();
  probe.use(apiKeyAuth());
  probe.get('/whoami', (c) => {
    const auth = c.get('apiKey');
    return c.json({
      tenant_id: auth.tenantId,
      project_id: toPublicId('proj', auth.projectId),
      mode: auth.mode,
    });
  });
  probe.get('/instances/:id', async (c) => {
    const auth = c.get('apiKey');
    const id = c.req.param('id');
    const [row] = await c
      .get('db')
      .withTenant(auth.tenantId, (tx) =>
        tx.query<{ id: string; project_id: string }>(
          'SELECT id, project_id FROM instances WHERE tenant_id = $1 AND id = $2',
          [auth.tenantId, id],
        ),
      );
    if (!row) throw new ApiError('not_found', { detail: 'A instância não existe.' });
    assertSameProject(auth, String(row.project_id));
    return c.json({ id: row.id });
  });
  return probe;
}

describe('API keys pelo painel e middleware Bearer (F2-03)', () => {
  let local: LocalDatabase;
  let env: Env;
  let db: Db;
  const mailer = createMemoryMailer();
  const logs: unknown[] = [];
  const captured: unknown[] = [];
  const app = createApp({
    reporter: { bindRequest: () => {}, capture: (error, report) => captured.push(error, report) },
    logger: (line) => logs.push(line),
    auth: { mailer, fetch: fakeSiteverify(), signupFlags: OPEN_SIGNUP_FLAGS },
  });
  app.route(PROBE, probeRoutes());

  let ip = 0;
  const request = (path: string, init?: RequestInit, envOverride?: Env) => {
    const req = new Request(new URL(path, BASE), init);
    ip += 1;
    req.headers.set('cf-connecting-ip', `10.2.${Math.floor(ip / 250)}.${(ip % 250) + 1}`);
    return app.request(req, undefined, envOverride ?? env);
  };

  const call = (session: Session, method: string, path: string, body?: unknown) =>
    request(path, {
      method,
      headers: {
        Cookie: session.cookie,
        Origin: BASE,
        ...(body !== undefined && { 'Content-Type': 'application/json' }),
      },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });

  const bearer = (key: string, path: string) =>
    request(path, { headers: { Authorization: `Bearer ${key}` } });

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

  async function createKey(session: Session, body: Record<string, unknown>): Promise<KeyBody> {
    const response = await call(session, 'POST', KEYS, body);
    expect(response.status).toBe(201);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    return (await response.json()) as KeyBody;
  }

  async function createProject(session: Session, name: string): Promise<string> {
    const response = await call(session, 'POST', '/dashboard/projects', { name });
    expect(response.status).toBe(201);
    return ((await response.json()) as { id: string }).id;
  }

  /** Instância direto no banco: a rota de instâncias chega na F2-05. */
  async function addInstance(session: Session, projectPublicId: string): Promise<string> {
    const projectId = String(fromPublicId('proj', projectPublicId));
    const [row] = await db.withTenant(session.tenantId, (tx) =>
      tx.query<{ id: string }>(
        `INSERT INTO instances (tenant_id, project_id, mode, name)
         VALUES ($1, $2, 'test', 'Loja') RETURNING id`,
        [session.tenantId, projectId],
      ),
    );
    return String(row?.id);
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
      // Segredo gerado na hora: nada de valor fixo no repositório.
      BETTER_AUTH_SECRET: `${crypto.randomUUID()}${crypto.randomUUID()}`,
      BETTER_AUTH_URL: BASE,
      TURNSTILE_SECRET_KEY: TURNSTILE_TEST_SECRET_PASS,
    };
    db = createDb({ connectionString: local.url, max: 1 });
    ana = await signIn('ana@exemplo.test');
    bia = await signIn('bia@exemplo.test');
    expect(ana.tenantId).not.toBe(bia.tenantId);
  }, 60_000);

  afterAll(async () => {
    await db?.end();
    await local?.stop();
  });

  it('cria, mostra a key uma única vez e lista só com o prefixo', async () => {
    const created = await createKey(ana, { mode: 'test', name: 'Lovable' });
    expect(created.id).toMatch(/^key_[0-9A-Za-z]{22}$/);
    expect(created).toMatchObject({
      project_id: ana.defaultProjectId,
      mode: 'test',
      name: 'Lovable',
      status: 'active',
      last_used_at: null,
      revoked_at: null,
    });
    const secret = String(created.key);
    expect(secret).toMatch(/^zp_test_[0-9A-Za-z]{32}$/);
    expect(created.prefix).toBe(secret.slice(0, 12));

    const list = await call(ana, 'GET', KEYS);
    expect(list.status).toBe(200);
    expect(list.headers.get('Cache-Control')).toBe('no-store');
    const listText = await list.text();
    expect(listText).not.toContain(secret);
    expect(listText).not.toContain('hash');
    const body = JSON.parse(listText) as { data: KeyBody[]; has_more: boolean };
    const { key: _shownOnce, ...withoutSecret } = created;
    expect(body.data).toContainEqual(withoutSecret);
    expect(body.data.every((k) => k.key === undefined)).toBe(true);

    const read = await call(ana, 'GET', `${KEYS}/${created.id}`);
    expect(await read.json()).toEqual(withoutSecret);
  });

  it('a key autentica: resolve tenant, projeto e modo; grava o último uso', async () => {
    const created = await createKey(ana, { mode: 'live' });
    const response = await bearer(String(created.key), `${PROBE}/whoami`);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      tenant_id: ana.tenantId,
      project_id: ana.defaultProjectId,
      mode: 'live',
    });
    const read = (await (await call(ana, 'GET', `${KEYS}/${created.id}`)).json()) as KeyBody;
    expect(read.last_used_at).toMatch(/Z$/);
  });

  it('key ausente, malformada ou desconhecida: 401 invalid_api_key', async () => {
    await expectProblem(await request(`${PROBE}/whoami`), 401, 'invalid_api_key');
    await expectProblem(await bearer('zp_test_curta', `${PROBE}/whoami`), 401, 'invalid_api_key');
    await expectProblem(
      await bearer(`zp_live_${'A'.repeat(32)}`, `${PROBE}/whoami`),
      401,
      'invalid_api_key',
    );
    const created = await createKey(ana, { mode: 'test' });
    const basic = await request(`${PROBE}/whoami`, {
      headers: { Authorization: `Basic ${String(created.key)}` },
    });
    await expectProblem(basic, 401, 'invalid_api_key');
    // O mesmo segredo com o modo trocado não é a mesma key.
    const swapped = String(created.key).replace('zp_test_', 'zp_live_');
    await expectProblem(await bearer(swapped, `${PROBE}/whoami`), 401, 'invalid_api_key');
  });

  it('Pronto quando: key revogada → 401', async () => {
    const created = await createKey(ana, { mode: 'test' });
    const secret = String(created.key);
    expect((await bearer(secret, `${PROBE}/whoami`)).status).toBe(200);

    const revoked = await call(ana, 'POST', `${KEYS}/${created.id}/revoke`);
    expect(revoked.status).toBe(200);
    expect(await revoked.json()).toMatchObject({ id: created.id, status: 'revoked' });

    const problem = await expectProblem(
      await bearer(secret, `${PROBE}/whoami`),
      401,
      'invalid_api_key',
    );
    expect(problem.detail).not.toContain(secret);
    // Sem oráculo: revogada, desconhecida e ausente respondem igual (fora o request_id).
    const unknown = await expectProblem(
      await bearer(`zp_test_${'B'.repeat(32)}`, `${PROBE}/whoami`),
      401,
      'invalid_api_key',
    );
    const absent = await expectProblem(await request(`${PROBE}/whoami`), 401, 'invalid_api_key');
    const comparable = (p: Problem) => ({
      type: p.type,
      title: p.title,
      detail: p.detail,
      hint: p.hint,
    });
    expect(comparable(unknown)).toEqual(comparable(problem));
    expect(comparable(absent)).toEqual(comparable(problem));
    // Revogar de novo não muda nada.
    expect((await call(ana, 'POST', `${KEYS}/${created.id}/revoke`)).status).toBe(200);
  });

  it('Pronto quando: key de um projeto não alcança outro', async () => {
    const clinica = await createProject(ana, 'Clínica Sorriso');
    const loja = await createProject(ana, 'Loja Bella');
    const keyClinica = String((await createKey(ana, { mode: 'test', project_id: clinica })).key);
    const instClinica = await addInstance(ana, clinica);
    const instLoja = await addInstance(ana, loja);

    expect((await bearer(keyClinica, `${PROBE}/instances/${instClinica}`)).status).toBe(200);
    const other = await expectProblem(
      await bearer(keyClinica, `${PROBE}/instances/${instLoja}`),
      404,
      'not_found',
    );
    expect(other.detail).not.toContain(instLoja);

    const whoami = (await (await bearer(keyClinica, `${PROBE}/whoami`)).json()) as {
      project_id: string;
    };
    expect(whoami.project_id).toBe(clinica);
  });

  it('a key em claro nunca vai para log nem Sentry', async () => {
    const created = await createKey(ana, { mode: 'test' });
    const secret = String(created.key);
    await bearer(secret, `${PROBE}/whoami`);
    await call(ana, 'POST', `${KEYS}/${created.id}/revoke`);
    await bearer(secret, `${PROBE}/whoami`);
    const dump = JSON.stringify([logs, captured.map(String), captured]);
    expect(dump).not.toContain(secret);
    expect(dump).not.toContain(secret.slice(12));
  });

  it('erros do painel em problem+json', async () => {
    await expectProblem(await call(ana, 'POST', KEYS, { mode: 'prod' }), 422, 'validation_failed');
    await expectProblem(await call(ana, 'POST', KEYS, []), 400, 'invalid_request');
    await expectProblem(
      await call(ana, 'POST', KEYS, { mode: 'test', project_id: 'proj_x' }),
      404,
      'not_found',
    );
    await expectProblem(await call(ana, 'GET', `${KEYS}?mode=prod`), 422, 'validation_failed');
    await expectProblem(await call(ana, 'GET', `${KEYS}/nao-e-um-id`), 404, 'not_found');
    // O id de um projeto não serve como id de key (D-18).
    await expectProblem(
      await call(ana, 'GET', `${KEYS}/${ana.defaultProjectId}`),
      404,
      'not_found',
    );
  });

  it('sem sessão é 401; criação vinda de outra origem é recusada', async () => {
    await expectProblem(await request(KEYS), 401, 'invalid_api_key');
    const foreign = await request(KEYS, {
      method: 'POST',
      headers: {
        Cookie: ana.cookie,
        Origin: 'https://evil.example',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ mode: 'live', name: 'CSRF' }),
    });
    await expectProblem(foreign, 400, 'invalid_request');
    const list = (await (await call(ana, 'GET', KEYS)).json()) as { data: KeyBody[] };
    expect(list.data.map((k) => k.name)).not.toContain('CSRF');
  });

  it('uma key não gerencia keys: o painel exige a sessão', async () => {
    const created = await createKey(ana, { mode: 'test' });
    await expectProblem(await bearer(String(created.key), KEYS), 401, 'invalid_api_key');
  });

  it('sem login configurado, a rota do painel não existe', async () => {
    await expectProblem(await request(KEYS, undefined, {}), 404, 'not_found');
  });

  describe('o tenant B não vê o tenant A', () => {
    it('Bia não lista, não lê e não revoga key da Ana', async () => {
      const created = await createKey(ana, { mode: 'live', name: 'Só da Ana' });
      const secret = String(created.key);

      const list = (await (await call(bia, 'GET', KEYS)).json()) as { data: KeyBody[] };
      expect(list.data.map((k) => k.id)).not.toContain(created.id);
      await expectProblem(await call(bia, 'GET', `${KEYS}/${created.id}`), 404, 'not_found');
      await expectProblem(
        await call(bia, 'POST', `${KEYS}/${created.id}/revoke`),
        404,
        'not_found',
      );
      await expectProblem(
        await call(bia, 'POST', KEYS, { mode: 'test', project_id: ana.defaultProjectId }),
        404,
        'not_found',
      );
      await expectProblem(
        await call(bia, 'GET', `${KEYS}?project_id=${ana.defaultProjectId}`),
        404,
        'not_found',
      );
      // A key da Ana continua valendo.
      expect((await bearer(secret, `${PROBE}/whoami`)).status).toBe(200);
    });

    it('a key da Bia não alcança instância da Ana', async () => {
      const instAna = await addInstance(ana, ana.defaultProjectId);
      const keyBia = String((await createKey(bia, { mode: 'test' })).key);
      await expectProblem(await bearer(keyBia, `${PROBE}/instances/${instAna}`), 404, 'not_found');
    });
  });
});
