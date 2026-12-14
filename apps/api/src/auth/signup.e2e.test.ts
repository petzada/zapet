// E2E do "Pronto quando" da F2-01: cadastro por link mágico cria tenant + projeto padrão + aceite
// com versão. App inteiro (Hono + Better Auth de verdade) contra o Postgres local (PGlite), com
// e-mail falso e o siteverify do Turnstile falso, seguindo as chaves de teste públicas.
import { PROBLEM_CONTENT_TYPE, type Problem } from '@zapet/contracts';
import { createDb, type Db } from '@zapet/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import type { Env } from '../env.js';
import { fromPublicId } from '../ids.js';
import { OPEN_SIGNUP_FLAGS } from '../invites/testing.js';
import type { LogEntry } from '../log.js';
import { createMemoryMailer } from './mailer.js';
import { CURRENT_TERMS_VERSION } from './terms.js';
import { type LocalDatabase, startLocalDatabase } from './testing/harness.js';
import { fakeSiteverify } from './testing/siteverify.js';
import {
  TURNSTILE_TEST_SECRET_FAIL,
  TURNSTILE_TEST_SECRET_PASS,
  TURNSTILE_TEST_TOKEN,
} from './turnstile.js';

const BASE = 'http://localhost:8787';

interface Me {
  user: { id: string; email: string; email_verified: boolean };
  account: {
    tenant_id: string;
    user_id: string;
    role: string;
    tenant_status: string;
    default_project_id: string;
  } | null;
  terms: {
    current_version: string;
    accepted_version: string | null;
    accepted_at: string | null;
    needs_acceptance: boolean;
  };
}

