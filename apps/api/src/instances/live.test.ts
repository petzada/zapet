// "Pronto quando" da F3-04 (parte do CI): testes de franquia das instâncias de produção, com o
// `FakeProvider` no lugar do fornecedor (PLANO §1.2 regras 2 e 9). App inteiro (Hono + Better Auth)
// contra o Postgres local (PGlite). A conexão real é provada à parte, no tenant interno (D-109).

import { PROBLEM_CONTENT_TYPE, type Problem } from '@zapet/contracts';
import { createDb, createSubscription, type Db } from '@zapet/db';
import { FakeProvider, type Provider, ProviderError } from '@zapet/provider';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { createMemoryMailer } from '../auth/mailer.js';
import { CURRENT_TERMS_VERSION } from '../auth/terms.js';
import { type LocalDatabase, startLocalDatabase } from '../auth/testing/harness.js';
import { fakeSiteverify } from '../auth/testing/siteverify.js';
import { TURNSTILE_TEST_SECRET_PASS, TURNSTILE_TEST_TOKEN } from '../auth/turnstile.js';
import type { Env } from '../env.js';
import { fromPublicId, toPublicId } from '../ids.js';
import { schema } from '../test/openapi.js';
import { liveInstancesEnabled, whatsMiauFromEnv } from './live.js';
import { instancesRoutes } from './routes.js';
import { DEFAULT_LIVE_INSTANCE_NAME } from './store.js';

const BASE = 'http://localhost:8787';
/** Rotas de verdade: fornecedor pelos secrets (ausentes no teste). */
const REAL = '/v1/instances';
/** Mesmas rotas, montadas só no teste com o `FakeProvider` como fornecedor de produção. */
const LIVE = '/v1/_live/instances';

const PHONE_A = '+5511988887777';
const PHONE_B = '+5521977776666';

interface InstanceBody {
  id: string;
  project_id: string;
  name: string;
  mode: 'test' | 'live';
  status: string;
  connected_phone: string | null;
}

interface ConnectBody {
  instance: InstanceBody;
  qr_code: string | null;
  pairing_code: string | null;
}

interface Session {
  cookie: string;
  tenantId: string;
}

