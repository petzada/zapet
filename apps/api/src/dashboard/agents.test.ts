// Rotas `/dashboard/agents` (F8-08): app inteiro (Hono + Better Auth de verdade) contra o Postgres
// local (PGlite), sem fornecedor (o agente é criado numa instância de teste, que nasce conectada).
// Duas contas se cadastram por link mágico; as regras do degrau são as da `/v1/agents` (F8-03).
import {
  type DashboardAgent,
  type DashboardAgentList,
  type DashboardInstance,
  isDashboardAgent,
  isDashboardAgentsSummaryBody,
  PROBLEM_CONTENT_TYPE,
  type Problem,
} from '@zapet/contracts';
import { changePlan, createDb, createSubscription, type Db } from '@zapet/db';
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
const PATH = '/dashboard/agents';
/** 12/12/2026, 10h em São Paulo: o mês da franquia é dezembro. */
const NOW = new Date('2026-12-12T13:00:00Z');

interface Session {
  cookie: string;
  tenantId: string;
  projectId: string;
}

describe('Agentes pelo painel (F8-08)', () => {
  let local: LocalDatabase;
  let env: Env;
  let db: Db;
  const mailer = createMemoryMailer();
  const app = createApp({
    reporter: { bindRequest: () => {}, capture: () => {} },
    logger: () => {},
    auth: { mailer, fetch: fakeSiteverify(), signupFlags: OPEN_SIGNUP_FLAGS },
    agents: { now: () => NOW },
  });

  let ip = 0;
  const request = (path: string, init?: RequestInit) => {
    const req = new Request(new URL(path, BASE), init);
    ip += 1;
    req.headers.set('cf-connecting-ip', `10.8.${Math.floor(ip / 250)}.${(ip % 250) + 1}`);
    return app.request(req, undefined, env);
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
      projectId: body.account.default_project_id,
    };
  }

  async function expectProblem(response: Response, status: number, code: string) {
    expect(response.status).toBe(status);
    expect(response.headers.get('Content-Type')).toBe(PROBLEM_CONTENT_TYPE);
    const body = (await response.json()) as Problem;
    expect(body.code).toBe(code);
    return body;
  }

  /** Confere o agente contra o schema público, sem os campos do painel. */
  function expectAgent(body: DashboardAgent) {
    expect(isDashboardAgent(body)).toBe(true);
    const { instance, clients_served, paused_handoff, paused_phone, ...publicBody } = body;
    expect([clients_served, paused_handoff, paused_phone].every(Number.isInteger)).toBe(true);
    expect(instance === null || typeof instance.id === 'string').toBe(true);
    const validate = schema('Agent');
    expect(validate(publicBody), JSON.stringify(validate.errors)).toBe(true);
  }

  async function testInstance(session: Session, name: string): Promise<DashboardInstance> {
    const created = await call(session, 'POST', '/dashboard/instances', {
      project_id: session.projectId,
      mode: 'test',
      name,
    });
    expect(created.status).toBe(201);
    return (await created.json()) as DashboardInstance;
  }

  const createAgent = (session: Session, instanceId: string, template = 'support') =>
    call(session, 'POST', PATH, {
      project_id: session.projectId,
      mode: 'test',
      instance_id: instanceId,
      template,
    });

  let ana: Session;
  let bia: Session;

  beforeAll(async () => {
    local = await startLocalDatabase();
    env = {
      DATABASE_URL: local.url,
      BETTER_AUTH_SECRET: `${crypto.randomUUID()}${crypto.randomUUID()}`,
      BETTER_AUTH_URL: BASE,
      AUTH_TRUSTED_ORIGINS: BASE,
      TURNSTILE_SECRET_KEY: TURNSTILE_TEST_SECRET_PASS,
    };
    db = createDb({ connectionString: local.url, max: 1 });
    ana = await signIn('ana@agentes.test');
    bia = await signIn('bia@agentes.test');
  }, 60_000);

  afterAll(async () => {
    await db?.end();
    await local?.stop();
  });

  it('sem sessão: 401', async () => {
    await expectProblem(await request(`${PATH}/summary`), 401, 'invalid_api_key');
  });

  it('sem plano: resumo sem franquia e criar responde 402 com o plano que libera', async () => {
    const summary = await (await call(bia, 'GET', `${PATH}/summary`)).json();
    expect(isDashboardAgentsSummaryBody(summary)).toBe(true);
    expect(summary).toEqual({ plan: null, usage: null });
    const instance = await testInstance(bia, 'Teste da Bia');
    const problem = await expectProblem(
      await createAgent(bia, instance.id),
      402,
      'plan_upgrade_required',
    );
    expect(problem.hint).toContain('Agentes');
  });

  it('cria pelo modelo, lista com o número, liga, desliga e exclui', async () => {
    await createSubscription(db, ana.tenantId, { plan: 'agents_3' });
    const instance = await testInstance(ana, 'Recepção (teste)');

    const created = await createAgent(ana, instance.id);
    expect(created.status).toBe(201);
    const agent = (await created.json()) as DashboardAgent;
    expectAgent(agent);
    expect(agent).toMatchObject({
      status: 'draft',
      template: 'support',
      name: 'Atendimento e dúvidas',
      tools: ['knowledge_base', 'handoff'],
      clients_served: 0,
      instance: { id: instance.id, name: 'Recepção (teste)', status: 'connected' },
    });
    expect(agent.instance?.phone).toMatch(/^\+/);

    const listed = (await (
      await call(ana, 'GET', `${PATH}?project_id=${ana.projectId}&mode=test`)
    ).json()) as DashboardAgentList;
    expect(listed.data.map((a) => a.id)).toEqual([agent.id]);

    const on = await call(ana, 'PATCH', `${PATH}/${agent.id}`, {
      enabled: true,
      name: 'Recepção',
    });
    expect(((await on.json()) as DashboardAgent).status).toBe('enabled');
    const off = await call(ana, 'PATCH', `${PATH}/${agent.id}`, { enabled: false });
    expect(((await off.json()) as DashboardAgent).status).toBe('disabled');

    const got = (await (await call(ana, 'GET', `${PATH}/${agent.id}`)).json()) as DashboardAgent;
    expect(got.name).toBe('Recepção');

    expect((await call(ana, 'DELETE', `${PATH}/${agent.id}`)).status).toBe(204);
    await expectProblem(await call(ana, 'GET', `${PATH}/${agent.id}`), 404, 'not_found');
  });

  it('franquia do mês: lê clientes atendidos de `agent_usage_monthly` e diz quando volta', async () => {
    await db.withTenant(ana.tenantId, (tx) =>
      tx.query(
        `INSERT INTO agent_usage_monthly (tenant_id, month, clients_served) VALUES ($1, '2026-12-01', 2412)
         ON CONFLICT (tenant_id, month) DO UPDATE SET clients_served = 2412`,
        [ana.tenantId],
      ),
    );
    const summary = await (await call(ana, 'GET', `${PATH}/summary`)).json();
    expect(isDashboardAgentsSummaryBody(summary)).toBe(true);
    expect(summary).toEqual({
      plan: { id: 'agents_3', name: 'Agentes 3' },
      usage: {
        served: 2412,
        included: 3000,
        hard_limit: 3600,
        state: 'warning',
        percent: 80,
        period_start: '2026-12-01T03:00:00.000Z',
        resets_at: '2027-01-01T03:00:00.000Z',
      },
    });
  });

  it('ferramenta fora do degrau: 402 pelo mesmo store da API', async () => {
    await changePlan(db, ana.tenantId, { plan: 'agents_1' });
    const instance = await testInstance(ana, 'Agenda (teste)');
    const problem = await expectProblem(
      await createAgent(ana, instance.id, 'scheduling'),
      402,
      'plan_upgrade_required',
    );
    expect(problem.hint).toContain('Agentes 3');
    await changePlan(db, ana.tenantId, { plan: 'agents_3' });
  });

  it('tenant B não vê nem mexe no agente de A', async () => {
    const instance = await testInstance(ana, 'Só da Ana');
    const agent = (await (await createAgent(ana, instance.id)).json()) as DashboardAgent;
    await expectProblem(await call(bia, 'GET', `${PATH}/${agent.id}`), 404, 'not_found');
    await expectProblem(
      await call(bia, 'PATCH', `${PATH}/${agent.id}`, { enabled: true }),
      404,
      'not_found',
    );
    await expectProblem(await call(bia, 'DELETE', `${PATH}/${agent.id}`), 404, 'not_found');
    // Projeto de outra conta na lista: 404, sem dizer se existe.
    await expectProblem(
      await call(bia, 'GET', `${PATH}?project_id=${ana.projectId}&mode=test`),
      404,
      'not_found',
    );
    // Criar no projeto de A, ou no próprio projeto com o número de A: 404, nada criado.
    await expectProblem(
      await call(bia, 'POST', PATH, {
        project_id: ana.projectId,
        mode: 'test',
        instance_id: instance.id,
        template: 'support',
      }),
      404,
      'not_found',
    );
    await createSubscription(db, bia.tenantId, { plan: 'agents_3' });
    await expectProblem(await createAgent(bia, instance.id), 404, 'not_found');
    const own = (await (
      await call(bia, 'GET', `${PATH}?project_id=${bia.projectId}&mode=test`)
    ).json()) as DashboardAgentList;
    expect(own.data).toHaveLength(0);
    expect(fromPublicId('agt', agent.id)).toBeTruthy();
  });

  it('escrita de outra origem: recusa', async () => {
    const response = await request(PATH, {
      method: 'POST',
      headers: {
        Cookie: ana.cookie,
        Origin: 'https://outro.site',
        'Content-Type': 'application/json',
      },
      body: '{}',
    });
    await expectProblem(response, 400, 'invalid_request');
  });
});