describe('E2E: cadastro por link mágico (F2-01)', () => {
  let local: LocalDatabase;
  let db: Db;
  let env: Env;
  const mailer = createMemoryMailer();
  const siteverify = fakeSiteverify();
  const logs: LogEntry[] = [];
  const provisionErrors: unknown[] = [];

  const app = createApp({
    reporter: { bindRequest: () => {}, capture: () => {} },
    logger: (entry) => logs.push(entry),
    auth: {
      mailer,
      fetch: siteverify,
      validateSchema: true,
      onProvisionError: (error) => provisionErrors.push(error),
      signupFlags: OPEN_SIGNUP_FLAGS,
    },
  });

  // Cada requisição vem de um IP diferente, para o limite de tentativas não misturar os testes.
  let ip = 0;
  const request = (path: string, init?: RequestInit, envOverride?: Env) => {
    const req = new Request(new URL(path, BASE), init);
    if (!req.headers.has('cf-connecting-ip')) {
      ip += 1;
      req.headers.set('cf-connecting-ip', `10.0.${Math.floor(ip / 250)}.${(ip % 250) + 1}`);
    }
    return app.request(req, undefined, envOverride ?? env);
  };

  const signup = (body: Record<string, unknown>, envOverride?: Env) =>
    request(
      '/auth/signup/magic-link',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: BASE },
        body: JSON.stringify(body),
      },
      envOverride,
    );

  const validSignup = (email: string) => ({
    email,
    terms_accepted: true,
    terms_version: CURRENT_TERMS_VERSION,
    turnstile_token: TURNSTILE_TEST_TOKEN,
    callback_url: `${BASE}/painel`,
  });

  /** Abre o link do e-mail como o navegador e devolve o cookie de sessão. */
  async function clickMagicLink(email: string): Promise<string> {
    const message = mailer.outbox.findLast((m) => m.to === email);
    if (!message) throw new Error(`nenhum e-mail para ${email}`);
    const link = new URL(message.url);
    expect(link.origin).toBe(BASE);
    expect(link.pathname).toBe('/auth/magic-link/verify');
    const response = await request(`${link.pathname}${link.search}`, { redirect: 'manual' });
    expect(response.status).toBe(302);
    expect(response.headers.get('Location')).toBe(`${BASE}/painel`);
    const cookies = response.headers.getSetCookie().map((c) => c.split(';')[0]);
    const session = cookies.find((c) => c?.includes('session_token'));
    if (!session) throw new Error('login sem cookie de sessão');
    return session;
  }

  async function me(cookie: string): Promise<Me> {
    const response = await request('/auth/me', { headers: { Cookie: cookie } });
    expect(response.status).toBe(200);
    return (await response.json()) as Me;
  }

  async function expectProblem(response: Response, status: number, code: string) {
    expect(response.status).toBe(status);
    expect(response.headers.get('Content-Type')).toBe(PROBLEM_CONTENT_TYPE);
    const body = (await response.json()) as Problem;
    expect(body.code).toBe(code);
    expect(body.request_id).toMatch(/^req_[A-Za-z0-9]{20}$/);
    return body;
  }

  beforeAll(async () => {
    local = await startLocalDatabase();
    db = createDb({ connectionString: local.url, max: 1 });
    env = {
      DATABASE_URL: local.url,
      // Segredo gerado na hora: nada de valor fixo no repositório.
      BETTER_AUTH_SECRET: `${crypto.randomUUID()}${crypto.randomUUID()}`,
      BETTER_AUTH_URL: BASE,
      TURNSTILE_SECRET_KEY: TURNSTILE_TEST_SECRET_PASS,
    };
  }, 60_000);

  afterAll(async () => {
    await db?.end();
    await local?.stop();
  });

  it('link mágico cria tenant + projeto padrão + aceite com versão', async () => {
    const email = 'ana@exemplo.test';
    const sent = await signup(validSignup(email));
    expect(sent.status).toBe(202);
    expect(await sent.json()).toEqual({ status: 'sent' });
    expect(mailer.outbox.filter((m) => m.to === email)).toHaveLength(1);
    // O siteverify recebeu o token e o secret do Worker.
    expect(siteverify.calls.at(-1)?.get('response')).toBe(TURNSTILE_TEST_TOKEN);

    const cookie = await clickMagicLink(email);
    expect(provisionErrors).toEqual([]);

    const body = await me(cookie);
    expect(body.user).toMatchObject({ email, email_verified: true });
    expect(body.account).toMatchObject({ role: 'owner', tenant_status: 'active' });
    expect(body.terms).toMatchObject({
      current_version: CURRENT_TERMS_VERSION,
      accepted_version: CURRENT_TERMS_VERSION,
      needs_acceptance: false,
    });
    const account = body.account;
    if (!account) throw new Error('sem conta');

    // O que ficou gravado no banco, lido na transação do tenant (RLS ligada).
    const rows = await db.withTenant(account.tenant_id, async (tx) => ({
      tenants: await tx.query('SELECT id, status FROM tenants WHERE id = $1', [account.tenant_id]),
      users: await tx.query(
        'SELECT id, email, role, auth_user_id FROM users WHERE tenant_id = $1',
        [account.tenant_id],
      ),
      projects: await tx.query('SELECT id, name, is_default FROM projects WHERE tenant_id = $1', [
        account.tenant_id,
      ]),
      terms: await tx.query<{ terms_version: string; context: string; accepted_at: Date }>(
        'SELECT terms_version, context, accepted_at FROM terms_acceptances WHERE tenant_id = $1',
        [account.tenant_id],
      ),
    }));
    expect(rows.tenants).toEqual([{ id: account.tenant_id, status: 'active' }]);
    expect(rows.users).toEqual([
      { id: account.user_id, email, role: 'owner', auth_user_id: body.user.id },
    ]);
    expect(rows.projects).toEqual([
      {
        id: fromPublicId('proj', account.default_project_id),
        name: 'Projeto padrão',
        is_default: true,
      },
    ]);
    expect(rows.terms).toHaveLength(1);
    expect(rows.terms[0]).toMatchObject({
      terms_version: CURRENT_TERMS_VERSION,
      context: 'signup',
    });
    // A data gravada é a do clique no cadastro, não a do login.
    expect(rows.terms[0]?.accepted_at).toBeInstanceOf(Date);
    expect(body.terms.accepted_at).toBe(rows.terms[0]?.accepted_at.toISOString());
  });

  it('o 2º login não cria outra conta', async () => {
    const email = 'bia@exemplo.test';
    await signup(validSignup(email));
    const first = await me(await clickMagicLink(email));

    const again = await request('/auth/sign-in/magic-link', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: BASE,
        'X-Turnstile-Token': TURNSTILE_TEST_TOKEN,
      },
      body: JSON.stringify({ email, callbackURL: `${BASE}/painel` }),
    });
    expect(again.status).toBe(200);
    const second = await me(await clickMagicLink(email));
    expect(second.account?.tenant_id).toBe(first.account?.tenant_id);
  });

  it('o tenant B não vê nada do tenant A', async () => {
    const a = await me(await clickAfterSignup('carla@exemplo.test'));
    const b = await me(await clickAfterSignup('davi@exemplo.test'));
    if (!a.account || !b.account) throw new Error('sem conta');
    expect(a.account.tenant_id).not.toBe(b.account.tenant_id);
    const seen = await db.withTenant(b.account.tenant_id, async (tx) => ({
      tenants: await tx.query('SELECT id FROM tenants'),
      projects: await tx.query('SELECT tenant_id FROM projects'),
      terms: await tx.query('SELECT tenant_id FROM terms_acceptances'),
      users: await tx.query('SELECT tenant_id FROM users'),
    }));
    expect(seen.tenants).toEqual([{ id: b.account.tenant_id }]);
    for (const rows of [seen.projects, seen.terms, seen.users]) {
      expect(rows.every((r) => r.tenant_id === b.account?.tenant_id)).toBe(true);
    }
  });

  async function clickAfterSignup(email: string): Promise<string> {
    expect((await signup(validSignup(email))).status).toBe(202);
    return clickMagicLink(email);
  }

  it('sem aceite dos termos, recusa e não envia e-mail', async () => {
    const before = mailer.outbox.length;
    for (const body of [
      { ...validSignup('e@exemplo.test'), terms_accepted: false },
      { ...validSignup('e@exemplo.test'), terms_accepted: 'true' },
      { ...validSignup('e@exemplo.test'), terms_version: undefined },
    ]) {
      await expectProblem(await signup(body), 422, 'validation_failed');
    }
    const old = await expectProblem(
      await signup({ ...validSignup('e@exemplo.test'), terms_version: '2000-01-01' }),
      422,
      'validation_failed',
    );
    expect(old.hint).toContain(CURRENT_TERMS_VERSION);
    expect(mailer.outbox.length).toBe(before);
  });

  it('Turnstile inválido ou ausente recusa o cadastro e o login', async () => {
    const before = mailer.outbox.length;
    await expectProblem(
      await signup({ ...validSignup('f@exemplo.test'), turnstile_token: 'forjado' }),
      422,
      'validation_failed',
    );
    await expectProblem(
      await signup({ ...validSignup('f@exemplo.test'), turnstile_token: undefined }),
      422,
      'validation_failed',
    );
    await expectProblem(
      await signup(validSignup('f@exemplo.test'), {
        ...env,
        TURNSTILE_SECRET_KEY: TURNSTILE_TEST_SECRET_FAIL,
      }),
      422,
      'validation_failed',
    );
    const login = await request('/auth/sign-in/magic-link', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: BASE },
      body: JSON.stringify({ email: 'f@exemplo.test' }),
    });
    await expectProblem(login, 422, 'validation_failed');
    expect(mailer.outbox.length).toBe(before);
  });

  it('e-mail inválido e corpo ilegível viram problem+json', async () => {
    await expectProblem(await signup(validSignup('nao-e-email')), 422, 'validation_failed');
    const broken = await request('/auth/signup/magic-link', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{',
    });
    await expectProblem(broken, 400, 'invalid_request');
  });

  it('login sem cadastro fica sem conta até aceitar os termos', async () => {
    const email = 'gil@exemplo.test';
    const login = await request('/auth/sign-in/magic-link', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: BASE,
        'X-Turnstile-Token': TURNSTILE_TEST_TOKEN,
      },
      body: JSON.stringify({ email, callbackURL: `${BASE}/painel` }),
    });
    expect(login.status).toBe(200);
    const cookie = await clickMagicLink(email);
    const before = await me(cookie);
    expect(before.account).toBeNull();
    expect(before.terms.needs_acceptance).toBe(true);

    await expectProblem(
      await request('/auth/terms', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookie, Origin: BASE },
        body: JSON.stringify({ terms_accepted: false, terms_version: CURRENT_TERMS_VERSION }),
      }),
      422,
      'validation_failed',
    );
    const accepted = await request('/auth/terms', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie, Origin: BASE },
      body: JSON.stringify({ terms_accepted: true, terms_version: CURRENT_TERMS_VERSION }),
    });
    expect(accepted.status).toBe(200);
    const after = (await accepted.json()) as Me;
    expect(after.account?.default_project_id).toEqual(expect.any(String));
    expect(after.terms).toMatchObject({
      accepted_version: CURRENT_TERMS_VERSION,
      needs_acceptance: false,
    });
  });

  it('sem sessão, /auth/me responde 401 em problem+json', async () => {
    const body = await expectProblem(await request('/auth/me'), 401, 'invalid_api_key');
    expect(body.detail).toContain('Sessão');
  });

  it('o link mágico só vale uma vez', async () => {
    const email = 'hugo@exemplo.test';
    await signup(validSignup(email));
    await clickMagicLink(email);
    const message = mailer.outbox.findLast((m) => m.to === email);
    const link = new URL(String(message?.url));
    const reused = await request(`${link.pathname}${link.search}`, { redirect: 'manual' });
    expect(
      reused.headers
        .getSetCookie()
        .some((c) => c.includes('session_token=') && !c.includes('Max-Age=0')),
    ).toBe(false);
  });

  it('Google: cadastro devolve a URL do OAuth e o aceite segue pelo cookie até o 1º login', async () => {
    const googleEnv: Env = {
      ...env,
      GOOGLE_CLIENT_ID: 'id-de-teste.apps.googleusercontent.com',
      GOOGLE_CLIENT_SECRET: 'segredo-de-teste',
    };
    const disabled = await request('/auth/signup/google', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: BASE },
      body: JSON.stringify({ ...validSignup('x@exemplo.test'), email: undefined }),
    });
    await expectProblem(disabled, 404, 'not_found');

    const started = await request(
      '/auth/signup/google',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: BASE },
        body: JSON.stringify({ ...validSignup('x@exemplo.test'), email: undefined }),
      },
      googleEnv,
    );
    expect(started.status).toBe(200);
    const { url } = (await started.json()) as { url: string };
    const oauth = new URL(url);
    expect(oauth.hostname).toBe('accounts.google.com');
    expect(oauth.searchParams.get('redirect_uri')).toBe(`${BASE}/auth/callback/google`);
    const consent = started.headers
      .getSetCookie()
      .find((c) => c.startsWith('zapet_signup_consent='));
    expect(consent).toContain('HttpOnly');
    expect(consent).toContain('Path=/auth');

    // O callback do Google não roda aqui; o login chega por link mágico, sem cadastro próprio,
    // e o aceite vem só do cookie (é o caminho do callback do Google).
    const email = 'google@exemplo.test';
    await request('/auth/sign-in/magic-link', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: BASE,
        'X-Turnstile-Token': TURNSTILE_TEST_TOKEN,
      },
      body: JSON.stringify({ email, callbackURL: `${BASE}/painel` }),
    });
    const session = await clickMagicLink(email);
    const response = await request('/auth/me', {
      headers: { Cookie: `${session}; ${String(consent).split(';')[0]}` },
    });
    const body = (await response.json()) as Me;
    expect(body.account?.default_project_id).toEqual(expect.any(String));
    expect(body.terms.accepted_version).toBe(CURRENT_TERMS_VERSION);
  });

  it('cookie da sessão é host-only; com AUTH_COOKIE_DOMAIN, entrar, /auth/me e sair apagam o velho', async () => {
    const legacyEnv: Env = { ...env, AUTH_COOKIE_DOMAIN: 'zapet.test' };
    const expiresLegacy = (cookies: string[], name: string) =>
      cookies.some(
        (c) =>
          c.startsWith(`${name}=;`) && c.includes('Domain=zapet.test') && c.includes('Max-Age=0'),
      );
    const email = 'cookie@exemplo.test';
    expect((await signup(validSignup(email), legacyEnv)).status).toBe(202);
    const message = mailer.outbox.findLast((m) => m.to === email);
    const link = new URL(String(message?.url));

    // Entrar: o cookie novo não tem `Domain` (não vai para <slug>.zapet.dev) e o velho expira.
    const verified = await request(
      `${link.pathname}${link.search}`,
      { redirect: 'manual' },
      legacyEnv,
    );
    expect(verified.status).toBe(302);
    const loginCookies = verified.headers.getSetCookie();
    const sessionCookie = loginCookies.find(
      (c) => c.startsWith('better-auth.session_token=') && !c.includes('Max-Age=0'),
    );
    expect(sessionCookie).toBeDefined();
    expect(sessionCookie).not.toMatch(/domain=/i);
    expect(expiresLegacy(loginCookies, 'better-auth.session_token')).toBe(true);
    const session = String(sessionCookie).split(';')[0] ?? '';
    const value = session.slice(session.indexOf('=') + 1);

    // Quem ainda tem o cookie velho (mesmo nome, de domínio) e abre o painel: `/auth/me` regrava a
    // sessão como host-only, com o mesmo valor, e expira a de domínio. O navegador manda o mais
    // antigo primeiro, e é ele que vale (para o Better Auth e para a regravação).
    const migrated = await request(
      '/auth/me',
      { headers: { Cookie: `${session}; better-auth.session_token=outro` } },
      legacyEnv,
    );
    expect(migrated.status).toBe(200);
    const meCookies = migrated.headers.getSetCookie();
    const rewritten = meCookies.find(
      (c) => c.startsWith('better-auth.session_token=') && !c.includes('Max-Age=0'),
    );
    expect(rewritten?.split(';')[0]).toBe(session);
    expect(rewritten).not.toMatch(/domain=/i);
    expect(rewritten).toContain('HttpOnly');
    expect(Number(/Max-Age=(\d+)/.exec(String(rewritten))?.[1])).toBeGreaterThan(0);
    expect(expiresLegacy(meCookies, 'better-auth.session_token')).toBe(true);
    expect(expiresLegacy(meCookies, 'zapet_signup_consent')).toBe(true);
    expect(value).not.toBe('');

    // Sem o secret, `/auth/me` não mexe em cookie nenhum.
    const plain = await request('/auth/me', { headers: { Cookie: session } });
    expect(plain.headers.getSetCookie()).toEqual([]);

    // Sair: expira o host-only (Better Auth) e o velho de domínio.
    const signedOut = await request(
      '/auth/sign-out',
      {
        method: 'POST',
        headers: { Cookie: session, Origin: BASE, 'Content-Type': 'application/json' },
        body: '{}',
      },
      legacyEnv,
    );
    expect(signedOut.status).toBe(200);
    const outCookies = signedOut.headers.getSetCookie();
    expect(
      outCookies.some(
        (c) =>
          c.startsWith('better-auth.session_token=') &&
          c.includes('Max-Age=0') &&
          !/domain=/i.test(c),
      ),
    ).toBe(true);
    for (const name of [
      'better-auth.session_token',
      'better-auth.session_data',
      'better-auth.dont_remember',
    ]) {
      expect(expiresLegacy(outCookies, name)).toBe(true);
    }
    expect((await request('/auth/me', { headers: { Cookie: session } })).status).toBe(401);

    // O cookie do aceite (Google) também nasce host-only.
    const google = await request(
      '/auth/signup/google',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: BASE },
        body: JSON.stringify({ ...validSignup('g@exemplo.test'), email: undefined }),
      },
      {
        ...legacyEnv,
        GOOGLE_CLIENT_ID: 'id-de-teste.apps.googleusercontent.com',
        GOOGLE_CLIENT_SECRET: 'segredo-de-teste',
      },
    );
    expect(google.status).toBe(200);
    const consent = google.headers
      .getSetCookie()
      .find((c) => c.startsWith('zapet_signup_consent=') && !c.includes('Max-Age=0'));
    expect(consent).toBeDefined();
    expect(consent).not.toMatch(/domain=/i);
  });

  it('limite de tentativas por IP vale mesmo com a instância criada por requisição', async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 7; i++) {
      const response = await request('/auth/sign-in/magic-link', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: BASE,
          'X-Turnstile-Token': TURNSTILE_TEST_TOKEN,
          'cf-connecting-ip': '192.0.2.10',
        },
        body: JSON.stringify({ email: `rl${i}@exemplo.test` }),
      });
      statuses.push(response.status);
    }
    expect(statuses.slice(0, 5)).toEqual([200, 200, 200, 200, 200]);
    expect(statuses.at(-1)).toBe(429);
  });

  it('sem secrets configurados, /auth/* não existe', async () => {
    const response = await signup(validSignup('i@exemplo.test'), {});
    await expectProblem(response, 404, 'not_found');
    await expectProblem(await request('/auth/me', undefined, {}), 404, 'not_found');
  });

  it('nenhum log carrega e-mail ou link mágico', () => {
    const text = JSON.stringify(logs);
    expect(text).not.toContain('@exemplo.test');
    expect(text).not.toContain('token=');
  });
});