describe('instâncias de produção (F3-04)', () => {
  let local: LocalDatabase;
  let env: Env & { INTERNAL_TENANT_IDS?: string };
  let db: Db;
  const mailer = createMemoryMailer();
  const fake = new FakeProvider();
  /**
   * O fake com refs no formato do fornecedor real (`zp_...`, o `CHECK` de
   * `instances.provider_instance_name`). Os ganchos de teste usam a ref sem o prefixo.
   */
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
    refs: () => fake.refs(),
    failNext: (...args: Parameters<FakeProvider['failNext']>) => fake.failNext(...args),
    simulateScan: (ref: string, phone: string) => fake.simulateScan(raw(ref), phone),
    simulateDisconnect: (ref: string) => fake.simulateDisconnect(raw(ref)),
  } satisfies Provider & Record<string, unknown>;
  const alerts: string[] = [];
  const app = createApp({
    reporter: { bindRequest: () => {}, capture: () => {} },
    logger: () => {},
    auth: { mailer, fetch: fakeSiteverify() },
  });
  app.route(
    LIVE,
    instancesRoutes({
      live: () => provider,
      onProviderAlert: (alert) => alerts.push(alert.kind),
    }),
  );

  let ip = 0;
  const request = (path: string, init?: RequestInit) => {
    const req = new Request(new URL(path, BASE), init);
    ip += 1;
    req.headers.set('cf-connecting-ip', `10.7.${Math.floor(ip / 250)}.${(ip % 250) + 1}`);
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
    const body = (await me.json()) as { account: { tenant_id: string } | null };
    if (!body.account) throw new Error('login sem conta');
    return { cookie, tenantId: body.account.tenant_id };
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

  async function expectInstance(response: Response, status: number): Promise<InstanceBody> {
    expect(response.status).toBe(status);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    const body = (await response.json()) as InstanceBody;
    const validate = schema('Instance');
    expect(validate(body), JSON.stringify(validate.errors)).toBe(true);
    return body;
  }

  async function expectConnect(response: Response): Promise<ConnectBody> {
    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    const body = (await response.json()) as ConnectBody;
    const validate = schema('Instance');
    expect(validate(body.instance), JSON.stringify(validate.errors)).toBe(true);
    return body;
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

  /** Ref da instância no fornecedor (nunca exposta pela API). */
  async function refOf(session: Session, publicId: string): Promise<string> {
    const [row] = await db.withTenant(session.tenantId, (tx) =>
      tx.query<{ ref: string }>(
        'SELECT provider_instance_name AS ref FROM instances WHERE tenant_id = $1 AND id = $2',
        [session.tenantId, fromPublicId('inst', publicId)],
      ),
    );
    if (!row) throw new Error('instância sem linha');
    return row.ref;
  }

  async function liveCount(session: Session): Promise<number> {
    const [row] = await db.withTenant(session.tenantId, (tx) =>
      tx.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM instances WHERE tenant_id = $1 AND mode = 'live'`,
        [session.tenantId],
      ),
    );
    return Number(row?.n ?? 0);
  }

  async function setExtras(session: Session, extras: number): Promise<void> {
    await db.withTenant(session.tenantId, (tx) =>
      tx.query('UPDATE subscriptions SET extras = $2 WHERE tenant_id = $1', [
        session.tenantId,
        extras,
      ]),
    );
  }

  /** Ana e Bia são internas (flag ligada); Caio não. */
  let ana: Session;
  let bia: Session;
  let caio: Session;
  let anaLive: string;
  let anaTest: string;
  let biaLive: string;
  let caioLive: string;

  beforeAll(async () => {
    local = await startLocalDatabase();
    env = {
      DATABASE_URL: local.url,
      BETTER_AUTH_SECRET: `${crypto.randomUUID()}${crypto.randomUUID()}`,
      BETTER_AUTH_URL: BASE,
      TURNSTILE_SECRET_KEY: TURNSTILE_TEST_SECRET_PASS,
    };
    db = createDb({ connectionString: local.url, max: 1 });
    ana = await signIn('ana@exemplo.test');
    bia = await signIn('bia@exemplo.test');
    caio = await signIn('caio@exemplo.test');
    env = { ...env, INTERNAL_TENANT_IDS: `${ana.tenantId}, ${bia.tenantId}` };
    anaLive = await createKey(ana, 'live');
    anaTest = await createKey(ana, 'test');
    biaLive = await createKey(bia, 'live');
    caioLive = await createKey(caio, 'live');
  }, 60_000);

  afterAll(async () => {
    await db?.end();
    await local?.stop();
  });

  describe('flag e configuração (D-109)', () => {
    it('a flag liga só para os tenants internos', () => {
      expect(liveInstancesEnabled(env, ana.tenantId)).toBe(true);
      expect(liveInstancesEnabled(env, caio.tenantId)).toBe(false);
      expect(liveInstancesEnabled({}, ana.tenantId)).toBe(false);
    });

    it('sem os secrets do fornecedor, nenhum adapter real é montado', () => {
      expect(whatsMiauFromEnv({}, () => {})).toBeNull();
      expect(
        whatsMiauFromEnv(
          {
            WHATSMIAU_API_KEY: 'k',
            WHATSMIAU_INGRESS_URL: 'http://sem-https.test',
            WHATSMIAU_INGRESS_SECRET: 'x'.repeat(40),
          },
          () => {},
        ),
      ).toBeNull();
      const real = whatsMiauFromEnv(
        {
          WHATSMIAU_API_KEY: 'k',
          WHATSMIAU_INGRESS_URL: 'https://ingress.exemplo.test/wm',
          WHATSMIAU_INGRESS_SECRET: 'x'.repeat(40),
        },
        () => {},
      );
      expect(real?.name).toBe('whatsmiau');
    });

    it('conta fora da flag segue em 402 payment_required, mesmo com plano, sem tocar o fornecedor', async () => {
      await createSubscription(db, caio.tenantId, { plan: 'builder' });
      const before = provider.refs().length;
      await expectProblem(
        await api(caioLive, 'POST', LIVE, { name: 'Loja' }),
        402,
        'payment_required',
      );
      expect(provider.refs()).toHaveLength(before);
      expect(await liveCount(caio)).toBe(0);
    });

    it('conta interna sem plano: 402 payment_required', async () => {
      await expectProblem(await api(biaLive, 'POST', LIVE), 402, 'payment_required');
    });

    it('com a flag e o plano, mas sem o fornecedor configurado: 503 provider_unavailable', async () => {
      await createSubscription(db, ana.tenantId, { plan: 'solo' });
      const problem = await expectProblem(
        await api(anaLive, 'POST', REAL),
        503,
        'provider_unavailable',
      );
      expect(problem.retry_after).toBeGreaterThan(0);
      expect(await liveCount(ana)).toBe(0);
    });
  });

  describe('franquia (D-09, D-76, D-86)', () => {
    it('cria dentro da franquia; acima dela, 402 quota_exceeded com o caminho do painel', async () => {
      const created = await expectInstance(await api(anaLive, 'POST', LIVE), 201);
      expect(created).toMatchObject({
        name: DEFAULT_LIVE_INSTANCE_NAME,
        mode: 'live',
        status: 'created',
        connected_phone: null,
      });
      expect(await refOf(ana, created.id)).toMatch(/^zp_/);

      // Solo: franquia de 1. A segunda não nasce, nem no fornecedor.
      const refs = provider.refs().length;
      const problem = await expectProblem(
        await api(anaLive, 'POST', LIVE, { name: 'Segunda' }),
        402,
        'quota_exceeded',
      );
      expect(problem.detail).toContain('1 instância');
      expect(problem.hint).toContain('painel');
      expect(problem.hint).toContain('R$ 39,90');
      expect(provider.refs()).toHaveLength(refs);
      expect(await liveCount(ana)).toBe(1);

      // O extra confirmado no painel abre a vaga; a próxima volta a dar 402.
      await setExtras(ana, 1);
      const second = await expectInstance(
        await api(anaLive, 'POST', LIVE, { name: 'Loja Centro' }),
        201,
      );
      expect(second.name).toBe('Loja Centro');
      await expectProblem(await api(anaLive, 'POST', LIVE), 402, 'quota_exceeded');
      expect(await liveCount(ana)).toBe(2);
    });

    it('no teto de extras sem análise, o hint manda para o suporte', async () => {
      await createSubscription(db, bia.tenantId, { plan: 'solo', extras: 5 });
      for (let i = 0; i < 6; i += 1) await expectInstance(await api(biaLive, 'POST', LIVE), 201);
      const problem = await expectProblem(await api(biaLive, 'POST', LIVE), 402, 'quota_exceeded');
      expect(problem.detail).toContain('teto de 5 extras');
      expect(problem.hint).toContain('suporte');
    });

    it('instâncias de teste não contam na franquia', async () => {
      const test = await expectInstance(await api(anaTest, 'POST', REAL), 201);
      expect(test.mode).toBe('test');
      await expectProblem(await api(anaLive, 'POST', LIVE), 402, 'quota_exceeded');
    });

    it('falha do fornecedor ao criar: 503, sem linha e sem consumir a vaga', async () => {
      await setExtras(ana, 2);
      provider.failNext(
        'create',
        new ProviderError('provider_unavailable', 'fora', { retryAfter: 7 }),
      );
      const before = await liveCount(ana);
      const response = await api(anaLive, 'POST', LIVE);
      const problem = await expectProblem(response, 503, 'provider_unavailable');
      expect(problem.retry_after).toBe(7);
      expect(response.headers.get('Retry-After')).toBe('7');
      expect(problem.detail).not.toContain('fora');
      expect(await liveCount(ana)).toBe(before);
      // A vaga continua livre.
      await expectInstance(await api(anaLive, 'POST', LIVE), 201);
      await setExtras(ana, 1);
    });

    it('conta suspensa não cria nem conecta produção: 403 account_suspended', async () => {
      const [row] = await db.withTenant(ana.tenantId, (tx) =>
        tx.query<{ id: string }>(
          `SELECT id FROM instances WHERE tenant_id = $1 AND mode = 'live' LIMIT 1`,
          [ana.tenantId],
        ),
      );
      if (!row) throw new Error('sem instância de produção');
      const before = provider.refs().length;
      await db.withTenant(ana.tenantId, (tx) =>
        tx.query(`UPDATE tenants SET status = 'suspended' WHERE id = $1`, [ana.tenantId]),
      );
      try {
        await expectProblem(await api(anaLive, 'POST', LIVE), 403, 'account_suspended');
        await expectProblem(
          await api(anaLive, 'POST', `${LIVE}/${toPublicId('inst', String(row.id))}/connect`),
          403,
          'account_suspended',
        );
        expect(provider.refs()).toHaveLength(before);
      } finally {
        await db.withTenant(ana.tenantId, (tx) =>
          tx.query(`UPDATE tenants SET status = 'active' WHERE id = $1`, [ana.tenantId]),
        );
      }
    });
  });

  describe('conectar, QR, status, desconectar e trocar número', () => {
    let inst: InstanceBody;
    let ref: string;

    beforeAll(async () => {
      await setExtras(ana, 10);
      inst = await expectInstance(await api(anaLive, 'POST', LIVE, { name: 'Recepção' }), 201);
      ref = await refOf(ana, inst.id);
    });

    it('connect sem número devolve QR; o celular lê e o status vira connected com o número', async () => {
      const connect = await expectConnect(await api(anaLive, 'POST', `${LIVE}/${inst.id}/connect`));
      expect(connect.qr_code).toMatch(/^data:image\/png;base64,/);
      expect(connect.pairing_code).toBeNull();
      expect(connect.instance).toMatchObject({ id: inst.id, status: 'connecting' });

      const qr = (await (await api(anaLive, 'GET', `${LIVE}/${inst.id}/qr`)).json()) as {
        qr_code: string | null;
        instance: InstanceBody;
      };
      expect(qr.qr_code).toMatch(/^data:image\/png;base64,/);

      provider.simulateScan(ref, PHONE_A);
      const status = await expectInstance(
        await api(anaLive, 'GET', `${LIVE}/${inst.id}/status`),
        200,
      );
      expect(status).toMatchObject({ status: 'connected', connected_phone: PHONE_A });

      // Gravado: a leitura comum não precisa ir ao fornecedor.
      const read = await expectInstance(await api(anaLive, 'GET', `${LIVE}/${inst.id}`), 200);
      expect(read).toMatchObject({ status: 'connected', connected_phone: PHONE_A });

      // Conectada, não há QR.
      const after = (await (await api(anaLive, 'GET', `${LIVE}/${inst.id}/qr`)).json()) as {
        qr_code: string | null;
        instance: InstanceBody;
      };
      expect(after.qr_code).toBeNull();
      expect(after.instance.connected_phone).toBe(PHONE_A);
    });

    it('desconectar mantém a instância e apaga o número; trocar de número não gasta vaga (D-34)', async () => {
      const disconnected = await expectInstance(
        await api(anaLive, 'POST', `${LIVE}/${inst.id}/disconnect`),
        200,
      );
      expect(disconnected).toMatchObject({
        id: inst.id,
        status: 'disconnected',
        connected_phone: null,
      });
      const count = await liveCount(ana);

      // Outro número na mesma instância, pelo código de pareamento (D-107).
      const connect = await expectConnect(
        await api(anaLive, 'POST', `${LIVE}/${inst.id}/connect`, { phone: PHONE_B }),
      );
      expect(connect.pairing_code).toMatch(/^[0-9A-Z]{4}-[0-9A-Z]{4}$/);
      provider.simulateScan(ref, PHONE_B);
      const status = await expectInstance(
        await api(anaLive, 'GET', `${LIVE}/${inst.id}/status`),
        200,
      );
      expect(status).toMatchObject({ id: inst.id, status: 'connected', connected_phone: PHONE_B });
      expect(await refOf(ana, inst.id)).toBe(ref);
      expect(await liveCount(ana)).toBe(count);
    });

    it('queda do lado do celular aparece no status', async () => {
      provider.simulateDisconnect(ref);
      const status = await expectInstance(
        await api(anaLive, 'GET', `${LIVE}/${inst.id}/status`),
        200,
      );
      expect(status).toMatchObject({ status: 'disconnected', connected_phone: null });
    });

    it('phone fora de E.164: 422 invalid_phone, sem chamar o fornecedor', async () => {
      provider.failNext('connect', new ProviderError('provider_unavailable', 'não deveria'));
      await expectProblem(
        await api(anaLive, 'POST', `${LIVE}/${inst.id}/connect`, { phone: '11 98888-7777' }),
        422,
        'invalid_phone',
      );
      // A falha agendada continua na fila: o fornecedor não foi chamado.
      await expectProblem(
        await api(anaLive, 'POST', `${LIVE}/${inst.id}/connect`),
        503,
        'provider_unavailable',
      );
    });

    it('instância sumida no fornecedor não vira 404: é 503 provider_unavailable', async () => {
      provider.failNext('status', new ProviderError('not_found', 'sumiu'));
      await expectProblem(
        await api(anaLive, 'GET', `${LIVE}/${inst.id}/status`),
        503,
        'provider_unavailable',
      );
    });

    it('exclusão de produção ainda não sai pela API: 422, sem apagar nada', async () => {
      await expectProblem(
        await api(anaLive, 'DELETE', `${LIVE}/${inst.id}`),
        422,
        'validation_failed',
      );
      await expectInstance(await api(anaLive, 'GET', `${LIVE}/${inst.id}`), 200);
    });

    it('key de teste com instância de produção: 409 instance_mode_mismatch', async () => {
      for (const [method, suffix] of [
        ['POST', 'connect'],
        ['GET', 'qr'],
        ['GET', 'status'],
        ['POST', 'disconnect'],
      ] as const) {
        await expectProblem(
          await api(anaTest, method, `${LIVE}/${inst.id}/${suffix}`),
          409,
          'instance_mode_mismatch',
        );
      }
    });

    it('o tenant B não vê o tenant A: 404 em todas as operações', async () => {
      for (const [method, suffix] of [
        ['POST', 'connect'],
        ['GET', 'qr'],
        ['GET', 'status'],
        ['POST', 'disconnect'],
      ] as const) {
        await expectProblem(
          await api(biaLive, method, `${LIVE}/${inst.id}/${suffix}`),
          404,
          'not_found',
        );
      }
      const read = await expectInstance(await api(anaLive, 'GET', `${LIVE}/${inst.id}`), 200);
      expect(read.status).toBe('disconnected');
    });
  });

  describe('sandbox nas mesmas rotas', () => {
    it('instância de teste: desconecta e reconecta na hora, sem QR', async () => {
      const test = await expectInstance(await api(anaTest, 'POST', REAL), 201);
      const off = await expectInstance(
        await api(anaTest, 'POST', `${REAL}/${test.id}/disconnect`),
        200,
      );
      expect(off).toMatchObject({ status: 'disconnected', connected_phone: null });
      const on = await expectConnect(await api(anaTest, 'POST', `${REAL}/${test.id}/connect`));
      expect(on).toMatchObject({ qr_code: null, pairing_code: null });
      expect(on.instance).toMatchObject({
        status: 'connected',
        connected_phone: test.connected_phone,
      });
      const status = await expectInstance(
        await api(anaTest, 'GET', `${REAL}/${test.id}/status`),
        200,
      );
      expect(status.status).toBe('connected');
      expect(alerts).toEqual([]);
    });
  });
});
