// "Pronto quando" da F2-13: a consulta de funil devolve os tempos de um cadastro de teste. App
// inteiro (Hono + Better Auth de verdade) contra o Postgres local (PGlite): a pessoa se cadastra
// por link mágico, cria uma instância de teste e manda a 1ª mensagem pela API; o funil mostra cada
// passo com a data e o tempo desde o cadastro. Sandbox atrás de um `DurableObjectNamespace` falso.
import { createDb, type Db, openSql } from '@zapet/db';
import type postgres from 'postgres';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { createMemoryMailer } from '../auth/mailer.js';
import { CURRENT_TERMS_VERSION } from '../auth/terms.js';
import { type LocalDatabase, startLocalDatabase } from '../auth/testing/harness.js';
import { fakeSiteverify } from '../auth/testing/siteverify.js';
import { TURNSTILE_TEST_SECRET_PASS, TURNSTILE_TEST_TOKEN } from '../auth/turnstile.js';
import type { Env } from '../env.js';
import { fromPublicId } from '../ids.js';
import { OPEN_SIGNUP_FLAGS } from '../invites/testing.js';
import type { LogEntry } from '../log.js';
import type { SandboxNamespace } from '../sandbox/client.js';
import { MemorySandboxStorage, SandboxEngine } from '../sandbox/engine.js';
import { handleSandboxRequest } from '../sandbox/protocol.js';
import {
  FIRST_MESSAGE_TARGET_SECONDS,
  funnelSummary,
  inicioProgress,
  loadFunnel,
  recordFunnelStep,
} from './funnel.js';
import { forgetTrackedFunnel, type TrackContext, trackFunnel } from './track.js';

const BASE = 'http://localhost:8787';

interface Session {
  cookie: string;
  tenantId: string;
  projectId: string;
}

/** `DurableObjectNamespace` falso: um engine do sandbox por nome de DO. */
function fakeSandbox(): SandboxNamespace {
  const objects = new Map<string, SandboxEngine>();
  return {
    idFromName: (name: string) => name,
    get: (id: never) => {
      const name = id as unknown as string;
      let engine = objects.get(name);
      if (!engine) {
        engine = new SandboxEngine(new MemorySandboxStorage());
        objects.set(name, engine);
      }
      const current = engine;
      return { fetch: (request: Request) => handleSandboxRequest(current, request) };
    },
  };
}

