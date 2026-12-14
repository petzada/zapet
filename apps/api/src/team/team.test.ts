// Extras de agência (F7-02): membros de time e marca do link de conexão, com o app inteiro
// (Hono + Better Auth de verdade) contra o Postgres local (PGlite). O e-mail do convite e o R2
// são falsos; o fornecedor de WhatsApp é o `FakeProvider` (PLANO §1.2 regras 2 e 9).
import {
  type BrandBody,
  type BrandSubdomainCheckBody,
  type ConnectLinkCreatedBody,
  type ConnectPageBody,
  PROBLEM_CONTENT_TYPE,
  type Problem,
  type TeamBody,
  type TeamInviteCreatedBody,
  type TeamInvitePreviewBody,
} from '@zapet/contracts';
import {
  changePlan,
  createDb,
  createSubscription,
  type Db,
  issueBetaInvite,
  openSql,
} from '@zapet/db';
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
import { CLOSED_SIGNUP_FLAGS, OPEN_SIGNUP_FLAGS } from '../invites/testing.js';
import { createApiKey } from '../keys/store.js';
import type { MediaBucket, MediaObject } from '../media/config.js';
import { accentOn, contrast, sniffImage } from './brand.js';
import type { TeamInviteMessage } from './routes.js';

const BASE = 'http://localhost:8787';
const PAGE_ORIGIN = 'https://conectar.zapet.dev';

interface Session {
  cookie: string;
  tenantId: string;
  projectId: string;
}

class MemoryBucket implements MediaBucket {
  readonly objects = new Map<string, { bytes: Uint8Array; contentType?: string }>();

  async put(
    key: string,
    value: ReadableStream | ArrayBuffer | ArrayBufferView | Blob,
    options?: { httpMetadata?: { contentType?: string } },
  ): Promise<void> {
    const bytes = new Uint8Array(await new Response(value as BodyInit).arrayBuffer());
    this.objects.set(key, {
      bytes,
      ...(options?.httpMetadata?.contentType && {
        contentType: options.httpMetadata.contentType,
      }),
    });
  }

  async get(key: string): Promise<MediaObject | null> {
    const object = this.objects.get(key);
    if (!object) return null;
    return {
      body: new Response(object.bytes).body as ReadableStream,
      size: object.bytes.byteLength,
      httpMetadata: object.contentType ? { contentType: object.contentType } : {},
    };
  }

  async head(key: string): Promise<{ size: number } | null> {
    const object = this.objects.get(key);
    return object ? { size: object.bytes.byteLength } : null;
  }

  async delete(keys: string | string[]): Promise<void> {
    for (const key of Array.isArray(keys) ? keys : [keys]) this.objects.delete(key);
  }
}

/** PNG de 1×1 (bytes de verdade: o servidor confere a assinatura). */
const PNG = Uint8Array.from(
  atob(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  ),
  (ch) => ch.charCodeAt(0),
);
const SVG = new TextEncoder().encode(
  '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>',
);

