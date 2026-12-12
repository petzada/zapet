// E2E do "Pronto quando" da F2-14 (convites do beta, D-97): e-mail sem convite não cria conta;
// convite de outro e-mail é recusado; flag aberta libera todos. App inteiro (Hono + Better Auth
// de verdade) contra o Postgres local (PGlite), com e-mail e siteverify do Turnstile falsos.
import { PROBLEM_CONTENT_TYPE, type Problem } from '@zapet/contracts';
import { issueBetaInvite, openSql } from '@zapet/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { createMemoryMailer } from '../auth/mailer.js';
import { CURRENT_TERMS_VERSION } from '../auth/terms.js';
import { type LocalDatabase, startLocalDatabase } from '../auth/testing/harness.js';
import { fakeSiteverify } from '../auth/testing/siteverify.js';
import { TURNSTILE_TEST_SECRET_PASS, TURNSTILE_TEST_TOKEN } from '../auth/turnstile.js';
import type { Env } from '../env.js';
import { WAITLIST_CONSENT_VERSION } from '../waitlist/routes.js';
import {
  isSignupOpen,
  SIGNUP_ERROR_HEADER,
  SIGNUP_FLAGS,
  type SignupFlagDefinitions,
  type SignupRefusal,
} from './gate.js';
import { CLOSED_SIGNUP_FLAGS, OPEN_SIGNUP_FLAGS } from './testing.js';

const BASE = 'http://localhost:8787';