describe('funil instrumentado (F2-13)', () => {
  let local: LocalDatabase;
  let env: Env;
  let db: Db;
  let sql: postgres.Sql;
  const mailer = createMemoryMailer();
  const logs: LogEntry[] = [];
  const app = createApp({
    reporter: { bindRequest: () => {}, capture: () => {} },
    logger: (entry) => logs.push(entry),
    auth: { mailer, fetch: fakeSiteverify(), signupFlags: OPEN_SIGNUP_FLAGS },
  });

  let ip = 0;
  const request = (path: string, init?: RequestInit) => {
    const req = new Request(new URL(path, BASE), init);
    ip += 1;
    req.headers.set('cf-connecting-ip', `10.13.${Math.floor(ip / 250)}.${(ip % 250) + 1}`);
    return app.request(req, undefined, env);
  };

  const api = (key: string, method: string, path: string, body?: unknown) =>
    request(path, {
      method,
      headers: {
        Authorization: `Bearer ${key}`,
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
      projectId: fromPublicId('proj', body.account.default_project_id) ?? '',
    };
  }

  async function createKey(session: Session, mode: 'test' | 'live'): Promise<string> {
    const response = await request('/dashboard/keys', {
      method: 'POST',
      headers: { Cookie: session.cookie, Origin: BASE, 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode }),
    });
    expect(response.status).toBe(201);
    return String(((await response.json()) as { key: string }).key);
  }

  async function newTestInstance(key: string): Promise<string> {
    const response = await api(key, 'POST', '/v1/instances');
    expect(response.status).toBe(201);
    return ((await response.json()) as { id: string }).id;
  }

  async function sendText(key: string, instanceId: string, to = '11 99999-9999') {
    return api(key, 'POST', `/v1/instances/${instanceId}/messages`, { to, text: 'Olá' });
  }

  let ana: Session;
  let bia: Session;
  let anaTest: string;

  beforeAll(async () => {
    local = await startLocalDatabase();
    env = {
      DATABASE_URL: local.url,
      BETTER_AUTH_SECRET: `${crypto.randomUUID()}${crypto.randomUUID()}`,
      BETTER_AUTH_URL: BASE,
      TURNSTILE_SECRET_KEY: TURNSTILE_TEST_SECRET_PASS,
      SANDBOX: fakeSandbox() as unknown as DurableObjectNamespace,
    };
    sql = openSql(local.url, 1);
    db = createDb({ sql });
    ana = await signIn('ana.funil@exemplo.test');
    bia = await signIn('bia.funil@exemplo.test');
    anaTest = await createKey(ana, 'test');
  }, 60_000);

  afterAll(async () => {
    await db?.end();
    await local?.stop();
  });

  beforeEach(() => {
    forgetTrackedFunnel();
  });

  it('o cadastro abre o funil sozinho (trigger), sem passos adiantados', async () => {
    const funnel = await loadFunnel(db, bia.tenantId);
    expect(funnel.signupAt).toBeInstanceOf(Date);
    expect(Object.keys(funnel.steps)).toEqual(['signup']);
    expect(funnel.steps.signup?.via).toBe('panel');
    expect(funnel.steps.signup?.sinceSignupSeconds).toBe(0);
    expect(funnel.timeToFirstMessageSeconds).toBeNull();
  });

  it('pronto quando: cadastro → instância de teste → 1ª mensagem, com os tempos', async () => {
    const instanceId = await newTestInstance(anaTest);
    const sent = await sendText(anaTest, instanceId);
    expect(sent.status).toBe(201);

    const funnel = await loadFunnel(db, ana.tenantId);
    const signupAt = funnel.signupAt;
    if (!signupAt) throw new Error('cadastro fora do funil');
    const instance = funnel.steps.test_instance;
    const first = funnel.steps.first_message;
    if (!instance || !first) throw new Error('passos não gravados');

    expect(instance).toMatchObject({ via: 'api', projectId: ana.projectId, agent: null });
    expect(first).toMatchObject({ via: 'api', projectId: ana.projectId, delivery: null });
    // Ordem dos passos e tempo até a 1ª mensagem (North Star, D-70), medidos desde o cadastro.
    expect(instance.at.getTime()).toBeGreaterThanOrEqual(signupAt.getTime());
    expect(first.at.getTime()).toBeGreaterThanOrEqual(instance.at.getTime());
    expect(funnel.timeToFirstMessageSeconds).toBe(first.sinceSignupSeconds);
    expect(funnel.timeToFirstMessageSeconds).toBeGreaterThanOrEqual(0);
    expect(funnel.timeToFirstMessageSeconds).toBeLessThan(FIRST_MESSAGE_TARGET_SECONDS);
  });

  it('só o primeiro de cada passo conta', async () => {
    const before = await loadFunnel(db, ana.tenantId);
    const instanceId = await newTestInstance(anaTest);
    expect((await sendText(anaTest, instanceId, '11 98888-7777')).status).toBe(201);
    const after = await loadFunnel(db, ana.tenantId);
    expect(after.steps.test_instance?.at).toEqual(before.steps.test_instance?.at);
    expect(after.steps.first_message?.at).toEqual(before.steps.first_message?.at);
    expect(await recordFunnelStep(db, { tenantId: ana.tenantId, step: 'first_message' })).toBe(
      false,
    );
  });

  it('envio que falha não conta como 1ª mensagem', async () => {
    const carla = await signIn('carla.funil@exemplo.test');
    const key = await createKey(carla, 'test');
    const instanceId = await newTestInstance(key);
    // Final 0400 no sandbox: o número não tem WhatsApp (F2-06).
    const failed = await sendText(key, instanceId, '11 99999-0400');
    expect(failed.status).toBeGreaterThanOrEqual(400);
    const funnel = await loadFunnel(db, carla.tenantId);
    expect(funnel.steps.test_instance).toBeDefined();
    expect(funnel.steps.first_message).toBeUndefined();
  });

  it('tempo até a 1ª mensagem exato quando o passo traz a data', async () => {
    const dani = await signIn('dani.funil@exemplo.test');
    const signupAt = (await loadFunnel(db, dani.tenantId)).signupAt;
    if (!signupAt) throw new Error('cadastro fora do funil');
    const at = new Date(signupAt.getTime() + 90_000);
    expect(
      await recordFunnelStep(db, {
        tenantId: dani.tenantId,
        step: 'first_message',
        via: 'mcp',
        agent: '  Cursor  ',
        delivery: 'real',
        at,
      }),
    ).toBe(true);
    const funnel = await loadFunnel(db, dani.tenantId);
    expect(funnel.timeToFirstMessageSeconds).toBe(90);
    expect(funnel.steps.first_message).toMatchObject({
      via: 'mcp',
      agent: 'Cursor',
      delivery: 'real',
    });
  });

  it('1º webhook e pago: registro direto (a entrega da F2-10 e o checkout da F4 usam o mesmo)', async () => {
    expect(
      await recordFunnelStep(db, { tenantId: ana.tenantId, step: 'first_webhook', via: 'api' }),
    ).toBe(true);
    // `agent` fora do MCP e `delivery` fora da 1ª mensagem são ignorados.
    expect(
      await recordFunnelStep(db, {
        tenantId: ana.tenantId,
        step: 'paid',
        via: 'panel',
        agent: 'Cursor',
        delivery: 'real',
      }),
    ).toBe(true);
    const funnel = await loadFunnel(db, ana.tenantId);
    expect(funnel.steps.first_webhook?.via).toBe('api');
    expect(funnel.steps.paid).toMatchObject({ via: 'panel', agent: null, delivery: null });
  });

  it('número real: instância de produção conectada entra sozinha (trigger)', async () => {
    const [row] = await db.withTenant(bia.tenantId, (tx) =>
      tx.query<{ id: string }>(
        `INSERT INTO instances (tenant_id, project_id, mode, name, status)
         VALUES ($1, $2, 'live', 'Loja', 'connecting') RETURNING id`,
        [bia.tenantId, bia.projectId],
      ),
    );
    expect((await loadFunnel(db, bia.tenantId)).steps.real_number).toBeUndefined();
    await db.withTenant(bia.tenantId, (tx) =>
      tx.query(
        `UPDATE instances SET status = 'connected', connected_phone = '+5511988887777'
          WHERE tenant_id = $1 AND id = $2`,
        [bia.tenantId, row?.id],
      ),
    );
    const mark = (await loadFunnel(db, bia.tenantId)).steps.real_number;
    expect(mark).toMatchObject({ projectId: bia.projectId, via: null });
  });

  it('o tenant B não vê o funil do tenant A, nem grava nele', async () => {
    const seen = await db.withTenant(bia.tenantId, (tx) =>
      tx.query('SELECT step FROM funnel_events WHERE tenant_id = $1', [ana.tenantId]),
    );
    expect(seen).toEqual([]);
    const all = await db.withTenant(bia.tenantId, (tx) =>
      tx.query<{ tenant_id: string }>('SELECT tenant_id FROM funnel_events'),
    );
    expect(new Set(all.map((r) => r.tenant_id))).toEqual(new Set([bia.tenantId]));
    await expect(
      db.withTenant(bia.tenantId, (tx) =>
        tx.query(`INSERT INTO funnel_events (tenant_id, step) VALUES ($1, 'paid')`, [ana.tenantId]),
      ),
    ).rejects.toThrow();
  });

  it('a aplicação não altera nem apaga marcos', async () => {
    await expect(
      db.withTenant(ana.tenantId, (tx) =>
        tx.query(`UPDATE funnel_events SET occurred_at = now() WHERE tenant_id = $1`, [
          ana.tenantId,
        ]),
      ),
    ).rejects.toThrow();
    await expect(
      db.withTenant(ana.tenantId, (tx) =>
        tx.query('DELETE FROM funnel_events WHERE tenant_id = $1', [ana.tenantId]),
      ),
    ).rejects.toThrow();
  });

  it('nenhum dado pessoal na tabela do funil', async () => {
    const columns = await sql.unsafe(
      `SELECT column_name FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'funnel_events' ORDER BY ordinal_position`,
    );
    expect(columns.map((c) => c.column_name)).toEqual([
      'tenant_id',
      'step',
      'occurred_at',
      'project_id',
      'via',
      'agent',
      'delivery',
    ]);
  });

  it('o Início (F2-15) recebe o checklist no formato da tela', async () => {
    const progress = inicioProgress(await loadFunnel(db, ana.tenantId));
    expect(progress.startedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(Object.keys(progress.steps).sort()).toEqual([
      'first_message',
      'first_webhook',
      'instance',
    ]);
    expect(progress.steps.instance).toEqual({
      at: expect.stringMatching(/Z$/),
      via: 'api',
    });
    expect(progress.firstMessageDelivery).toBeUndefined();
  });

  it('agregado do admin: contas da janela por passo, mediana e meta de 5 min', async () => {
    const rows = await funnelSummary(sql, {
      from: new Date(Date.now() - 3_600_000),
      to: new Date(Date.now() + 60_000),
    });
    expect(rows.map((r) => r.step)).toEqual([
      'signup',
      'test_instance',
      'first_message',
      'first_webhook',
      'real_number',
      'live_message',
      'paid',
    ]);
    const by = Object.fromEntries(rows.map((r) => [r.step, r]));
    // ana, bia, carla e dani se cadastraram neste teste.
    expect(by.signup?.reached).toBe(4);
    expect(by.first_message?.reached).toBe(2);
    expect(by.first_message?.withinTarget).toBe(2);
    expect(by.first_message?.medianSeconds).toBeGreaterThan(0);
    expect(by.live_message).toMatchObject({ reached: 0, medianSeconds: null, withinTarget: 0 });
    // Nenhum id de conta sai do agregado.
    expect(JSON.stringify(rows)).not.toContain(ana.tenantId);
  });

  it('falha no registro não derruba quem chama e só loga metadados', async () => {
    const before = logs.length;
    const broken: TrackContext = {
      env: {},
      get executionCtx(): never {
        throw new Error('sem executionCtx');
      },
      req: { method: 'POST', path: '/v1/instances' },
      var: { requestId: 'req_teste' },
    };
    await expect(
      trackFunnel(broken, { tenantId: ana.tenantId, step: 'paid' }, (e) => logs.push(e)),
    ).resolves.toBeUndefined();
    const entry = logs.slice(before).find((e) => e.event === 'funnel_record_failed');
    expect(entry).toMatchObject({ level: 'warn', request_id: 'req_teste', status: 0 });
    expect(JSON.stringify(entry)).not.toContain(ana.tenantId);
  });

  it('no Worker, o registro segue no waitUntil e a chamada volta na hora', async () => {
    const eva = await signIn('eva.funil@exemplo.test');
    const pending: Promise<unknown>[] = [];
    const ctx: TrackContext = {
      env,
      executionCtx: { waitUntil: (p) => pending.push(p) },
      req: { method: 'POST', path: '/v1/instances' },
      var: {},
    };
    await trackFunnel(ctx, {
      tenantId: eva.tenantId,
      step: 'test_instance',
      via: 'mcp',
      agent: 'Claude Code',
    });
    expect(pending).toHaveLength(1);
    await Promise.all(pending);
    const mark = (await loadFunnel(db, eva.tenantId)).steps.test_instance;
    expect(mark).toMatchObject({ via: 'mcp', agent: 'Claude Code' });
    // Já gravado neste isolate: não volta ao banco.
    await trackFunnel(ctx, { tenantId: eva.tenantId, step: 'test_instance', via: 'api' });
    expect(pending).toHaveLength(1);
  });
});
