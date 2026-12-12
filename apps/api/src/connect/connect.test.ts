// Link de conexão (F3-05): app inteiro (Hono + Better Auth) contra o Postgres local (PGlite), com
// o `FakeProvider` no lugar do fornecedor (PLANO §1.2 regras 2 e 9) e um DO falso no lugar do
// `LiveInspector`. A conexão real pelo celular é provada à parte, no tenant interno (D-109).
import {
  CONNECT_LIVE_CLOSE_DONE,
  type ConnectLinkBody,
  type ConnectLinkCreatedBody,
  type ConnectLinkListBody,
  type ConnectLiveMessage,
  type ConnectPageBody,
  type ConnectPairingBody,
  type ConnectQrBody,
  PROBLEM_CONTENT_TYPE,
  type Problem,
  type WebhookEvent,
} from '@zapet/contracts';
import { createDb, type Db } from '@zapet/db';
import { delegateOperations, FakeProvider, type Provider } from '@zapet/provider';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { createMemoryMailer } from '../auth/mailer.js';
import { CURRENT_TERMS_VERSION } from '../auth/terms.js';
import { type LocalDatabase, startLocalDatabase } from '../auth/testing/harness.js';
import { fakeSiteverify } from '../auth/testing/siteverify.js';
import { TURNSTILE_TEST_SECRET_PASS, TURNSTILE_TEST_TOKEN } from '../auth/turnstile.js';
import type { Env } from '../env.js';
import { fromPublicId, toPublicId } from '../ids.js';
import { OPEN_SIGNUP_FLAGS } from '../invites/testing.js';
import {
  LIVE_CLOSE_DONE,
  LIVE_CLOSE_HEADER,
  LIVE_READY_HEADER,
  type LiveNamespace,
} from '../live/protocol.js';
import { schema } from '../test/openapi.js';
import { notifyConnectLinks } from './events.js';
import { connectObjectName, maskPhone } from './live.js';
import { hashConnectToken } from './store.js';

const BASE = 'http://localhost:8787';
const PAGE_ORIGIN = 'https://conectar.exemplo.test';
const PHONE = '+5511987654321';
const PHONE_MASKED = '+55 11 •••••-4321';

interface Session {
  cookie: string;
  tenantId: string;
  projectId: string;
}

/** Namespace falso do `LiveInspector`: guarda o nome do DO e a requisição. */
function fakeNamespace() {
  const calls: { name: string; path: string; headers: Headers; body: string }[] = [];
  const namespace: LiveNamespace = {
    idFromName: (name) => name,
    get: (id) => ({
      fetch: async (request: Request) => {
        calls.push({
          name: String(id),
          path: new URL(request.url).pathname,
          headers: request.headers,
          body: await request.text(),
        });
        return new Response(null, { status: 200 });
      },
    }),
  };
  return { namespace, calls };
}