describe('extras de agência (F7-02)', () => {
  let local: LocalDatabase;
  let env: Env;
  let db: Db;
  let sql: ReturnType<typeof openSql>;
  const mailer = createMemoryMailer();
  const invites: TeamInviteMessage[] = [];
  const bucket = new MemoryBucket();
  const fake = new FakeProvider();
  /** Refs no formato do fornecedor real (`zp_...`, o `CHECK` da coluna). */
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
  const deps = {
    reporter: { bindRequest: () => {}, capture: () => {} },
    logger: () => {},
    connect: { live: () => provider, rateLimit: null },
    team: {
      sendInvite: async (message: TeamInviteMessage) => {
        invites.push(message);
      },
      rateLimit: null,
    },
  };
  const app = createApp({
    ...deps,
    auth: { mailer, fetch: fakeSiteverify(), signupFlags: OPEN_SIGNUP_FLAGS },
  });
  // Cadastro fechado (beta): só entra quem tem convite. O convite de time também abre a porta.
  const closedApp = createApp({
    ...deps,
    auth: { mailer, fetch: fakeSiteverify(), signupFlags: CLOSED_SIGNUP_FLAGS },
  });

  let ip = 0;
  const request = (path: string, init?: RequestInit, target = app) => {
    const req = new Request(new URL(path, BASE), init);
    ip += 1;
    req.headers.set('cf-connecting-ip', `10.9.${Math.floor(ip / 250)}.${(ip % 250) + 1}`);
    return target.request(req, undefined, env);
  };

  const call = (session: Session | string, method: string, path: string, body?: unknown) =>
    request(path, {
      method,
      headers: {
        Cookie: typeof session === 'string' ? session : session.cookie,
        Origin: BASE,
        ...(body !== undefined && { 'Content-Type': 'application/json' }),
      },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });

  const upload = (session: Session, bytes: Uint8Array, type: string) =>
    request('/dashboard/brand/logo', {
      method: 'PUT',
      headers: { Cookie: session.cookie, Origin: BASE, 'Content-Type': type },
      body: bytes,
    });

  async function cookieFromLink(email: string): Promise<string> {
    const message = mailer.outbox.findLast((m) => m.to === email);
    if (!message) throw new Error(`nenhum e-mail para ${email}`);
    const link = new URL(message.url);
    const verified = await request(`${link.pathname}${link.search}`, { redirect: 'manual' });
    const cookie = verified.headers
      .getSetCookie()
      .map((c) => c.split(';')[0])
      .find((c) => c?.includes('session_token'));
    if (!cookie) throw new Error('login sem cookie de sessão');
    return cookie;
  }

  async function me(cookie: string) {
    const response = await request('/auth/me', { headers: { Cookie: cookie } });
    return {
      status: response.status,
      body: (await response.json()) as {
        account: { tenant_id: string; default_project_id: string; role?: string } | null;
      },
    };
  }

  async function signUp(email: string): Promise<Session> {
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
    const cookie = await cookieFromLink(email);
    const { body } = await me(cookie);
    if (!body.account) throw new Error('login sem conta');
    return {
      cookie,
      tenantId: body.account.tenant_id,
      projectId: body.account.default_project_id,
    };
  }

  /** Quem foi convidado entra pelo login comum (sem aceite de cadastro) e ainda não tem conta. */
  async function signInInvited(email: string): Promise<string> {
    const sent = await request(
      '/auth/sign-in/magic-link',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: BASE,
          'X-Turnstile-Token': TURNSTILE_TEST_TOKEN,
        },
        body: JSON.stringify({ email, callbackURL: `${BASE}/painel` }),
      },
      closedApp,
    );
    expect(sent.status).toBe(200);
    const cookie = await cookieFromLink(email);
    expect((await me(cookie)).body.account).toBeNull();
    return cookie;
  }

  async function expectProblem(response: Response, status: number, code: string) {
    expect(response.status).toBe(status);
    expect(response.headers.get('Content-Type')).toBe(PROBLEM_CONTENT_TYPE);
    const body = (await response.json()) as Problem;
    expect(body.code).toBe(code);
    return body;
  }

  async function invite(session: Session, email: string, role: 'admin' | 'member') {
    const response = await call(session, 'POST', '/dashboard/team/invites', { email, role });
    expect(response.status).toBe(201);
    return (await response.json()) as TeamInviteCreatedBody;
  }

  const tokenOf = (created: TeamInviteCreatedBody) =>
    new URL(created.url).searchParams.get('convite') ?? '';

  const accept = (cookie: string, token: string) =>
    call(cookie, 'POST', '/dashboard/team-invites/accept', {
      token,
      terms_accepted: true,
      terms_version: CURRENT_TERMS_VERSION,
    });

  /** Convida, entra e aceita. Devolve a sessão do novo membro. */
  async function join(owner: Session, email: string, role: 'admin' | 'member') {
    const created = await invite(owner, email, role);
    const cookie = await signInInvited(email);
    const accepted = await accept(cookie, tokenOf(created));
    expect(accepted.status).toBe(200);
    const { body } = await me(cookie);
    expect(body.account?.tenant_id).toBe(owner.tenantId);
    return {
      cookie,
      tenantId: owner.tenantId,
      projectId: body.account?.default_project_id ?? '',
    } satisfies Session;
  }

  let ana: Session;
  let bia: Session;
  let rui: Session;

  beforeAll(async () => {
    local = await startLocalDatabase();
    env = {
      DATABASE_URL: local.url,
      BETTER_AUTH_SECRET: `${crypto.randomUUID()}${crypto.randomUUID()}`,
      BETTER_AUTH_URL: BASE,
      AUTH_TRUSTED_ORIGINS: BASE,
      TURNSTILE_SECRET_KEY: TURNSTILE_TEST_SECRET_PASS,
      MEDIA_BUCKET: bucket as unknown as Env['MEDIA_BUCKET'],
    } as Env;
    db = createDb({ connectionString: local.url, max: 1 });
    sql = openSql(local.url, 1);
    ana = await signUp('ana@agencia.test');
    bia = await signUp('bia@outra.test');
    rui = await signUp('rui@pequeno.test');
    await createSubscription(db, ana.tenantId, { plan: 'agents_10' });
    await createSubscription(db, bia.tenantId, { plan: 'agents_10' });
    await createSubscription(db, rui.tenantId, { plan: 'agents_3' });
  }, 120_000);

  afterAll(async () => {
    await sql?.end();
    await db?.end();
    await local?.stop();
  });

  describe('membros de time', () => {
    it('abaixo do Agentes 10: 402 com o plano que libera', async () => {
      const problem = await expectProblem(
        await call(rui, 'GET', '/dashboard/team'),
        402,
        'plan_upgrade_required',
      );
      expect(problem.hint).toContain('Agentes 10');
      await expectProblem(
        await call(rui, 'POST', '/dashboard/team/invites', {
          email: 'x@pequeno.test',
          role: 'member',
        }),
        402,
        'plan_upgrade_required',
      );
    });

    it('dono vê o time só com ele e pode convidar administrador e membro', async () => {
      const response = await call(ana, 'GET', '/dashboard/team');
      expect(response.status).toBe(200);
      expect(response.headers.get('Cache-Control')).toBe('no-store');
      const team = (await response.json()) as TeamBody;
      expect(team.role).toBe('owner');
      expect(team.can_invite).toEqual(['admin', 'member']);
      expect(team.members).toHaveLength(1);
      expect(team.members[0]).toMatchObject({
        role: 'owner',
        you: true,
        email: 'ana@agencia.test',
      });
      expect(team.members[0]?.id).toMatch(/^usr_/);
    });

    it('convite valida e-mail e papel', async () => {
      await expectProblem(
        await call(ana, 'POST', '/dashboard/team/invites', { email: 'nada', role: 'member' }),
        422,
        'validation_failed',
      );
      await expectProblem(
        await call(ana, 'POST', '/dashboard/team/invites', {
          email: 'ok@agencia.test',
          role: 'owner',
        }),
        422,
        'validation_failed',
      );
      await expectProblem(
        await call(ana, 'POST', '/dashboard/team/invites', {
          email: 'ana@agencia.test',
          role: 'member',
        }),
        422,
        'validation_failed',
      );
    });

    it('membro convidado entra só com leitura; o link vale uma vez', async () => {
      const created = await invite(ana, 'carla@agencia.test', 'member');
      expect(created.id).toMatch(/^tinv_/);
      expect(created.email_sent).toBe(true);
      expect(created.status).toBe('pending');
      const sent = invites.findLast((m) => m.to === 'carla@agencia.test');
      expect(sent?.url).toBe(created.url);
      expect(sent?.roleLabel).toBe('membro');
      const token = tokenOf(created);
      expect(token).toMatch(/^[0-9A-Za-z]{32}$/);
      // Só o hash fica no banco.
      const stored = await db.withTenant(ana.tenantId, (tx) =>
        tx.query<{ token_hash: string }>(
          'SELECT token_hash FROM team_invites WHERE tenant_id = $1',
          [ana.tenantId],
        ),
      );
      expect(stored.map((r) => r.token_hash)).not.toContain(token);

      const preview = await request(`/dashboard/team-invites/${token}`);
      expect(preview.status).toBe(200);
      const previewBody = (await preview.json()) as TeamInvitePreviewBody;
      expect(previewBody.role).toBe('member');
      expect(JSON.stringify(previewBody)).not.toContain('carla@');

      // Outro e-mail não aceita o convite da Carla.
      const intruder = await invite(ana, 'davi@agencia.test', 'member');
      const daviCookie = await signInInvited('davi@agencia.test');
      await expectProblem(await accept(daviCookie, token), 422, 'validation_failed');
      await call(ana, 'POST', `/dashboard/team/invites/${intruder.id}/revoke`);

      const carla = await signInInvited('carla@agencia.test');
      // Sem aceite dos termos, não entra.
      await expectProblem(
        await call(carla, 'POST', '/dashboard/team-invites/accept', { token }),
        422,
        'validation_failed',
      );
      const accepted = await accept(carla, token);
      expect(accepted.status).toBe(200);
      expect(await accepted.json()).toMatchObject({ status: 'accepted', role: 'member' });
      const { body } = await me(carla);
      expect(body.account?.tenant_id).toBe(ana.tenantId);

      // Uso único.
      await expectProblem(await request(`/dashboard/team-invites/${token}`), 404, 'not_found');
      await expectProblem(await accept(carla, token), 404, 'not_found');

      // Lê, mas não muda nada (papel conferido no servidor).
      expect((await call(carla, 'GET', '/dashboard/team')).status).toBe(200);
      expect((await call(carla, 'GET', '/dashboard/keys')).status).toBe(200);
      const denied = await expectProblem(
        await call(carla, 'POST', '/dashboard/keys', {
          project_id: ana.projectId,
          mode: 'test',
          name: 'Da Carla',
        }),
        403,
        'permission_denied',
      );
      expect(denied.hint).toBeTruthy();
      await expectProblem(
        await call(carla, 'POST', '/dashboard/team/invites', {
          email: 'eva@agencia.test',
          role: 'member',
        }),
        403,
        'permission_denied',
      );
      await expectProblem(
        await call(carla, 'PATCH', '/dashboard/brand', { accent_color: '#0e7c66' }),
        403,
        'permission_denied',
      );
      await expectProblem(
        await call(carla, 'POST', '/dashboard/connect-links', { instance_id: 'inst_x' }),
        403,
        'permission_denied',
      );
      await expectProblem(
        await call(carla, 'POST', '/dashboard/agents', { project_id: ana.projectId }),
        403,
        'permission_denied',
      );
    });

    it('convite vencido ou cancelado não vale', async () => {
      const created = await invite(ana, 'velho@agencia.test', 'member');
      await db.withTenant(ana.tenantId, (tx) =>
        tx.query(
          `UPDATE team_invites
              SET created_at = now() - interval '3 days', expires_at = now() - interval '1 minute'
            WHERE tenant_id = $1 AND id = $2`,
          [ana.tenantId, fromPublicId('tinv', created.id)],
        ),
      );
      await expectProblem(
        await request(`/dashboard/team-invites/${tokenOf(created)}`),
        404,
        'not_found',
      );
      const team = (await (await call(ana, 'GET', '/dashboard/team')).json()) as TeamBody;
      expect(team.invites.find((i) => i.id === created.id)?.status).toBe('expired');

      const revoked = await invite(ana, 'cancelado@agencia.test', 'member');
      expect((await call(ana, 'POST', `/dashboard/team/invites/${revoked.id}/revoke`)).status).toBe(
        200,
      );
      await expectProblem(
        await request(`/dashboard/team-invites/${tokenOf(revoked)}`),
        404,
        'not_found',
      );
      await expectProblem(await request('/dashboard/team-invites/curto'), 404, 'not_found');
    });

    it('cadastro fechado: sem convite de time, a conta não nasce', async () => {
      const sent = await request(
        '/auth/sign-in/magic-link',
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Origin: BASE,
            'X-Turnstile-Token': TURNSTILE_TEST_TOKEN,
          },
          body: JSON.stringify({ email: 'ninguem@fora.test', callbackURL: `${BASE}/painel` }),
        },
        closedApp,
      );
      expect(sent.status).toBe(200);
      const message = mailer.outbox.findLast((m) => m.to === 'ninguem@fora.test');
      if (message) {
        const link = new URL(message.url);
        const verified = await request(
          `${link.pathname}${link.search}`,
          { redirect: 'manual' },
          closedApp,
        );
        const cookie = verified.headers
          .getSetCookie()
          .find((c) => c.includes('session_token=') && !c.includes('session_token=;'));
        expect(cookie).toBeUndefined();
      }
    });

    it('administrador convida e remove membro; não mexe em administrador nem troca papel', async () => {
      const dani = await join(ana, 'dani@agencia.test', 'admin');
      const team = (await (await call(dani, 'GET', '/dashboard/team')).json()) as TeamBody;
      expect(team.role).toBe('admin');
      expect(team.can_invite).toEqual(['member']);
      // Administrador opera (cria chave).
      expect(
        (
          await call(dani, 'POST', '/dashboard/keys', {
            project_id: ana.projectId,
            mode: 'test',
            name: 'Da Dani',
          })
        ).status,
      ).toBe(201);
      await expectProblem(
        await call(dani, 'POST', '/dashboard/team/invites', {
          email: 'outro-admin@agencia.test',
          role: 'admin',
        }),
        403,
        'permission_denied',
      );
      const owner = team.members.find((m) => m.role === 'owner');
      await expectProblem(
        await call(dani, 'DELETE', `/dashboard/team/members/${owner?.id}`),
        403,
        'permission_denied',
      );
      const carlaId = team.members.find((m) => m.email === 'carla@agencia.test')?.id;
      await expectProblem(
        await call(dani, 'PATCH', `/dashboard/team/members/${carlaId}`, { role: 'admin' }),
        403,
        'permission_denied',
      );
      const self = team.members.find((m) => m.you);
      await expectProblem(
        await call(dani, 'DELETE', `/dashboard/team/members/${self?.id}`),
        422,
        'validation_failed',
      );
      // Dono troca papel.
      const promoted = await call(ana, 'PATCH', `/dashboard/team/members/${carlaId}`, {
        role: 'admin',
      });
      expect(promoted.status).toBe(200);
      expect(await promoted.json()).toMatchObject({ role: 'admin' });
      await call(ana, 'PATCH', `/dashboard/team/members/${carlaId}`, { role: 'member' });
    });

    it('remover derruba as sessões e as keys do CLI da pessoa na hora', async () => {
      const edu = await join(ana, 'edu@agencia.test', 'member');
      expect((await call(edu, 'GET', '/dashboard/team')).status).toBe(200);
      const team = (await (await call(ana, 'GET', '/dashboard/team')).json()) as TeamBody;
      const eduId = team.members.find((m) => m.email === 'edu@agencia.test')?.id ?? '';
      const eduUuid = fromPublicId('usr', eduId) ?? '';
      // Uma key do `npx zapet login` aprovada pelo Edu e uma do painel criada por ele.
      const cliKey = await createApiKey(db, ana.tenantId, {
        projectId: ana.projectId,
        mode: 'test',
        name: 'CLI · notebook do Edu',
        source: 'cli',
        createdBy: eduUuid,
      });
      const panelKey = await createApiKey(db, ana.tenantId, {
        projectId: ana.projectId,
        mode: 'test',
        name: 'Integração',
        createdBy: eduUuid,
      });
      const removed = await call(ana, 'DELETE', `/dashboard/team/members/${eduId}`);
      expect(removed.status).toBe(204);
      const revoked = await db.withTenant(ana.tenantId, (tx) =>
        tx.query<{ id: string; revoked: boolean }>(
          'SELECT id, revoked_at IS NOT NULL AS revoked FROM api_keys WHERE id = ANY($1::uuid[])',
          [[cliKey.apiKey.id, panelKey.apiKey.id]],
        ),
      );
      expect(Object.fromEntries(revoked.map((r) => [r.id, r.revoked]))).toEqual({
        [cliKey.apiKey.id]: true,
        [panelKey.apiKey.id]: false,
      });
      await expectProblem(await call(edu, 'GET', '/dashboard/team'), 401, 'invalid_api_key');
      expect((await me(edu.cookie)).status).toBe(401);
      const after = (await (await call(ana, 'GET', '/dashboard/team')).json()) as TeamBody;
      expect(after.members.map((m) => m.email)).not.toContain('edu@agencia.test');
      // Remover de novo: 404.
      await expectProblem(
        await call(ana, 'DELETE', `/dashboard/team/members/${eduId}`),
        404,
        'not_found',
      );
    });

    it('beta fechado: removido do time (ou convidado que não aceitou) não cria conta própria', async () => {
      /** Login comum no app de cadastro fechado, do envio do link ao verify. */
      async function signInClosed(email: string): Promise<string> {
        const sent = await request(
          '/auth/sign-in/magic-link',
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Origin: BASE,
              'X-Turnstile-Token': TURNSTILE_TEST_TOKEN,
            },
            body: JSON.stringify({ email, callbackURL: `${BASE}/painel` }),
          },
          closedApp,
        );
        expect(sent.status).toBe(200);
        const message = mailer.outbox.findLast((m) => m.to === email);
        if (!message) throw new Error(`nenhum e-mail para ${email}`);
        const link = new URL(message.url);
        const verified = await request(
          `${link.pathname}${link.search}`,
          { redirect: 'manual' },
          closedApp,
        );
        const cookie = verified.headers
          .getSetCookie()
          .map((c) => c.split(';')[0])
          .find((c) => c?.includes('session_token=') && !c.endsWith('='));
        if (!cookie) throw new Error('login sem cookie de sessão');
        return cookie;
      }
      const closedMe = async (cookie: string) => {
        const response = await request('/auth/me', { headers: { Cookie: cookie } }, closedApp);
        expect(response.status).toBe(200);
        return (await response.json()) as { account: { tenant_id: string; role: string } | null };
      };
      const acceptTerms = (cookie: string) =>
        request(
          '/auth/terms',
          {
            method: 'POST',
            headers: { Cookie: cookie, Origin: BASE, 'Content-Type': 'application/json' },
            body: JSON.stringify({ terms_accepted: true, terms_version: CURRENT_TERMS_VERSION }),
          },
          closedApp,
        );
      const expectInviteRequired = async (response: Response) => {
        await expectProblem(response, 422, 'validation_failed');
        expect(response.headers.get('Zapet-Signup-Error')).toBe('invite_required');
      };

      // Membro removido entra de novo (a identidade de login segue existindo).
      const created = await invite(ana, 'fabi@agencia.test', 'member');
      const fabiFirst = await signInClosed('fabi@agencia.test');
      expect((await accept(fabiFirst, tokenOf(created))).status).toBe(200);
      const team = (await (await call(ana, 'GET', '/dashboard/team')).json()) as TeamBody;
      const fabiId = team.members.find((m) => m.email === 'fabi@agencia.test')?.id ?? '';
      expect((await call(ana, 'DELETE', `/dashboard/team/members/${fabiId}`)).status).toBe(204);

      const fabi = await signInClosed('fabi@agencia.test');
      expect((await closedMe(fabi)).account).toBeNull();
      // Aceitar os termos já logada não cria conta própria sem convite do beta.
      await expectInviteRequired(await acceptTerms(fabi));
      expect((await closedMe(fabi)).account).toBeNull();
      // O convite de time usado não vale de novo, e não sobra convite em aberto para o e-mail.
      await expectProblem(await accept(fabi, tokenOf(created)), 404, 'not_found');
      const [open] = await sql.unsafe('SELECT app.has_open_team_invite($1) AS ok', [
        'fabi@agencia.test',
      ]);
      expect(open?.ok).toBe(false);
      // Nem cadastro novo pelo mesmo e-mail: sem convite do beta, recusa.
      const signup = await request(
        '/auth/signup/magic-link',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Origin: BASE },
          body: JSON.stringify({
            email: 'fabi@agencia.test',
            terms_accepted: true,
            terms_version: CURRENT_TERMS_VERSION,
            turnstile_token: TURNSTILE_TEST_TOKEN,
          }),
        },
        closedApp,
      );
      await expectInviteRequired(signup);

      // Convidada ao time que ainda não aceitou também não vira dona de conta pelos termos.
      const pending = await invite(ana, 'gil@agencia.test', 'member');
      const gil = await signInClosed('gil@agencia.test');
      await expectInviteRequired(await acceptTerms(gil));
      expect((await accept(gil, tokenOf(pending))).status).toBe(200);
      expect((await closedMe(gil)).account?.tenant_id).toBe(ana.tenantId);

      // Com convite do beta para o e-mail, a removida ganha conta própria (e o convite é usado).
      await issueBetaInvite(sql, { email: 'fabi@agencia.test' });
      const own = await acceptTerms(fabi);
      expect(own.status).toBe(200);
      const ownAccount = (await closedMe(fabi)).account;
      expect(ownAccount?.role).toBe('owner');
      expect(ownAccount?.tenant_id).not.toBe(ana.tenantId);
      const [stillOpen] = await sql.unsafe('SELECT app.has_open_beta_invite($1) AS ok', [
        'fabi@agencia.test',
      ]);
      expect(stillOpen?.ok).toBe(false);
    });

    it('convite de time de conta suspensa não abre o login no beta fechado', async () => {
      const created = await invite(bia, 'hel@outra.test', 'member');
      expect(created.status).toBe('pending');
      const ok = async () =>
        (await sql.unsafe('SELECT app.has_open_team_invite($1) AS ok', ['hel@outra.test']))[0]?.ok;
      expect(await ok()).toBe(true);
      const setStatus = (status: string) =>
        db.withTenant(bia.tenantId, (tx) =>
          tx.query('UPDATE tenants SET status = $2 WHERE id = $1', [bia.tenantId, status]),
        );
      await setStatus('suspended');
      try {
        expect(await ok()).toBe(false);
      } finally {
        await setStatus('active');
      }
      await call(bia, 'POST', `/dashboard/team/invites/${created.id}/revoke`);
    });

    it('tenant B não vê nem mexe no time de A', async () => {
      const teamA = (await (await call(ana, 'GET', '/dashboard/team')).json()) as TeamBody;
      const teamB = (await (await call(bia, 'GET', '/dashboard/team')).json()) as TeamBody;
      expect(teamB.members.map((m) => m.email)).toEqual(['bia@outra.test']);
      expect(teamB.invites).toEqual([]);
      const carla = teamA.members.find((m) => m.email === 'carla@agencia.test');
      await expectProblem(
        await call(bia, 'DELETE', `/dashboard/team/members/${carla?.id}`),
        404,
        'not_found',
      );
      await expectProblem(
        await call(bia, 'PATCH', `/dashboard/team/members/${carla?.id}`, { role: 'admin' }),
        404,
        'not_found',
      );
      const pending = teamA.invites[0];
      if (pending) {
        await expectProblem(
          await call(bia, 'POST', `/dashboard/team/invites/${pending.id}/revoke`),
          404,
          'not_found',
        );
      }
    });

    it('conta que desce de degrau: membro recebe 402; dono segue entrando', async () => {
      const team = (await (await call(ana, 'GET', '/dashboard/team')).json()) as TeamBody;
      expect(team.members.length).toBeGreaterThan(1);
      const created = await invite(ana, 'tarde@agencia.test', 'member');
      await changePlan(db, ana.tenantId, { plan: 'agents_3' });
      try {
        const carlaCookie = (await signInAgain('carla@agencia.test')) ?? '';
        await expectProblem(
          await call(carlaCookie, 'GET', '/dashboard/keys'),
          402,
          'plan_upgrade_required',
        );
        expect((await call(ana, 'GET', '/dashboard/keys')).status).toBe(200);
        await expectProblem(
          await call(ana, 'GET', '/dashboard/team'),
          402,
          'plan_upgrade_required',
        );
        // O convite aberto também não vale mais enquanto a conta estiver abaixo.
        const cookie = await signInInvited('tarde@agencia.test');
        await expectProblem(await accept(cookie, tokenOf(created)), 402, 'plan_upgrade_required');
      } finally {
        await changePlan(db, ana.tenantId, { plan: 'agents_10' });
      }
    });

    async function signInAgain(email: string): Promise<string> {
      const sent = await request('/auth/sign-in/magic-link', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: BASE,
          'X-Turnstile-Token': TURNSTILE_TEST_TOKEN,
        },
        body: JSON.stringify({ email, callbackURL: `${BASE}/painel` }),
      });
      expect(sent.status).toBe(200);
      return cookieFromLink(email);
    }
  });

  describe('marca do link de conexão', () => {
    it('cor e logo: funções puras', () => {
      expect(sniffImage(PNG)).toBe('image/png');
      expect(sniffImage(SVG)).toBeNull();
      expect(contrast('#ffffff', '#000000')).toBeCloseTo(21, 0);
      expect(accentOn('#0e7c66')).toEqual({ on: '#ffffff', usable: true });
      expect(accentOn('#ffeb3b')).toEqual({ on: '#121212', usable: true });
      expect(accentOn('#888888').usable).toBe(true);
      expect(accentOn('#777777').usable).toBe(false);
    });

    it('abaixo do Agentes 3: 402', async () => {
      const lone = await signUp('lu@sozinha.test');
      await createSubscription(db, lone.tenantId, { plan: 'agents_1' });
      const problem = await expectProblem(
        await call(lone, 'GET', '/dashboard/brand'),
        402,
        'plan_upgrade_required',
      );
      expect(problem.hint).toContain('Agentes 3');
    });

    it('Agentes 3 grava nome e cor validados', async () => {
      const empty = (await (await call(rui, 'GET', '/dashboard/brand')).json()) as BrandBody;
      expect(empty).toMatchObject({ display_name: null, accent_color: null, logo: null });
      expect(empty.subdomain).toBeNull();
      for (const accent_color of ['red', '#fff', '#12345g', 'url(x)']) {
        await expectProblem(
          await call(rui, 'PATCH', '/dashboard/brand', { accent_color }),
          422,
          'validation_failed',
        );
      }
      await expectProblem(
        await call(rui, 'PATCH', '/dashboard/brand', { display_name: '<b>x</b>' }),
        422,
        'validation_failed',
      );
      const saved = await call(rui, 'PATCH', '/dashboard/brand', {
        display_name: 'Agência Pixel',
        accent_color: '#0E7C66',
      });
      expect(saved.status).toBe(200);
      expect(await saved.json()).toMatchObject({
        display_name: 'Agência Pixel',
        accent_color: '#0e7c66',
        accent_on: '#ffffff',
        accent_usable: true,
      });
    });

    it('logo: recusa SVG, tipo trocado e arquivo grande; aceita PNG e serve com nosniff', async () => {
      await expectProblem(await upload(rui, SVG, 'image/svg+xml'), 422, 'validation_failed');
      await expectProblem(await upload(rui, SVG, 'image/png'), 422, 'validation_failed');
      await expectProblem(await upload(rui, PNG, 'image/jpeg'), 422, 'validation_failed');
      const big = new Uint8Array(300 * 1024);
      big.set(PNG);
      await expectProblem(await upload(rui, big, 'image/png'), 422, 'validation_failed');
      expect(bucket.objects.size).toBe(0);

      const ok = await upload(rui, PNG, 'image/png');
      expect(ok.status).toBe(200);
      const body = (await ok.json()) as BrandBody;
      expect(body.logo).toMatchObject({ type: 'image/png', size: PNG.byteLength });
      expect([...bucket.objects.keys()][0]).toMatch(
        new RegExp(`^brand-logos/${rui.tenantId}/[0-9a-f-]{36}$`),
      );
      const served = await call(rui, 'GET', '/dashboard/brand/logo');
      expect(served.status).toBe(200);
      expect(served.headers.get('Content-Type')).toBe('image/png');
      expect(served.headers.get('X-Content-Type-Options')).toBe('nosniff');
      expect(served.headers.get('Content-Security-Policy')).toBe("default-src 'none'; sandbox");
      expect(served.headers.get('Content-Disposition')).toBe('inline; filename="logo.png"');
      expect(new Uint8Array(await served.arrayBuffer())).toEqual(PNG);

      // Trocar o logo apaga o anterior.
      const again = await upload(rui, PNG, 'image/png');
      expect(again.status).toBe(200);
      expect(bucket.objects.size).toBe(1);
    });

    it('membro não muda a marca; tenant B não vê a de A', async () => {
      const brandB = (await (await call(bia, 'GET', '/dashboard/brand')).json()) as BrandBody;
      expect(brandB.display_name).toBeNull();
      expect(brandB.logo).toBeNull();
    });

    it('a página do link mostra a marca no Agentes 3+ e some abaixo', async () => {
      const { ref } = await provider.create();
      const [row] = await db.withTenant(rui.tenantId, (tx) =>
        tx.query<{ id: string }>(
          `INSERT INTO instances (tenant_id, project_id, mode, name, status, provider_instance_name)
           VALUES ($1, $2, 'live', 'Clínica', 'created', $3) RETURNING id`,
          [rui.tenantId, fromPublicId('proj', rui.projectId), ref],
        ),
      );
      const created = await call(rui, 'POST', '/dashboard/connect-links', {
        instance_id: toPublicId('inst', String(row?.id)),
      });
      expect(created.status).toBe(201);
      const link = (await created.json()) as ConnectLinkCreatedBody;
      expect(link.url.startsWith(`${PAGE_ORIGIN}/`)).toBe(true);

      const page = async () => {
        const response = await request(`/connect/${link.token}`, {
          headers: { Origin: PAGE_ORIGIN },
        });
        expect(response.status).toBe(200);
        return (await response.json()) as ConnectPageBody;
      };
      const branded = await page();
      expect(branded.brand).toMatchObject({
        name: 'Agência Pixel',
        accent_color: '#0e7c66',
        accent_on: '#ffffff',
      });
      const logoUrl = new URL(branded.brand?.logo_url ?? '');
      expect(logoUrl.pathname).toBe(`/connect/${link.token}/logo`);
      const logo = await request(`${logoUrl.pathname}${logoUrl.search}`);
      expect(logo.status).toBe(200);
      expect(logo.headers.get('Content-Type')).toBe('image/png');
      expect(logo.headers.get('X-Content-Type-Options')).toBe('nosniff');
      expect(logo.headers.get('Content-Security-Policy')).toContain("default-src 'none'");

      // Cor sem contraste: a página fica com a cor do Zapet.
      await call(rui, 'PATCH', '/dashboard/brand', { accent_color: '#777777' });
      expect((await page()).brand).toMatchObject({ accent_color: null, accent_on: null });
      await call(rui, 'PATCH', '/dashboard/brand', { accent_color: '#0e7c66' });

      // Abaixo do Agentes 3: sem marca e sem logo.
      await changePlan(db, rui.tenantId, { plan: 'agents_1' });
      try {
        expect((await page()).brand).toBeNull();
        await expectProblem(await request(`/connect/${link.token}/logo`), 404, 'not_found');
      } finally {
        await changePlan(db, rui.tenantId, { plan: 'agents_3' });
      }
    });
  });
  describe('endereço da agência em <slug>.zapet.dev (F7-02b)', () => {
    const check = async (session: Session, slug: string) => {
      const response = await call(
        session,
        'GET',
        `/dashboard/brand/subdomain/check?slug=${encodeURIComponent(slug)}`,
      );
      expect(response.status).toBe(200);
      return (await response.json()) as BrandSubdomainCheckBody;
    };
    const claim = (session: Session, slug: unknown) =>
      call(session, 'PUT', '/dashboard/brand/subdomain', { slug });

    async function linkFor(session: Session) {
      const { ref } = await provider.create();
      const [row] = await db.withTenant(session.tenantId, (tx) =>
        tx.query<{ id: string }>(
          `INSERT INTO instances (tenant_id, project_id, mode, name, status, provider_instance_name)
           VALUES ($1, $2, 'live', 'Loja', 'created', $3) RETURNING id`,
          [session.tenantId, fromPublicId('proj', session.projectId), ref],
        ),
      );
      const created = await call(session, 'POST', '/dashboard/connect-links', {
        instance_id: toPublicId('inst', String(row?.id)),
      });
      expect(created.status).toBe(201);
      return (await created.json()) as ConnectLinkCreatedBody;
    }

    const open = (token: string, origin?: string) =>
      request(`/connect/${token}`, origin ? { headers: { Origin: origin } } : undefined);

    it('abaixo do Agentes 3: 402 com o plano que libera', async () => {
      const lone = await signUp('leo@sozinho.test');
      await createSubscription(db, lone.tenantId, { plan: 'agents_1' });
      const problem = await expectProblem(
        await claim(lone, 'leo-pets'),
        402,
        'plan_upgrade_required',
      );
      expect(problem.hint).toContain('Agentes 3');
      await expectProblem(
        await call(lone, 'GET', '/dashboard/brand/subdomain/check?slug=leo-pets'),
        402,
        'plan_upgrade_required',
      );
    });

    it('formato e reservados: recusa com problem+json; a consulta diz o porquê', async () => {
      for (const slug of [
        'ab',
        '-pixel',
        'pixel-',
        'pi--xel',
        'pixel.com',
        'píxel',
        'a'.repeat(31),
        42,
      ]) {
        await expectProblem(await claim(rui, slug), 422, 'validation_failed');
      }
      for (const slug of [
        'api',
        'app',
        'docs',
        'connect',
        'conectar',
        'www',
        'mail',
        'status',
        'admin',
        'auth',
        'clientes',
        'zapet',
        'media',
        'mcp',
        'pagar',
        'send',
      ]) {
        const problem = await expectProblem(await claim(rui, slug), 422, 'validation_failed');
        expect(problem.detail).toContain('reservado');
        expect((await check(rui, slug)).reason).toBe('reserved');
      }
      expect(await check(rui, ' Pixel ')).toEqual({
        slug: 'pixel',
        available: true,
        current: false,
        reason: null,
        url: 'https://pixel.zapet.dev',
      });
      expect((await check(rui, 'pi--xel')).reason).toBe('invalid');
    });

    it('único no Zapet: o de A não serve para B; tenant B não vê o endereço de A', async () => {
      const saved = await claim(rui, 'Pixel');
      expect(saved.status).toBe(200);
      expect(((await saved.json()) as BrandBody).subdomain).toEqual({
        slug: 'pixel',
        url: 'https://pixel.zapet.dev',
      });
      expect(await check(rui, 'pixel')).toMatchObject({ available: true, current: true });

      expect(await check(bia, 'pixel')).toMatchObject({ available: false, reason: 'taken' });
      await expectProblem(await claim(bia, 'pixel'), 422, 'validation_failed');
      const brandB = (await (await call(bia, 'GET', '/dashboard/brand')).json()) as BrandBody;
      expect(brandB.subdomain).toBeNull();
    });

    it('troca: o antigo fica em quarentena (da conta, fora do alcance das outras) e pode voltar', async () => {
      expect((await claim(rui, 'pixel-sp')).status).toBe(200);
      expect(await check(bia, 'pixel')).toMatchObject({ available: false, reason: 'taken' });
      await expectProblem(await claim(bia, 'pixel'), 422, 'validation_failed');
      // A própria conta pode voltar ao antigo durante a quarentena.
      expect(await check(rui, 'pixel')).toMatchObject({ available: true, current: false });
      expect((await claim(rui, 'pixel')).status).toBe(200);
      expect(await check(rui, 'pixel-sp')).toMatchObject({ available: true, current: false });
      expect(await check(bia, 'pixel-sp')).toMatchObject({ available: false, reason: 'taken' });

      // Passados 30 dias, outra conta pode usar.
      await db.withTenant(rui.tenantId, (tx) =>
        tx.query(
          `UPDATE connect_subdomains SET created_at = now() - interval '60 days',
                  released_at = now() - interval '31 days'
            WHERE tenant_id = $1 AND slug = 'pixel-sp'`,
          [rui.tenantId],
        ),
      );
      expect(await check(bia, 'pixel-sp')).toMatchObject({ available: true, reason: null });
      expect((await claim(bia, 'pixel-sp')).status).toBe(200);
      expect(await check(rui, 'pixel-sp')).toMatchObject({ available: false, reason: 'taken' });
    });

    it('o link sai no endereço da agência e só vale nele: o de A em b.zapet.dev dá 404', async () => {
      const link = await linkFor(rui);
      expect(link.url).toBe(`https://pixel.zapet.dev/${link.token}`);

      const own = await open(link.token, 'https://pixel.zapet.dev');
      expect(own.status).toBe(200);
      expect(own.headers.get('Access-Control-Allow-Origin')).toBe('https://pixel.zapet.dev');
      expect(own.headers.get('Access-Control-Allow-Credentials')).toBeNull();
      expect(((await own.json()) as ConnectPageBody).brand).toMatchObject({
        name: 'Agência Pixel',
      });

      // Endereço de outra conta (B tem `pixel-sp`) e endereço de ninguém: 404, como token inexistente.
      await expectProblem(await open(link.token, 'https://pixel-sp.zapet.dev'), 404, 'not_found');
      await expectProblem(await open(link.token, 'https://ninguem.zapet.dev'), 404, 'not_found');
      await expectProblem(
        await request(`/connect/${link.token}/qr`, {
          method: 'POST',
          headers: { Origin: 'https://pixel-sp.zapet.dev' },
        }),
        404,
        'not_found',
      );
      // O link de B também não abre no endereço de A.
      const linkB = await linkFor(bia);
      expect(linkB.url).toBe(`https://pixel-sp.zapet.dev/${linkB.token}`);
      await expectProblem(await open(linkB.token, 'https://pixel.zapet.dev'), 404, 'not_found');
      expect((await open(linkB.token, 'https://pixel-sp.zapet.dev')).status).toBe(200);

      // Na página do Zapet (e sem origem, como a imagem do logo), vale como antes.
      expect((await open(link.token, PAGE_ORIGIN)).status).toBe(200);
      expect((await open(link.token)).status).toBe(200);
    });

    it('CORS da página: só https://<slug>.zapet.dev de um nível, sem credenciais', async () => {
      const preflight = (origin: string) =>
        request('/connect/x/qr', {
          method: 'OPTIONS',
          headers: { Origin: origin, 'Access-Control-Request-Method': 'POST' },
        });
      const ok = await preflight('https://pixel.zapet.dev');
      expect(ok.status).toBe(204);
      expect(ok.headers.get('Access-Control-Allow-Origin')).toBe('https://pixel.zapet.dev');
      expect(ok.headers.get('Access-Control-Allow-Credentials')).toBeNull();
      for (const origin of [
        'http://pixel.zapet.dev',
        'https://pixel.zapet.dev:8443',
        'https://a.pixel.zapet.dev',
        'https://pixel.zapet.dev.evil.test',
        'https://pixelzapet.dev',
        'https://api.zapet.dev',
        'https://pi--xel.zapet.dev',
        'https://zapet.dev',
      ]) {
        const denied = await preflight(origin);
        expect(denied.headers.get('Access-Control-Allow-Origin'), origin).toBeNull();
      }
    });

    it('tirar o endereço: os links novos voltam para conectar.zapet.dev; os já enviados seguem', async () => {
      const before = await linkFor(rui);
      const removed = await call(rui, 'DELETE', '/dashboard/brand/subdomain');
      expect(removed.status).toBe(200);
      expect(((await removed.json()) as BrandBody).subdomain).toBeNull();
      const after = await linkFor(rui);
      expect(after.url).toBe(`${PAGE_ORIGIN}/${after.token}`);
      // Em quarentena, o endereço ainda é da conta: o link enviado nele continua abrindo.
      expect((await open(after.token, 'https://pixel.zapet.dev')).status).toBe(200);
      expect(before.url.startsWith('https://pixel.zapet.dev/')).toBe(true);
    });
  });
});
