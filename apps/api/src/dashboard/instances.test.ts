// Rotas `/dashboard/instances` (F2-24 no teste, F3-20 em produção): app inteiro (Hono + Better
// Auth de verdade) contra o Postgres local (PGlite), com o `FakeProvider` no lugar do fornecedor
// de produção (PLANO §1.2 regras 2 e 9). Duas contas se cadastram por link mágico.
import {
  type DashboardInstance,
  type DashboardInstanceConnectBody,
  type DashboardInstanceList,
  isDashboardInstancesSummaryBody,
  isInstanceSettingsBody,
  PROBLEM_CONTENT_TYPE,
  type Problem,
} from '@zapet/contracts';
import { createDb, createSubscription, type Db } from '@zapet/db';
import { delegateOperations, FakeProvider, type Provider } from '@zapet/provider';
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
const PATH = '/dashboard/instances';
const PHONE = '+5511988887777';

interface Session {
  cookie: string;
  tenantId: string;
  projectId: string;
}

describe('Instâncias pelo painel (F3-20)', () => {
  let local: LocalDatabase;
  let env: Env & { INTERNAL_TENANT_IDS?: string };
  let db: Db;
  const mailer = createMemoryMailer();
  const fake = new FakeProvider();
  /** O fake com refs no formato do fornecedor real (`zp_...`, o `CHECK` da coluna). */
  const raw = (ref: string) => ref.replace(/^zp_/, '');
  const provider = {
    name: 'fake',
    create: async () => {
      const created = await fake.create();
      return { ...created, ref: `zp_${created.ref}` };
    },
    connect: (ref: string, options?: { phone?: string }) => fake.connect(raw(ref), options),
    qr: (ref: string) => fake.qr(raw(ref)),
    status: (ref: string) => fake.status(raw(ref)),
    send: (ref: string, message: Parameters<FakeProvider['send']>[1]) =>
      fake.send(raw(ref), message),
    disconnect: (ref: string) => fake.disconnect(raw(ref)),
    delete: (ref: string) => fake.delete(raw(ref)),
    ...delegateOperations(fake, raw),
  } satisfies Provider;
  const app = createApp({
    reporter: { bindRequest: () => {}, capture: () => {} },
    logger: () => {},
    auth: { mailer, fetch: fakeSiteverify(), signupFlags: OPEN_SIGNUP_FLAGS },
    instances: { live: () => provider },
  });

  let ip = 0;
  const request = (path: string, init?: RequestInit) => {
    const req = new Request(new URL(path, BASE), init);
    ip += 1;
    req.headers.set('cf-connecting-ip', `10.7.${Math.floor(ip / 250)}.${(ip % 250) + 1}`);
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
    const validate = schema('Problem');
    expect(validate(body), JSON.stringify(validate.errors)).toBe(true);
    expect(body.code).toBe(code);
    return body;
  }

  /** Confere a instância contra o schema público, sem o campo do painel. */
  function expectInstance(body: DashboardInstance) {
    const { down_since: downSince, ...publicBody } = body;
    expect(downSince === null || typeof downSince === 'string').toBe(true);
    const validate = schema('Instance');
    expect(validate(publicBody), JSON.stringify(validate.errors)).toBe(true);
  }

  const create = (session: Session, mode: 'test' | 'live', name: string) =>
    call(session, 'POST', PATH, { project_id: session.projectId, mode, name });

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
    ana = await signIn('ana@exemplo.test');
    bia = await signIn('bia@exemplo.test');
    env = { ...env, INTERNAL_TENANT_IDS: `${ana.tenantId}, ${bia.tenantId}` };
  }, 60_000);

  afterAll(async () => {
    await db?.end();
    await local?.stop();
  });

  it('sem sessão: 401', async () => {
    const response = await request(`${PATH}/summary`);
    await expectProblem(response, 401, 'invalid_api_key');
  });

  it('cria, lista, renomeia e exclui a instância de teste', async () => {
    const created = await create(ana, 'test', 'Bot de Pedidos (teste)');
    expect(created.status).toBe(201);
    const instance = (await created.json()) as DashboardInstance;
    expectInstance(instance);
    expect(instance).toMatchObject({ mode: 'test', status: 'connected', down_since: null });

    const listed = await call(ana, 'GET', `${PATH}?project_id=${ana.projectId}&mode=test`);
    const list = (await listed.json()) as DashboardInstanceList;
    expect(list.data.map((item) => item.id)).toEqual([instance.id]);

    const renamed = await call(ana, 'PATCH', `${PATH}/${instance.id}`, { name: 'Pedidos' });
    expect(((await renamed.json()) as DashboardInstance).name).toBe('Pedidos');

    const removed = await call(ana, 'DELETE', `${PATH}/${instance.id}`);
    expect(removed.status).toBe(204);
  });

  it('sem plano, o resumo diz `no_plan` e produção recusa com 402', async () => {
    const response = await call(bia, 'GET', `${PATH}/summary`);
    const body = await response.json();
    expect(isDashboardInstancesSummaryBody(body)).toBe(true);
    expect(body).toMatchObject({ plan: null, next: 'no_plan', tenant_status: 'active' });
    await expectProblem(await create(bia, 'live', 'Loja'), 402, 'payment_required');
  });

  it('produção dentro da franquia: cria, conecta por QR e código, desconecta', async () => {
    await createSubscription(db, ana.tenantId, { plan: 'api', quantity: 1, retentionDays: 30 });
    const summary = await (await call(ana, 'GET', `${PATH}/summary`)).json();
    expect(summary).toMatchObject({
      plan: { id: 'api', name: 'API', included: 1, extras: 0, extras_limit: 5, retention_days: 30 },
      live_instances: 0,
      next: 'included',
    });

    const created = await create(ana, 'live', 'Atendimento Loja Centro');
    expect(created.status).toBe(201);
    const instance = (await created.json()) as DashboardInstance;
    expectInstance(instance);
    expect(instance).toMatchObject({ mode: 'live', status: 'created', connected_phone: null });

    const connected = await call(ana, 'POST', `${PATH}/${instance.id}/connect`, { phone: PHONE });
    const connect = (await connected.json()) as DashboardInstanceConnectBody;
    expect(connect.qr_code).toMatch(/^data:image\/png;base64,/);
    expect(connect.pairing_code).toBeTruthy();
    expect(connect.instance.status).toBe('connecting');

    const ref = fake.refs().at(-1) ?? '';
    fake.simulateScan(ref, PHONE);
    const qr = (await (await call(ana, 'GET', `${PATH}/${instance.id}/qr`)).json()) as {
      instance: DashboardInstance;
      qr_code: string | null;
    };
    expect(qr.qr_code).toBeNull();
    expect(qr.instance).toMatchObject({ status: 'connected', connected_phone: PHONE });

    const listed = (await (
      await call(ana, 'GET', `${PATH}?project_id=${ana.projectId}&mode=live`)
    ).json()) as DashboardInstanceList;
    expect(listed.data.map((item) => item.id)).toEqual([instance.id]);

    // Trocar de número (D-34): desconectar mantém a instância e a vaga.
    const off = await call(ana, 'POST', `${PATH}/${instance.id}/disconnect`);
    expect(((await off.json()) as DashboardInstance).status).toBe('disconnected');

    // A franquia de 1 está em uso: o próximo precisa de extra, pago antes (D-86), fora daqui.
    const next = await (await call(ana, 'GET', `${PATH}/summary`)).json();
    expect(next).toMatchObject({ live_instances: 1, next: 'extra_required' });
    const above = await expectProblem(await create(ana, 'live', 'Outra'), 402, 'quota_exceeded');
    expect(above.hint).toContain('R$ 37,00');

    // Excluir produção ainda é recusado (sem migration para os 7 dias): a lista de excluídas é vazia.
    await expectProblem(
      await call(ana, 'DELETE', `${PATH}/${instance.id}`),
      422,
      'validation_failed',
    );
    const deleted = await (await call(ana, 'GET', `${PATH}/deleted`)).json();
    expect(deleted).toEqual({ data: [], has_more: false });
  });

  it('a queda aberta pelo Cron sai em `down_since`', async () => {
    const listed = (await (
      await call(ana, 'GET', `${PATH}?project_id=${ana.projectId}&mode=live`)
    ).json()) as DashboardInstanceList;
    const id = listed.data[0]?.id ?? '';
    await db.withTenant(ana.tenantId, (tx) =>
      tx.query(
        `UPDATE instances SET down_since = '2026-12-12T17:30:00Z', down_phone = $3
          WHERE tenant_id = $1 AND id = $2`,
        [ana.tenantId, fromPublicId('inst', id), PHONE],
      ),
    );
    const again = (await (
      await call(ana, 'GET', `${PATH}?project_id=${ana.projectId}&mode=live`)
    ).json()) as DashboardInstanceList;
    expect(again.data[0]?.down_since).toBe('2026-12-12T17:30:00.000Z');
  });

  it('configurações: guarda pelo prazo da conta e desliga para só relay (F3-08)', async () => {
    const listed = (await (
      await call(ana, 'GET', `${PATH}?project_id=${ana.projectId}&mode=live`)
    ).json()) as DashboardInstanceList;
    const id = listed.data[0]?.id ?? '';
    const read = await (await call(ana, 'GET', `${PATH}/${id}/settings`)).json();
    expect(isInstanceSettingsBody(read)).toBe(true);
    expect(read).toEqual({ store_conversations: true, retention_days: 30 });

    const off = await call(ana, 'PATCH', `${PATH}/${id}/settings`, { store_conversations: false });
    expect(await off.json()).toEqual({ store_conversations: false, retention_days: 30 });
    const [row] = await db.withTenant(ana.tenantId, (tx) =>
      tx.query<{ inbox_enabled: boolean }>(
        'SELECT inbox_enabled FROM instances WHERE tenant_id = $1 AND id = $2',
        [ana.tenantId, fromPublicId('inst', id)],
      ),
    );
    expect(row?.inbox_enabled).toBe(false);

    const on = await call(ana, 'PATCH', `${PATH}/${id}/settings`, { store_conversations: true });
    expect(await on.json()).toEqual({ store_conversations: true, retention_days: 30 });
    await expectProblem(
      await call(ana, 'PATCH', `${PATH}/${id}/settings`, { store_conversations: 'não' }),
      422,
      'validation_failed',
    );
    await expectProblem(
      await call(bia, 'PATCH', `${PATH}/${id}/settings`, { store_conversations: false }),
      404,
      'not_found',
    );
  });

  it('suspensa: o resumo diz e produção não conecta', async () => {
    const listed = (await (
      await call(ana, 'GET', `${PATH}?project_id=${ana.projectId}&mode=live`)
    ).json()) as DashboardInstanceList;
    const id = listed.data[0]?.id ?? '';
    await db.withTenant(ana.tenantId, (tx) =>
      tx.query(`UPDATE tenants SET status = 'suspended' WHERE id = $1`, [ana.tenantId]),
    );
    try {
      const summary = await (await call(ana, 'GET', `${PATH}/summary`)).json();
      expect(summary).toMatchObject({ tenant_status: 'suspended', suspension_reason: 'payment' });
      await expectProblem(
        await call(ana, 'POST', `${PATH}/${id}/connect`),
        403,
        'account_suspended',
      );
    } finally {
      await db.withTenant(ana.tenantId, (tx) =>
        tx.query(`UPDATE tenants SET status = 'active' WHERE id = $1`, [ana.tenantId]),
      );
    }
    const active = await (await call(ana, 'GET', `${PATH}/summary`)).json();
    expect(active).toMatchObject({ tenant_status: 'active', suspension_reason: null });
  });

  it('suspensa pelo kill-switch: o motivo é segurança, só para a conta pausada', async () => {
    await db.withTenant(ana.tenantId, async (tx) => {
      await tx.query(`UPDATE tenants SET status = 'suspended' WHERE id = $1`, [ana.tenantId]);
      await tx.query(
        `INSERT INTO abuse_pauses (tenant_id, signal, observed, threshold, window_seconds)
         VALUES ($1, 'new_number', 151, 150, 86400)`,
        [ana.tenantId],
      );
    });
    try {
      const summary = await (await call(ana, 'GET', `${PATH}/summary`)).json();
      expect(summary).toMatchObject({ tenant_status: 'suspended', suspension_reason: 'abuse' });
      const other = await (await call(bia, 'GET', `${PATH}/summary`)).json();
      expect(other).toMatchObject({ tenant_status: 'active', suspension_reason: null });
    } finally {
      await db.withTenant(ana.tenantId, async (tx) => {
        await tx.query(
          `UPDATE abuse_pauses SET resumed_at = now(), resumed_by = 'teste' WHERE tenant_id = $1`,
          [ana.tenantId],
        );
        await tx.query(`UPDATE tenants SET status = 'active' WHERE id = $1`, [ana.tenantId]);
      });
    }
  });

  it('o tenant B não vê nem mexe nas instâncias do tenant A', async () => {
    const listed = (await (
      await call(ana, 'GET', `${PATH}?project_id=${ana.projectId}&mode=live`)
    ).json()) as DashboardInstanceList;
    const id = listed.data[0]?.id ?? '';
    await expectProblem(
      await call(bia, 'GET', `${PATH}?project_id=${ana.projectId}&mode=live`),
      404,
      'not_found',
    );
    await expectProblem(await call(bia, 'GET', `${PATH}/${id}/qr`), 404, 'not_found');
    await expectProblem(
      await call(bia, 'PATCH', `${PATH}/${id}`, { name: 'Invadida' }),
      404,
      'not_found',
    );
    await expectProblem(await call(bia, 'POST', `${PATH}/${id}/disconnect`), 404, 'not_found');
    await expectProblem(await call(bia, 'GET', `${PATH}/${id}/settings`), 404, 'not_found');
    await expectProblem(await call(bia, 'POST', `${PATH}/${id}/restore`), 404, 'not_found');
  });

  it('muda dado só vindo da origem do painel', async () => {
    const response = await request(PATH, {
      method: 'POST',
      headers: { Cookie: ana.cookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ project_id: ana.projectId, mode: 'test', name: 'x' }),
    });
    await expectProblem(response, 400, 'invalid_request');
  });
});