describe('link de conexão (F3-05)', () => {
  let local: LocalDatabase;
  let env: Env;
  let db: Db;
  const mailer = createMemoryMailer();
  const fake = new FakeProvider();
  /** O fake com refs no formato do fornecedor real (`zp_...`, o `CHECK` da coluna). */
  const raw = (ref: string) => ref.replace(/^zp_/, '');
  let providerCalls = 0;
  /** Roda no meio da chamada `connect` ao fornecedor (corrida com o cancelamento). */
  let duringConnect: (() => Promise<void>) | null = null;
  const provider = {
    name: 'fake',
    create: async () => {
      const created = await fake.create();
      return { ...created, ref: `zp_${created.ref}` };
    },
    connect: async (ref: string, options?: { phone?: string }) => {
      providerCalls += 1;
      await duringConnect?.();
      return fake.connect(raw(ref), options);
    },
    qr: (ref: string) => {
      providerCalls += 1;
      return fake.qr(raw(ref));
    },
    status: (ref: string) => {
      providerCalls += 1;
      return fake.status(raw(ref));
    },
    send: (ref: string, message: Parameters<FakeProvider['send']>[1]) =>
      fake.send(raw(ref), message),
    disconnect: (ref: string) => fake.disconnect(raw(ref)),
    delete: (ref: string) => fake.delete(raw(ref)),
    ...delegateOperations(fake, raw),
  } satisfies Provider;
  const live = fakeNamespace();
  /** Rate limit falso: recusa quando `deny` está ligado. */
  let deny = false;
  const consumed: string[] = [];
  const rateLimit = {
    consume: async (name: string) => {
      consumed.push(name);
      return deny
        ? { allowed: false, limit: 1, remaining: 0, reset: 5, retryAfter: 5 }
        : { allowed: true, limit: 30, remaining: 29, reset: 0 };
    },
  };
  const logs: unknown[] = [];
  const app = createApp({
    reporter: { bindRequest: () => {}, capture: () => {} },
    logger: (line) => logs.push(line),
    auth: { mailer, fetch: fakeSiteverify(), signupFlags: OPEN_SIGNUP_FLAGS },
    connect: { live: () => provider, rateLimit },
  });

  let ip = 0;
  const request = (path: string, init?: RequestInit, envOverride?: Env) => {
    const req = new Request(new URL(path, BASE), init);
    ip += 1;
    req.headers.set('cf-connecting-ip', `10.8.${Math.floor(ip / 250)}.${(ip % 250) + 1}`);
    return app.request(req, undefined, envOverride ?? env);
  };
  const panel = (session: Session, method: string, path: string, body?: unknown) =>
    request(path, {
      method,
      headers: {
        Cookie: session.cookie,
        Origin: BASE,
        ...(body !== undefined && { 'Content-Type': 'application/json' }),
      },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });
  const page = (
    method: string,
    path: string,
    body?: unknown,
    headers: Record<string, string> = {},
  ) =>
    request(path, {
      method,
      headers: {
        Origin: PAGE_ORIGIN,
        ...headers,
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
    return { cookie, tenantId: body.account.tenant_id, projectId: body.account.default_project_id };
  }

  /** Instância de produção no fornecedor falso, gravada direto no banco. Devolve `inst_...`. */
  async function liveInstance(session: Session, name = 'Clínica Sorriso'): Promise<string> {
    const { ref } = await provider.create();
    const [row] = await db.withTenant(session.tenantId, (tx) =>
      tx.query<{ id: string }>(
        `INSERT INTO instances (tenant_id, project_id, mode, name, status, provider_instance_name)
         VALUES ($1, $2, 'live', $3, 'created', $4) RETURNING id`,
        [session.tenantId, fromPublicId('proj', session.projectId), name, ref],
      ),
    );
    return toPublicId('inst', String(row?.id));
  }

  async function testInstance(session: Session): Promise<string> {
    const [row] = await db.withTenant(session.tenantId, (tx) =>
      tx.query<{ id: string }>(
        `INSERT INTO instances (tenant_id, project_id, mode, name, status)
         VALUES ($1, $2, 'test', 'Teste', 'disconnected') RETURNING id`,
        [session.tenantId, fromPublicId('proj', session.projectId)],
      ),
    );
    return toPublicId('inst', String(row?.id));
  }

  async function refOf(session: Session, instanceId: string): Promise<string> {
    const [row] = await db.withTenant(session.tenantId, (tx) =>
      tx.query<{ ref: string }>(
        'SELECT provider_instance_name AS ref FROM instances WHERE tenant_id = $1 AND id = $2',
        [session.tenantId, fromPublicId('inst', instanceId)],
      ),
    );
    return raw(String(row?.ref));
  }

  async function createLink(
    session: Session,
    instanceId: string,
    extra: Record<string, unknown> = {},
  ): Promise<ConnectLinkCreatedBody> {
    const response = await panel(session, 'POST', '/dashboard/connect-links', {
      instance_id: instanceId,
      ...extra,
    });
    expect(response.status).toBe(201);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    return (await response.json()) as ConnectLinkCreatedBody;
  }

  async function panelLink(session: Session, id: string): Promise<ConnectLinkBody> {
    const response = await panel(session, 'GET', `/dashboard/connect-links/${id}`);
    expect(response.status).toBe(200);
    return (await response.json()) as ConnectLinkBody;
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

  /** Mensagens que o DO do link recebeu por `/broadcast`. */
  function broadcasts(session: Session, linkId: string): ConnectLiveMessage[] {
    const name = connectObjectName(session.tenantId, fromPublicId('clink', linkId) ?? '');
    return live.calls
      .filter((call) => call.name === name && call.path === '/broadcast')
      .map((call) => JSON.parse(call.body) as ConnectLiveMessage);
  }

  let ana: Session;
  let bia: Session;

  beforeAll(async () => {
    local = await startLocalDatabase();
    env = {
      DATABASE_URL: local.url,
      BETTER_AUTH_SECRET: `${crypto.randomUUID()}${crypto.randomUUID()}`,
      BETTER_AUTH_URL: BASE,
      TURNSTILE_SECRET_KEY: TURNSTILE_TEST_SECRET_PASS,
      CONNECT_ORIGINS: PAGE_ORIGIN,
      CONNECT_BASE_URL: `${PAGE_ORIGIN}/`,
      LIVE_INSPECTOR: live.namespace as unknown as DurableObjectNamespace,
    };
    db = createDb({ connectionString: local.url, max: 1 });
    ana = await signIn('ana.conecta@exemplo.test');
    bia = await signIn('bia.conecta@exemplo.test');
    env = { ...env, INTERNAL_TENANT_IDS: `${ana.tenantId}, ${bia.tenantId}` };
  }, 60_000);

  afterAll(async () => {
    await db?.end();
    await local?.stop();
  });

  describe('painel', () => {
    it('cria o link: token só na resposta, só o hash no banco, vale 24 h', async () => {
      const instanceId = await liveInstance(ana);
      const created = await createLink(ana, instanceId, { inviter_name: '  Agência   Pixel ' });
      expect(created.id).toMatch(/^clink_/);
      expect(created.token).toMatch(/^[0-9A-Za-z]{32}$/);
      expect(created.url).toBe(`${PAGE_ORIGIN}/${created.token}`);
      expect(created).toMatchObject({
        instance_id: instanceId,
        project_id: ana.projectId,
        status: 'pending',
        inviter_name: 'Agência Pixel',
        opened_at: null,
        connected_at: null,
        revoked_at: null,
      });
      const ttl = Date.parse(created.expires_at) - Date.parse(created.created_at);
      expect(ttl).toBe(24 * 60 * 60 * 1000);

      const [row] = await db.withTenant(ana.tenantId, (tx) =>
        tx.query<Record<string, unknown>>(
          'SELECT * FROM connect_links WHERE tenant_id = $1 AND id = $2',
          [ana.tenantId, fromPublicId('clink', created.id)],
        ),
      );
      expect(row?.token_hash).toBe(await hashConnectToken(created.token));
      expect(JSON.stringify(row)).not.toContain(created.token);

      // Depois da criação, o token não aparece mais.
      const again = await panelLink(ana, created.id);
      expect(again).not.toHaveProperty('token');
      expect(again).not.toHaveProperty('url');
      const list = (await (
        await panel(ana, 'GET', `/dashboard/connect-links?instance_id=${instanceId}`)
      ).json()) as ConnectLinkListBody;
      expect(list.data.map((l) => l.id)).toEqual([created.id]);
    });

    it('gerar outro link cancela o anterior na hora e avisa a página dele', async () => {
      const instanceId = await liveInstance(ana);
      const first = await createLink(ana, instanceId);
      const second = await createLink(ana, instanceId);
      expect((await panelLink(ana, first.id)).status).toBe('revoked');
      expect((await panelLink(ana, second.id)).status).toBe('pending');
      expect(broadcasts(ana, first.id).map((m) => m.status)).toEqual(['revoked']);
      await expectProblem(
        await page('GET', `/connect/${first.token}`),
        410,
        'connect_link_revoked',
      );
      expect((await page('GET', `/connect/${second.token}`)).status).toBe(200);
    });

    it('cancelar: idempotente, a página aberta recebe `revoked` e fecha', async () => {
      const instanceId = await liveInstance(ana);
      const link = await createLink(ana, instanceId);
      const revoked = await panel(ana, 'POST', `/dashboard/connect-links/${link.id}/revoke`);
      expect(revoked.status).toBe(200);
      expect(((await revoked.json()) as ConnectLinkBody).status).toBe('revoked');
      const again = await panel(ana, 'POST', `/dashboard/connect-links/${link.id}/revoke`);
      expect(again.status).toBe(200);
      expect(broadcasts(ana, link.id).map((m) => m.status)).toEqual(['revoked']);
      const call = live.calls.findLast((c) => c.path === '/broadcast');
      expect(call?.headers.get(LIVE_CLOSE_HEADER)).toBe('1');

      const problem = await expectProblem(
        await page('GET', `/connect/${link.token}`),
        410,
        'connect_link_revoked',
      );
      expect(problem.hint).toContain('link novo');
      await expectProblem(
        await page('POST', `/connect/${link.token}/qr`),
        410,
        'connect_link_revoked',
      );
    });

    it('valida instância, nome de quem convida e instância já conectada', async () => {
      await expectProblem(
        await panel(ana, 'POST', '/dashboard/connect-links', {}),
        422,
        'validation_failed',
      );
      await expectProblem(
        await panel(ana, 'POST', '/dashboard/connect-links', { instance_id: 'inst_x' }),
        404,
        'not_found',
      );
      const instanceId = await liveInstance(ana);
      await expectProblem(
        await panel(ana, 'POST', '/dashboard/connect-links', {
          instance_id: instanceId,
          inviter_name: 'x'.repeat(101),
        }),
        422,
        'validation_failed',
      );
      await expectProblem(
        await panel(ana, 'POST', '/dashboard/connect-links', {
          instance_id: instanceId,
          project_id: bia.projectId,
        }),
        404,
        'not_found',
      );
      await db.withTenant(ana.tenantId, (tx) =>
        tx.query(
          `UPDATE instances SET status = 'connected', connected_phone = $3
            WHERE tenant_id = $1 AND id = $2`,
          [ana.tenantId, fromPublicId('inst', instanceId), PHONE],
        ),
      );
      await expectProblem(
        await panel(ana, 'POST', '/dashboard/connect-links', { instance_id: instanceId }),
        422,
        'validation_failed',
      );
    });

    it('o tenant B não cria, não lê e não cancela link do tenant A (404)', async () => {
      const instanceId = await liveInstance(ana);
      const link = await createLink(ana, instanceId);
      await expectProblem(
        await panel(bia, 'POST', '/dashboard/connect-links', { instance_id: instanceId }),
        404,
        'not_found',
      );
      await expectProblem(
        await panel(bia, 'GET', `/dashboard/connect-links/${link.id}`),
        404,
        'not_found',
      );
      await expectProblem(
        await panel(bia, 'GET', `/dashboard/connect-links?instance_id=${instanceId}`),
        404,
        'not_found',
      );
      await expectProblem(
        await panel(bia, 'POST', `/dashboard/connect-links/${link.id}/revoke`),
        404,
        'not_found',
      );
      expect((await panelLink(ana, link.id)).status).toBe('pending');
    });

    it('sem sessão: 401; de outra origem: 400', async () => {
      await expectProblem(
        await request('/dashboard/connect-links', {
          method: 'POST',
          headers: { Origin: BASE, 'Content-Type': 'application/json' },
          body: '{}',
        }),
        401,
        'invalid_api_key',
      );
      await expectProblem(
        await request('/dashboard/connect-links', {
          method: 'POST',
          headers: {
            Cookie: ana.cookie,
            Origin: 'https://evil.exemplo.test',
            'Content-Type': 'application/json',
          },
          body: '{}',
        }),
        400,
        'invalid_request',
      );
    });
  });

  describe('página pública', () => {
    it('mostra o mínimo, marca como aberto e conecta pelo QR (computador)', async () => {
      const instanceId = await liveInstance(ana, 'Clínica Sorriso Odontologia');
      const link = await createLink(ana, instanceId, { inviter_name: 'Agência Pixel' });

      const opened = await page('GET', `/connect/${link.token}`);
      expect(opened.status).toBe(200);
      expect(opened.headers.get('Cache-Control')).toBe('no-store');
      expect(opened.headers.get('Access-Control-Allow-Origin')).toBe(PAGE_ORIGIN);
      const body = (await opened.json()) as ConnectPageBody;
      expect(body).toEqual({
        status: 'waiting',
        expires_at: link.expires_at,
        inviter_name: 'Agência Pixel',
        instance_name: 'Clínica Sorriso Odontologia',
        mode: 'live',
        connected_phone_masked: null,
        connected_at: null,
        brand: null,
      });
      // Nada de id interno, e-mail ou nome da conta na página.
      expect(JSON.stringify(body)).not.toMatch(/inst_|proj_|exemplo\.test/);
      const firstOpen = (await panelLink(ana, link.id)).opened_at;
      expect(firstOpen).not.toBeNull();
      await page('GET', `/connect/${link.token}`);
      expect((await panelLink(ana, link.id)).opened_at).toBe(firstOpen);

      const qr = await page('POST', `/connect/${link.token}/qr`);
      expect(qr.status).toBe(200);
      const qrBody = (await qr.json()) as ConnectQrBody;
      expect(qrBody.status).toBe('waiting');
      expect(qrBody.qr_code).toMatch(/^data:image\/png;base64,/);
      expect(qrBody.refresh_in).toBe(20);
      // QR renovado: a sessão já está aberta.
      const renewed = (await (
        await page('POST', `/connect/${link.token}/qr`)
      ).json()) as ConnectQrBody;
      expect(renewed.qr_code).toMatch(/^data:image\/png;base64,/);

      // O celular leu o QR.
      fake.simulateScan(await refOf(ana, instanceId), PHONE);
      const done = (await (await page('GET', `/connect/${link.token}`)).json()) as ConnectPageBody;
      expect(done.status).toBe('connected');
      expect(done.connected_phone_masked).toBe(PHONE_MASKED);
      expect(done.connected_at).not.toBeNull();
      expect(broadcasts(ana, link.id)).toEqual([
        {
          type: 'status',
          status: 'connected',
          connected_phone_masked: PHONE_MASKED,
          at: expect.any(String),
        },
      ]);
      const panelView = await panelLink(ana, link.id);
      expect(panelView.status).toBe('connected');
      expect(panelView.connected_at).not.toBeNull();

      // Link aberto de novo: não mostra QR por cima da conexão.
      const reopened = (await (
        await page('POST', `/connect/${link.token}/qr`)
      ).json()) as ConnectQrBody;
      expect(reopened).toMatchObject({ status: 'connected', qr_code: null });

      // A conexão caiu depois: o link já foi usado e não vale mais.
      fake.simulateDisconnect(await refOf(ana, instanceId));
      const used = await expectProblem(
        await page('GET', `/connect/${link.token}`),
        410,
        'connect_link_expired',
      );
      expect(used.detail).toContain('usado');
    });

    it('código de pareamento pelo celular (D-107), renovado a pedido (D-128)', async () => {
      const instanceId = await liveInstance(ana);
      const link = await createLink(ana, instanceId);
      const first = await page('POST', `/connect/${link.token}/pairing-code`, {
        phone: '(11) 98765-4321',
      });
      expect(first.status).toBe(200);
      const a = (await first.json()) as ConnectPairingBody;
      expect(a.status).toBe('waiting');
      expect(a.pairing_code).toMatch(/^[0-9A-Z]{4}-[0-9A-Z]{4}$/);
      expect(a.refresh_in).toBe(60);
      const b = (await (
        await page('POST', `/connect/${link.token}/pairing-code`, { phone: PHONE })
      ).json()) as ConnectPairingBody;
      expect(b.pairing_code).not.toBe(a.pairing_code);

      await expectProblem(
        await page('POST', `/connect/${link.token}/pairing-code`, { phone: '9876' }),
        422,
        'invalid_phone',
      );
      await expectProblem(
        await page('POST', `/connect/${link.token}/pairing-code`, {}),
        422,
        'validation_failed',
      );
      await expectProblem(
        await page('POST', `/connect/${link.token}/pairing-code`, 'x'),
        400,
        'invalid_request',
      );

      fake.simulateScan(await refOf(ana, instanceId), PHONE);
      const done = (await (
        await page('POST', `/connect/${link.token}/pairing-code`, { phone: PHONE })
      ).json()) as ConnectPairingBody;
      expect(done).toMatchObject({
        status: 'connected',
        pairing_code: null,
        connected_phone_masked: PHONE_MASKED,
      });
      // Número do pareamento nunca vai para log (D-40).
      expect(JSON.stringify(logs)).not.toMatch(/98765|4321/);
    });

    it('cancelado durante a chamada ao fornecedor: o QR e o código não saem (410)', async () => {
      const instanceId = await liveInstance(ana);
      const link = await createLink(ana, instanceId);
      duringConnect = async () => {
        duringConnect = null;
        await panel(ana, 'POST', `/dashboard/connect-links/${link.id}/revoke`);
      };
      await expectProblem(
        await page('POST', `/connect/${link.token}/qr`),
        410,
        'connect_link_revoked',
      );

      const other = await createLink(ana, await liveInstance(ana));
      duringConnect = async () => {
        duringConnect = null;
        await panel(ana, 'POST', `/dashboard/connect-links/${other.id}/revoke`);
      };
      await expectProblem(
        await page('POST', `/connect/${other.token}/pairing-code`, { phone: PHONE }),
        410,
        'connect_link_revoked',
      );
    });

    it('link vencido: 410 connect_link_expired em todas as rotas', async () => {
      const instanceId = await liveInstance(ana);
      const link = await createLink(ana, instanceId);
      await db.withTenant(ana.tenantId, (tx) =>
        tx.query(
          `UPDATE connect_links
              SET created_at = now() - interval '25 hours', expires_at = now() - interval '1 hour'
            WHERE tenant_id = $1 AND id = $2`,
          [ana.tenantId, fromPublicId('clink', link.id)],
        ),
      );
      const before = providerCalls;
      await expectProblem(await page('GET', `/connect/${link.token}`), 410, 'connect_link_expired');
      await expectProblem(
        await page('POST', `/connect/${link.token}/qr`),
        410,
        'connect_link_expired',
      );
      await expectProblem(
        await page('POST', `/connect/${link.token}/pairing-code`, { phone: PHONE }),
        410,
        'connect_link_expired',
      );
      expect(providerCalls - before).toBeLessThanOrEqual(1); // só o status lido na página
      expect((await panelLink(ana, link.id)).status).toBe('expired');
      // Vencido não é cancelado depois.
      const revoke = await panel(ana, 'POST', `/dashboard/connect-links/${link.id}/revoke`);
      expect(((await revoke.json()) as ConnectLinkBody).status).toBe('expired');
    });

    it('token que não existe ou malformado: 404 not_found', async () => {
      await expectProblem(await page('GET', `/connect/${'A'.repeat(32)}`), 404, 'not_found');
      await expectProblem(await page('GET', '/connect/curto'), 404, 'not_found');
      await expectProblem(await page('POST', `/connect/${'B'.repeat(32)}/qr`), 404, 'not_found');
    });

    it('instância de teste: conecta na hora pelo sandbox, sem QR (D-26)', async () => {
      const instanceId = await testInstance(bia);
      const link = await createLink(bia, instanceId);
      expect(
        ((await (await page('GET', `/connect/${link.token}`)).json()) as ConnectPageBody).mode,
      ).toBe('test');
      const qr = (await (await page('POST', `/connect/${link.token}/qr`)).json()) as ConnectQrBody;
      expect(qr.status).toBe('connected');
      expect(qr.qr_code).toBeNull();
      expect(qr.connected_phone_masked).toMatch(/^\+55 11 •+-\d{4}$/);
      expect((await panelLink(bia, link.id)).status).toBe('connected');
    });

    it('rate limit: por IP antes do banco e por link no fornecedor; recusa com 429', async () => {
      const instanceId = await liveInstance(ana);
      const link = await createLink(ana, instanceId);
      consumed.length = 0;
      await page('POST', `/connect/${link.token}/qr`);
      expect(consumed[0]).toMatch(/^ratelimit:connect:ip:[0-9a-f]{64}$/);
      expect(consumed[1]).toBe(
        `ratelimit:connect:provider:${ana.tenantId}:${fromPublicId('clink', link.id)}`,
      );
      // O IP não entra cru no nome do balde.
      expect(consumed.join()).not.toContain('10.8.');
      deny = true;
      try {
        const limited = await page('GET', `/connect/${link.token}`);
        const problem = await expectProblem(limited, 429, 'rate_limited');
        expect(problem.retry_after).toBe(5);
        expect(limited.headers.get('Retry-After')).toBe('5');
      } finally {
        deny = false;
      }
    });

    it('CORS só para as origens da página, sem credenciais', async () => {
      const allowed = await page('OPTIONS', '/connect/x/qr', undefined, {
        'Access-Control-Request-Method': 'POST',
      });
      expect(allowed.status).toBe(204);
      expect(allowed.headers.get('Access-Control-Allow-Origin')).toBe(PAGE_ORIGIN);
      expect(allowed.headers.get('Access-Control-Allow-Credentials')).toBeNull();
      const other = await request('/connect/x/qr', {
        method: 'OPTIONS',
        headers: { Origin: 'https://evil.exemplo.test', 'Access-Control-Request-Method': 'POST' },
      });
      expect(other.headers.get('Access-Control-Allow-Origin')).toBeNull();
    });
  });

  describe('status ao vivo', () => {
    it('WebSocket: barreiras e 1ª mensagem com o estado atual no DO do link', async () => {
      const instanceId = await liveInstance(ana);
      const link = await createLink(ana, instanceId);
      const ws = { Upgrade: 'websocket' };
      await expectProblem(await page('GET', `/connect/${link.token}/live`), 400, 'invalid_request');
      const { LIVE_INSPECTOR: _, ...without } = env;
      await expectProblem(
        await request(`/connect/${link.token}/live`, { headers: ws }, without),
        404,
        'not_found',
      );
      await expectProblem(
        await page('GET', `/connect/${'C'.repeat(32)}/live`, undefined, ws),
        404,
        'not_found',
      );

      const before = live.calls.length;
      // O fake não sabe responder 101 (o Node não cria essa resposta): a rota trata como falha.
      await expectProblem(
        await page('GET', `/connect/${link.token}/live`, undefined, ws),
        500,
        'internal_error',
      );
      const call = live.calls[before];
      expect(call?.name).toBe(
        connectObjectName(ana.tenantId, fromPublicId('clink', link.id) ?? ''),
      );
      expect(call?.path).toBe('/connect');
      const first = JSON.parse(call?.headers.get(LIVE_READY_HEADER) ?? '{}') as ConnectLiveMessage;
      expect(first).toMatchObject({
        type: 'status',
        status: 'waiting',
        connected_phone_masked: null,
      });

      await panel(ana, 'POST', `/dashboard/connect-links/${link.id}/revoke`);
      await expectProblem(
        await page('GET', `/connect/${link.token}/live`, undefined, ws),
        410,
        'connect_link_revoked',
      );
    });

    it('evento `instance.connected` do fornecedor marca o link e avisa a página', async () => {
      const instanceId = await liveInstance(ana);
      const link = await createLink(ana, instanceId);
      const event = {
        id: 'evt_0000000000000000000001',
        type: 'instance.connected',
        connected_phone: PHONE,
      } as unknown as WebhookEvent;
      const target = { tenantId: ana.tenantId, instanceId: fromPublicId('inst', instanceId) ?? '' };
      await notifyConnectLinks(db, live.namespace, target, []);
      expect(broadcasts(ana, link.id)).toEqual([]);
      await notifyConnectLinks(db, live.namespace, target, [event]);
      expect(broadcasts(ana, link.id)).toMatchObject([
        { type: 'status', status: 'connected', connected_phone_masked: PHONE_MASKED },
      ]);
      expect((await panelLink(ana, link.id)).status).toBe('connected');
      // De novo: o link já está usado, ninguém é avisado duas vezes.
      await notifyConnectLinks(db, live.namespace, target, [event]);
      expect(broadcasts(ana, link.id)).toHaveLength(1);
      // Outro tenant com o mesmo id de instância não mexe no link do A.
      await expect(
        notifyConnectLinks(db, live.namespace, { ...target, tenantId: bia.tenantId }, [event]),
      ).resolves.toBeUndefined();
    });
  });

  it('número mascarado e fechamento do WebSocket', () => {
    expect(maskPhone(PHONE)).toBe(PHONE_MASKED);
    expect(maskPhone('+551133334444')).toBe('+55 11 ••••-4444');
    expect(maskPhone('+14155550123')).toBe('+•••••••0123');
    expect(maskPhone(null)).toBeNull();
    expect(maskPhone('abc')).toBeNull();
    expect(LIVE_CLOSE_DONE).toBe(CONNECT_LIVE_CLOSE_DONE);
  });
});
