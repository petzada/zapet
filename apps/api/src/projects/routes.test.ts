// "Pronto quando" da F2-02: CRUD de projetos pelo painel e isolamento entre tenants. App inteiro
// (Hono + Better Auth de verdade) contra o Postgres local (PGlite): duas pessoas se cadastram por
// link mágico (e-mail e Turnstile falsos) e cada uma só alcança os projetos da própria conta.
import { PROBLEM_CONTENT_TYPE, type Problem } from '@zapet/contracts';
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
const PROJECTS = '/dashboard/projects';

interface ProjectBody {
  id: string;
  name: string;
  is_default: boolean;
  instance_count: number;
  created_at: string;
  updated_at: string;
}

interface Session {
  cookie: string;
  tenantId: string;
  defaultProjectId: string;
}

describe('projetos pelo painel (F2-02)', () => {
  let local: LocalDatabase;
  let env: Env;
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
    req.headers.set('cf-connecting-ip', `10.1.${Math.floor(ip / 250)}.${(ip % 250) + 1}`);
    return app.request(req, undefined, envOverride ?? env);
  };

  /** Requisição do painel: cookie de sessão e, quando muda dado, a origem do painel. */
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
      // Segredo gerado na hora: nada de valor fixo no repositório.
      BETTER_AUTH_SECRET: `${crypto.randomUUID()}${crypto.randomUUID()}`,
      BETTER_AUTH_URL: BASE,
      TURNSTILE_SECRET_KEY: TURNSTILE_TEST_SECRET_PASS,
    };
    ana = await signIn('ana@exemplo.test');
    bia = await signIn('bia@exemplo.test');
    expect(ana.tenantId).not.toBe(bia.tenantId);
  }, 60_000);

  afterAll(async () => {
    await local?.stop();
  });

  it('o seletor lista o projeto padrão criado no cadastro', async () => {
    const response = await call(ana, 'GET', PROJECTS);
    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    const body = (await response.json()) as { data: ProjectBody[]; has_more: boolean };
    expect(body.has_more).toBe(false);
    expect(body.data).toEqual([
      expect.objectContaining({
        id: ana.defaultProjectId,
        name: 'Projeto padrão',
        is_default: true,
        instance_count: 0,
      }),
    ]);
    expect(body.data[0]?.created_at).toMatch(/Z$/);
  });

  it('CRUD completo: cria, lê, renomeia e exclui', async () => {
    const created = await call(ana, 'POST', PROJECTS, { name: 'Clínica Sorriso' });
    expect(created.status).toBe(201);
    const project = (await created.json()) as ProjectBody;
    expect(project.id).toMatch(/^proj_[0-9A-Za-z]{22}$/);
    expect(project).toMatchObject({
      name: 'Clínica Sorriso',
      is_default: false,
      instance_count: 0,
    });

    const read = await call(ana, 'GET', `${PROJECTS}/${project.id}`);
    expect(read.status).toBe(200);
    expect(await read.json()).toEqual(project);

    const list = (await (await call(ana, 'GET', PROJECTS)).json()) as { data: ProjectBody[] };
    expect(list.data.map((p) => p.id)).toEqual([ana.defaultProjectId, project.id]);

    const renamed = await call(ana, 'PATCH', `${PROJECTS}/${project.id}`, { name: 'Loja Bella' });
    expect(renamed.status).toBe(200);
    expect(await renamed.json()).toMatchObject({ id: project.id, name: 'Loja Bella' });

    const deleted = await call(ana, 'DELETE', `${PROJECTS}/${project.id}`);
    expect(deleted.status).toBe(204);
    await expectProblem(await call(ana, 'GET', `${PROJECTS}/${project.id}`), 404, 'not_found');
  });

  it('erros de validação em problem+json', async () => {
    await expectProblem(await call(ana, 'POST', PROJECTS, { name: '' }), 422, 'validation_failed');
    await expectProblem(await call(ana, 'POST', PROJECTS, []), 400, 'invalid_request');
    await expectProblem(
      await call(ana, 'DELETE', `${PROJECTS}/${ana.defaultProjectId}`),
      422,
      'validation_failed',
    );
    await expectProblem(await call(ana, 'GET', `${PROJECTS}/nao-e-um-id`), 404, 'not_found');
    // O uuid interno no path não vale: só o id público `proj_...` (D-18).
    expect(ana.defaultProjectId).toMatch(/^proj_[0-9A-Za-z]{22}$/);
    const uuid = String(fromPublicId('proj', ana.defaultProjectId));
    const raw = await expectProblem(
      await call(ana, 'GET', `${PROJECTS}/${uuid}`),
      404,
      'not_found',
    );
    expect(raw.detail).not.toContain(uuid);
  });

  it('sem sessão é 401; mudança vinda de outra origem é recusada', async () => {
    await expectProblem(await request(PROJECTS), 401, 'invalid_api_key');
    const foreign = await request(PROJECTS, {
      method: 'POST',
      headers: {
        Cookie: ana.cookie,
        Origin: 'https://evil.example',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ name: 'CSRF' }),
    });
    await expectProblem(foreign, 400, 'invalid_request');
    const list = (await (await call(ana, 'GET', PROJECTS)).json()) as { data: ProjectBody[] };
    expect(list.data.map((p) => p.name)).not.toContain('CSRF');
  });

  it('sem login configurado, a rota não existe', async () => {
    await expectProblem(await request(PROJECTS, undefined, {}), 404, 'not_found');
  });

  describe('o tenant B não vê o tenant A', () => {
    it('Bia não lista, não lê, não renomeia e não exclui projeto da Ana', async () => {
      const created = await call(ana, 'POST', PROJECTS, { name: 'Só da Ana' });
      const secret = (await created.json()) as ProjectBody;

      const list = (await (await call(bia, 'GET', PROJECTS)).json()) as { data: ProjectBody[] };
      expect(list.data.map((p) => p.id)).toEqual([bia.defaultProjectId]);

      for (const id of [secret.id, ana.defaultProjectId]) {
        await expectProblem(await call(bia, 'GET', `${PROJECTS}/${id}`), 404, 'not_found');
        await expectProblem(
          await call(bia, 'PATCH', `${PROJECTS}/${id}`, { name: 'Invadido' }),
          404,
          'not_found',
        );
        await expectProblem(await call(bia, 'DELETE', `${PROJECTS}/${id}`), 404, 'not_found');
      }

      // A conta da Ana continua igual.
      const still = (await (
        await call(ana, 'GET', `${PROJECTS}/${secret.id}`)
      ).json()) as ProjectBody;
      expect(still.name).toBe('Só da Ana');
    });

    it('o mesmo nome pode existir nas duas contas', async () => {
      const a = await call(ana, 'POST', PROJECTS, { name: 'Cliente X' });
      const b = await call(bia, 'POST', PROJECTS, { name: 'Cliente X' });
      expect(a.status).toBe(201);
      expect(b.status).toBe(201);
    });
  });
});