describe('E2E: convites do beta (F2-14)', () => {
  let local: LocalDatabase;
  let sql: ReturnType<typeof openSql>;
  let env: Env;
  const mailer = createMemoryMailer();
  const siteverify = fakeSiteverify();

  const appWith = (signupFlags?: SignupFlagDefinitions) =>
    createApp({
      reporter: { bindRequest: () => {}, capture: () => {} },
      logger: () => {},
      auth: {
        mailer,
        fetch: siteverify,
        validateSchema: true,
        ...(signupFlags && { signupFlags }),
      },
    });
  const closed = appWith(CLOSED_SIGNUP_FLAGS);
  const open = appWith(OPEN_SIGNUP_FLAGS);
  // Sem catálogo injetado: o da fatia, que é o que vai para produção.
  const production = appWith();
  type App = typeof closed;

  // Cada requisição vem de um IP diferente, para o limite de tentativas não misturar os testes.
  let ip = 0;
  const request = (app: App, path: string, init?: RequestInit, envOverride?: Env) => {
    const req = new Request(new URL(path, BASE), init);
    ip += 1;
    req.headers.set('cf-connecting-ip', `10.1.${Math.floor(ip / 250)}.${(ip % 250) + 1}`);
    return app.request(req, undefined, envOverride ?? env);
  };

  const post = (app: App, path: string, body: unknown, envOverride?: Env) =>
    request(
      app,
      path,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: BASE },
        body: JSON.stringify(body),
      },
      envOverride,
    );

  const signupBody = (email: string, inviteToken?: string) => ({
    email,
    terms_accepted: true,
    terms_version: CURRENT_TERMS_VERSION,
    turnstile_token: TURNSTILE_TEST_TOKEN,
    callback_url: `${BASE}/painel`,
    ...(inviteToken && { invite_token: inviteToken }),
  });

  const signup = (app: App, email: string, inviteToken?: string) =>
    post(app, '/auth/signup/magic-link', signupBody(email, inviteToken));

  /** Abre o último link mágico do e-mail; devolve o redirect do verify. */
  async function clickMagicLink(app: App, email: string): Promise<URL> {
    const message = mailer.outbox.findLast((m) => m.to === email);
    if (!message) throw new Error('nenhum e-mail para o endereço do teste');
    const link = new URL(message.url);
    const response = await request(app, `${link.pathname}${link.search}`, { redirect: 'manual' });
    expect(response.status).toBe(302);
    return new URL(String(response.headers.get('Location')));
  }

  const REASON_BY_DETAIL: Record<string, SignupRefusal> = {
    'O cadastro do Zapet está fechado no beta: só entra quem recebeu convite.': 'invite_required',
    'Este convite é para outro e-mail.': 'invite_email_mismatch',
    'Este link de convite não vale mais.': 'invite_invalid',
  };

  async function expectRefused(response: Response, detail: string) {
    expect(response.status).toBe(422);
    expect(response.headers.get('Content-Type')).toBe(PROBLEM_CONTENT_TYPE);
    // O painel escolhe a tela pelo motivo no header, que o CORS do painel deixa ler.
    expect(response.headers.get(SIGNUP_ERROR_HEADER)).toBe(REASON_BY_DETAIL[detail]);
    const body = (await response.json()) as Problem;
    expect(body.code).toBe('validation_failed');
    expect(body.detail).toBe(detail);
    return body;
  }

  async function authUsers(email: string): Promise<number> {
    const [row] = await sql.unsafe('SELECT count(*)::int AS n FROM auth.users WHERE email = $1', [
      email,
    ]);
    return Number(row?.n);
  }

  const sentTo = (email: string) => mailer.outbox.filter((m) => m.to === email).length;

  beforeAll(async () => {
    local = await startLocalDatabase();
    sql = openSql(local.url, 1);
    env = {
      DATABASE_URL: local.url,
      // Segredo gerado na hora: nada de valor fixo no repositório.
      BETTER_AUTH_SECRET: `${crypto.randomUUID()}${crypto.randomUUID()}`,
      BETTER_AUTH_URL: BASE,
      TURNSTILE_SECRET_KEY: TURNSTILE_TEST_SECRET_PASS,
    };
  }, 60_000);

  afterAll(async () => {
    await sql?.end();
    await local?.stop();
  });

  it('o catálogo de produção nasce com o cadastro fechado', () => {
    expect(SIGNUP_FLAGS['signup.open'].rollout.mode).toBe('off');
    expect(isSignupOpen()).toBe(false);
    expect(isSignupOpen(CLOSED_SIGNUP_FLAGS)).toBe(false);
    expect(isSignupOpen(OPEN_SIGNUP_FLAGS)).toBe(true);
    // Alcance por tenant não abre um cadastro global: na dúvida, fechado.
    expect(
      isSignupOpen({ 'signup.open': { description: 'teste', rollout: { mode: 'internal' } } }),
    ).toBe(false);
  });

  describe('e-mail sem convite não cria conta', () => {
    it('o cadastro recusa e não manda link mágico', async () => {
      const email = 'sem-convite@exemplo.test';
      for (const app of [closed, production]) {
        const body = await expectRefused(
          await signup(app, email),
          'O cadastro do Zapet está fechado no beta: só entra quem recebeu convite.',
        );
        expect(body.hint).toContain('Peça um convite');
      }
      expect(sentTo(email)).toBe(0);
      expect(await authUsers(email)).toBe(0);
    });

    it('nem pelo login: o link mágico chega, mas a conta não nasce', async () => {
      const email = 'pelo-login@exemplo.test';
      const login = await request(closed, '/auth/sign-in/magic-link', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: BASE,
          'X-Turnstile-Token': TURNSTILE_TEST_TOKEN,
        },
        body: JSON.stringify({ email, callbackURL: `${BASE}/painel` }),
      });
      expect(login.status).toBe(200);
      const redirect = await clickMagicLink(closed, email);
      expect(redirect.pathname).toBe('/painel');
      expect(redirect.searchParams.get('error')).toBe('signup_closed');
      expect(await authUsers(email)).toBe(0);
    });

    it('o Google também exige o link do convite', async () => {
      const googleEnv: Env = {
        ...env,
        GOOGLE_CLIENT_ID: 'id-de-teste.apps.googleusercontent.com',
        GOOGLE_CLIENT_SECRET: 'segredo-de-teste',
      };
      const google = (inviteToken?: string) =>
        post(
          closed,
          '/auth/signup/google',
          { ...signupBody('x@exemplo.test', inviteToken), email: undefined },
          googleEnv,
        );
      await expectRefused(
        await google(),
        'O cadastro do Zapet está fechado no beta: só entra quem recebeu convite.',
      );
      await expectRefused(await google('x'.repeat(43)), 'Este link de convite não vale mais.');

      const invite = await issueBetaInvite(sql, { email: 'google-convidado@exemplo.test' });
      const started = await google(invite.token);
      expect(started.status).toBe(200);
      const { url } = (await started.json()) as { url: string };
      expect(new URL(url).hostname).toBe('accounts.google.com');
    });
  });

  describe('convite de outro e-mail é recusado', () => {
    it('o link do convite só vale para o e-mail convidado, e uma vez', async () => {
      const invited = 'convidada@exemplo.test';
      const other = 'outra-pessoa@exemplo.test';
      const invite = await issueBetaInvite(sql, { email: invited });

      await expectRefused(
        await signup(closed, other, invite.token),
        'Este convite é para outro e-mail.',
      );
      expect(sentTo(other)).toBe(0);
      expect(await authUsers(other)).toBe(0);

      // O e-mail convidado entra, com o link (e-mail em outra caixa também vale).
      const status = await request(closed, `/auth/signup/status?invite=${invite.token}`);
      expect(await status.json()).toEqual({ open: false, invite: 'valid' });
      expect((await signup(closed, 'Convidada@Exemplo.Test', invite.token)).status).toBe(202);
      const redirect = await clickMagicLink(closed, invited);
      expect(redirect.searchParams.get('error')).toBeNull();
      expect(await authUsers(invited)).toBe(1);

      // Usado, o link não abre outra conta.
      const used = await request(closed, `/auth/signup/status?invite=${invite.token}`);
      expect(await used.json()).toEqual({ open: false, invite: 'used' });
      await expectRefused(
        await signup(closed, other, invite.token),
        'Este link de convite não vale mais.',
      );
    });

    it('o convite reemitido derruba o link antigo', async () => {
      const email = 'reenvio@exemplo.test';
      const old = await issueBetaInvite(sql, { email });
      const fresh = await issueBetaInvite(sql, { email });
      await expectRefused(
        await signup(closed, email, old.token),
        'Este link de convite não vale mais.',
      );
      expect((await signup(closed, email, fresh.token)).status).toBe(202);
    });
  });

  describe('flag aberta libera todos', () => {
    it('qualquer e-mail cria conta, sem convite', async () => {
      const email = 'lancamento@exemplo.test';
      const status = await request(open, '/auth/signup/status');
      expect(await status.json()).toEqual({ open: true, invite: null });

      expect((await signup(open, email)).status).toBe(202);
      const redirect = await clickMagicLink(open, email);
      expect(redirect.searchParams.get('error')).toBeNull();
      expect(await authUsers(email)).toBe(1);
    });
  });

  describe('"Pedir convite" grava na lista de espera', () => {
    const ask = (email: string) =>
      post(closed, '/auth/signup/request-invite', {
        email,
        consent: true,
        consent_version: WAITLIST_CONSENT_VERSION,
        turnstile_token: TURNSTILE_TEST_TOKEN,
      });

    it('entra na lista uma vez só', async () => {
      const first = await ask('Pedido@Exemplo.Test');
      expect(first.status).toBe(201);
      expect(await first.json()).toMatchObject({ status: 'joined' });
      const again = await ask('pedido@exemplo.test');
      expect(again.status).toBe(200);
      expect(await again.json()).toMatchObject({ status: 'already_joined' });

      await local.pg.exec('RESET ROLE');
      const { rows } = await local.pg.query<{ n: number }>(
        "SELECT count(*)::int AS n FROM public.waitlist_entries WHERE email = 'pedido@exemplo.test'",
      );
      await local.pg.exec('SET ROLE zapet_app');
      expect(rows).toEqual([{ n: 1 }]);
    });

    it('sem aceite ou com Turnstile inválido, recusa', async () => {
      const noConsent = await post(closed, '/auth/signup/request-invite', {
        email: 'sem-aceite@exemplo.test',
        turnstile_token: TURNSTILE_TEST_TOKEN,
      });
      expect(noConsent.status).toBe(422);
      const robot = await post(closed, '/auth/signup/request-invite', {
        email: 'robo@exemplo.test',
        consent: true,
        consent_version: WAITLIST_CONSENT_VERSION,
        turnstile_token: 'forjado',
      });
      expect(robot.status).toBe(422);
    });
  });
});
