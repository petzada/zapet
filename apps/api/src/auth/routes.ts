// Rotas de login do painel, em `/auth/*` (fora da API pública `/v1`).
//
// - `POST /auth/signup/magic-link` e `POST /auth/signup/google`: cadastro com Turnstile (D-101)
//   e aceite ativo dos termos (clickwrap, D-60, D-93.16). O aceite fica pendente até o 1º login.
// - `GET /auth/me`: sessão + conta. No 1º login cria tenant, projeto padrão e grava o aceite
//   (o hook do Better Auth já tenta no login; aqui é a garantia).
// - `POST /auth/terms`: aceite dado já logado (versão nova dos termos ou login sem cadastro).
// - `POST /auth/sign-in/magic-link`: login de quem já tem conta, também com Turnstile.
// - Beta fechado (F2-14, D-97): o cadastro aceita `invite_token` (o link do convite) e recusa quem
//   não tem convite; `GET /auth/signup/status` e `POST /auth/signup/request-invite` ficam em
//   `../invites/`.
// - O resto de `/auth/*` é do Better Auth (verify do link, callback do Google, sessão, sair).
//
// Erros das nossas rotas saem em problem+json pelo `onError` do app (D-21). As respostas do
// próprio Better Auth seguem o formato dele, que o cliente do Better Auth no painel espera.
import {
  type AccountSummary,
  createDb,
  type Db,
  loadAccount,
  recordTermsAcceptance,
} from '@zapet/db';
import { magicLinkSenderFromEnv } from '@zapet/emails';
import { Hono } from 'hono';
import postgres from 'postgres';
import type { Env } from '../env.js';
import { ApiError } from '../errors.js';
import { toPublicId } from '../ids.js';
import {
  checkSignup,
  isSignupOpen,
  provisionGatedAccount,
  type SignupFlagDefinitions,
  signupRefused,
} from '../invites/gate.js';
import { type InviteRouteDeps, requestInvite, signupStatus } from '../invites/routes.js';
import {
  type Auth,
  CONSENT_COOKIE,
  createAuth,
  MAGIC_LINK_EXPIRES_IN_SECONDS,
  readCookie,
} from './better-auth.js';
import { type AuthConfig, authConfigFromEnv } from './config.js';
import { legacyExpirationsOnSessionChange, migrateLegacySessionCookie } from './legacy-cookies.js';
import { type MagicLinkMailer, unconfiguredMailer } from './mailer.js';
import { CURRENT_TERMS_VERSION, SIGNUP_CONSENT_TTL_SECONDS } from './terms.js';
import { type FetchLike, verifyTurnstile } from './turnstile.js';

export interface AuthDeps {
  /**
   * Envio do link mágico. Sem ele, usa o MillionSend do ambiente (`packages/emails`, F6-01) e,
   * sem a configuração de e-mail completa, recusa sem logar o link.
   */
  readonly mailer?: MagicLinkMailer;
  /** `fetch` do siteverify do Turnstile; nos testes, um falso. */
  readonly fetch?: FetchLike;
  /** Só nos testes: o Better Auth confere as tabelas a cada instância. */
  readonly validateSchema?: boolean;
  /** Erro ao criar a conta durante o login (só metadados vão para log). */
  readonly onProvisionError?: (error: unknown) => void;
  /**
   * Flag `signup.open` (F2-14). Padrão: o catálogo da fatia, com o cadastro fechado no beta.
   * Nos testes, um catálogo com o cadastro aberto ou fechado.
   */
  readonly signupFlags?: SignupFlagDefinitions;
}

interface AuthVariables {
  requestId: string;
  auth: Auth;
  db: Db;
  sql: postgres.Sql;
  signupOpen: boolean;
  authConfig: AuthConfig;
}

type AuthEnv = { Bindings: Env; Variables: AuthVariables };

/** Conexões por requisição: o pool de verdade é o Hyperdrive. */
const MAX_CONNECTIONS = 2;
const MAX_EMAIL_LENGTH = 320;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const TURNSTILE_HEADER = 'X-Turnstile-Token';
const MAGIC_LINK_EXPIRES_IN_MINUTES = MAGIC_LINK_EXPIRES_IN_SECONDS / 60;

export function authRoutes(deps: AuthDeps): Hono<AuthEnv> {
  const app = new Hono<AuthEnv>();

  // Sem configuração completa, `/auth/*` não existe. Com ela, abre a conexão da requisição.
  app.use(async (c, next) => {
    const config = authConfigFromEnv(c.env, c.req.url);
    if (!config) throw notFound(c.req.method, c.req.path);
    const sql = postgres(config.connectionString, {
      max: MAX_CONNECTIONS,
      fetch_types: false,
      onnotice: false,
      // `bigint` (int8) como número: o limite de tentativas do Better Auth guarda milissegundos.
      types: {
        bigint: { to: 20, from: [20], parse: (v: string) => Number(v), serialize: String },
      },
    }) as unknown as postgres.Sql;
    const db = createDb({ sql });
    const signupOpen = isSignupOpen(deps.signupFlags);
    c.set('authConfig', config);
    c.set('db', db);
    c.set('sql', sql);
    c.set('signupOpen', signupOpen);
    c.set(
      'auth',
      createAuth({
        config,
        sql,
        db,
        mailer:
          deps.mailer ??
          magicLinkSenderFromEnv(c.env, { expiresInMinutes: MAGIC_LINK_EXPIRES_IN_MINUTES }) ??
          unconfiguredMailer,
        signupOpen,
        ...(deps.onProvisionError && { onProvisionError: deps.onProvisionError }),
        ...(deps.validateSchema !== undefined && { validateSchema: deps.validateSchema }),
      }),
    );
    try {
      await next();
      // Transição do cookie de domínio para host-only: entrar, renovar ou sair apaga o velho.
      const expirations = await legacyExpirationsOnSessionChange(c.get('auth'), c.res, {
        legacyDomain: config.legacyCookieDomain,
        path: c.req.path,
      });
      if (expirations.length > 0) {
        // Cópia com headers mutáveis (o redirect do verify pode vir com headers imutáveis).
        c.res = new Response(c.res.body, c.res);
        for (const cookie of expirations) c.res.headers.append('Set-Cookie', cookie);
      }
    } finally {
      const closing = db.end();
      const ctx = executionContext(c);
      if (ctx) ctx.waitUntil(closing);
      else await closing;
    }
  });

  app.post('/signup/magic-link', async (c) => {
    const body = await readJson(c.req.raw);
    await requireTurnstile(
      c.get('authConfig'),
      stringField(body, 'turnstile_token'),
      c.req.raw,
      deps.fetch,
    );
    const termsVersion = requireTerms(body);
    const email = requireEmail(body);
    const callbackURL = optionalUrl(body, 'callback_url');
    // Beta fechado (F2-14): sem convite para este e-mail, nem manda o link mágico.
    const check = await checkSignup(c.get('sql'), {
      open: c.get('signupOpen'),
      email,
      inviteToken: stringField(body, 'invite_token'),
    });
    if (!check.ok) throw signupRefused(check.reason);

    await c.get('db').recordSignupConsent({
      email,
      termsVersion,
      ttlSeconds: SIGNUP_CONSENT_TTL_SECONDS,
    });
    const response = await forward(c.get('auth'), c.req.raw, '/sign-in/magic-link', {
      email,
      ...(callbackURL && { callbackURL, newUserCallbackURL: callbackURL }),
    });
    // Mesma resposta exista ou não a pessoa: não revela quem tem conta.
    if (response.ok) return c.json({ status: 'sent' }, 202);
    return response;
  });

  app.post('/signup/google', async (c) => {
    const config = c.get('authConfig');
    const body = await readJson(c.req.raw);
    await requireTurnstile(config, stringField(body, 'turnstile_token'), c.req.raw, deps.fetch);
    const termsVersion = requireTerms(body);
    if (!config.google) {
      throw new ApiError('not_found', {
        detail: 'O login com Google ainda não está disponível.',
        hint: 'Use o link mágico por e-mail.',
      });
    }
    // Beta fechado (F2-14): o link do convite precisa valer. O e-mail só aparece depois do
    // OAuth; a trava dele fica na criação da conta (hook do Better Auth).
    const check = await checkSignup(c.get('sql'), {
      open: c.get('signupOpen'),
      email: null,
      inviteToken: stringField(body, 'invite_token'),
    });
    if (!check.ok) throw signupRefused(check.reason);
    const callbackURL = optionalUrl(body, 'callback_url');
    const consentId = await c.get('db').recordSignupConsent({
      email: null,
      termsVersion,
      ttlSeconds: SIGNUP_CONSENT_TTL_SECONDS,
    });
    const response = await forward(c.get('auth'), c.req.raw, '/sign-in/social', {
      provider: 'google',
      disableRedirect: true,
      ...(callbackURL && { callbackURL, newUserCallbackURL: callbackURL }),
    });
    if (!response.ok) return response;
    const { url } = (await response.json()) as { url?: string };
    const out = c.json({ url }, 200);
    for (const cookie of response.headers.getSetCookie()) out.headers.append('Set-Cookie', cookie);
    out.headers.append('Set-Cookie', consentCookie(consentId, c.req.url));
    return out;
  });

  // Login de quem já tem conta: o Turnstile também barra robô disparando e-mail.
  app.post('/sign-in/magic-link', async (c) => {
    await requireTurnstile(
      c.get('authConfig'),
      c.req.header(TURNSTILE_HEADER),
      c.req.raw,
      deps.fetch,
    );
    return c.get('auth').handler(c.req.raw);
  });

  app.get('/signup/status', (c) => signupStatus(c, inviteDeps(c)));
  app.post('/signup/request-invite', (c) => requestInvite(c, inviteDeps(c)));

  const inviteDeps = (c: {
    get<K extends keyof AuthVariables>(key: K): AuthVariables[K];
  }): InviteRouteDeps => ({
    sql: c.get('sql'),
    db: c.get('db'),
    open: c.get('signupOpen'),
    turnstileSecret: c.get('authConfig').turnstileSecret,
    fetch: deps.fetch,
  });

  app.get('/me', async (c) => {
    const session = await requireSession(c.get('auth'), c.req.raw);
    // Beta fechado: conta própria só com convite do beta (não basta a identidade de login).
    const result = await provisionGatedAccount(c.get('sql'), c.get('db'), c.get('signupOpen'), {
      authUserId: session.user.id,
      email: session.user.email,
      emailVerified: session.user.emailVerified,
      name: session.user.name,
      consentId: readCookie(c.req.header('Cookie') ?? null, CONSENT_COOKIE),
    });
    const account = 'account' in result ? result.account : null;
    c.header('Cache-Control', 'no-store');
    return migrateLegacySessionCookie(c.get('auth'), c.json(meBody(session.user, account)), {
      legacyDomain: c.get('authConfig').legacyCookieDomain,
      cookieHeader: c.req.header('Cookie') ?? null,
      expiresAt: session.session.expiresAt,
    });
  });

  app.post('/terms', async (c) => {
    const session = await requireSession(c.get('auth'), c.req.raw);
    const termsVersion = requireTerms(await readJson(c.req.raw));
    const db = c.get('db');
    let account = await loadAccount(db, session.user.id);
    if (!account) {
      const result = await provisionGatedAccount(c.get('sql'), db, c.get('signupOpen'), {
        authUserId: session.user.id,
        email: session.user.email,
        emailVerified: session.user.emailVerified,
        name: session.user.name,
        acceptNow: { termsVersion },
      });
      // Sem convite do beta (ex.: membro removido do time): não vira conta nova sozinha.
      if (result.status === 'not_invited') throw signupRefused('invite_required');
      account = 'account' in result ? result.account : null;
    } else if (account.termsVersion !== termsVersion) {
      await recordTermsAcceptance(db, account, termsVersion, 'reacceptance');
      account = await loadAccount(db, session.user.id);
    }
    c.header('Cache-Control', 'no-store');
    return c.json(meBody(session.user, account));
  });

  app.on(['GET', 'POST'], '/*', (c) => c.get('auth').handler(c.req.raw));

  return app;
}

interface SessionUser {
  id: string;
  email: string;
  name: string;
  emailVerified: boolean;
}

function meBody(user: SessionUser, account: AccountSummary | null) {
  return {
    user: { id: user.id, email: user.email, name: user.name, email_verified: user.emailVerified },
    account: account && {
      tenant_id: account.tenantId,
      user_id: account.userId,
      role: account.role,
      tenant_status: account.tenantStatus,
      // Id público do projeto (D-18), o mesmo das rotas `/dashboard/projects`.
      default_project_id: account.defaultProjectId && toPublicId('proj', account.defaultProjectId),
    },
    terms: {
      current_version: CURRENT_TERMS_VERSION,
      accepted_version: account?.termsVersion ?? null,
      accepted_at: account?.termsAcceptedAt?.toISOString() ?? null,
      needs_acceptance: account?.termsVersion !== CURRENT_TERMS_VERSION,
    },
  };
}

async function requireSession(
  auth: Auth,
  request: Request,
): Promise<{ user: SessionUser; session: { expiresAt: Date } }> {
  const session = await auth.api.getSession({ headers: request.headers });
  if (!session) {
    throw new ApiError('invalid_api_key', {
      detail: 'Sessão ausente ou expirada.',
      hint: 'Entre de novo pelo painel.',
    });
  }
  return session;
}

async function requireTurnstile(
  config: AuthConfig,
  token: string | null | undefined,
  request: Request,
  fetchImpl: FetchLike | undefined,
): Promise<void> {
  const ok = await verifyTurnstile({
    secret: config.turnstileSecret,
    token,
    remoteIp: request.headers.get('cf-connecting-ip') ?? undefined,
    ...(fetchImpl && { fetch: fetchImpl }),
  });
  if (!ok) {
    throw new ApiError('validation_failed', {
      detail: 'Não conseguimos confirmar que é uma pessoa fazendo o cadastro.',
      hint: 'Recarregue a página e tente de novo.',
    });
  }
}

function requireTerms(body: Record<string, unknown>): string {
  const version = stringField(body, 'terms_version');
  if (body.terms_accepted !== true || !version) {
    throw new ApiError('validation_failed', {
      detail: 'É preciso aceitar os termos de uso para continuar.',
      hint: 'Marque a caixa de aceite dos termos e envie `terms_accepted: true` com `terms_version`.',
    });
  }
  if (version !== CURRENT_TERMS_VERSION) {
    throw new ApiError('validation_failed', {
      detail: 'A versão dos termos aceita não é a vigente.',
      hint: `Recarregue a página para ver os termos na versão ${CURRENT_TERMS_VERSION}.`,
    });
  }
  return version;
}

function requireEmail(body: Record<string, unknown>): string {
  const email = stringField(body, 'email')?.trim().toLowerCase();
  if (!email || email.length > MAX_EMAIL_LENGTH || !EMAIL.test(email)) {
    throw new ApiError('validation_failed', {
      detail: 'O e-mail informado não é válido.',
      hint: 'Confira o e-mail e tente de novo.',
    });
  }
  return email;
}

function optionalUrl(body: Record<string, unknown>, field: string): string | undefined {
  const value = stringField(body, field)?.trim();
  return value || undefined;
}

function stringField(body: Record<string, unknown>, field: string): string | undefined {
  const value = body[field];
  return typeof value === 'string' ? value : undefined;
}

async function readJson(request: Request): Promise<Record<string, unknown>> {
  const body: unknown = await request.json().catch(() => undefined);
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw new ApiError('invalid_request', {
      detail: 'O corpo da requisição precisa ser um objeto JSON.',
      hint: 'Envie `Content-Type: application/json`.',
    });
  }
  return body as Record<string, unknown>;
}

/**
 * Chama um endpoint do Better Auth pelo `handler` (e não pelo `auth.api`), para valerem as
 * mesmas checagens de origem e o limite de tentativas do caminho público.
 */
function forward(auth: Auth, original: Request, path: string, body: unknown): Promise<Response> {
  const url = new URL(original.url);
  url.pathname = `/auth${path}`;
  url.search = '';
  const headers = new Headers(original.headers);
  headers.set('Content-Type', 'application/json');
  headers.delete('Content-Length');
  return auth.handler(new Request(url, { method: 'POST', headers, body: JSON.stringify(body) }));
}

/** Cookie do aceite: host-only na API, como o da sessão (só `/auth/*` lê). */
function consentCookie(id: string, requestUrl: string): string {
  const secure = new URL(requestUrl).protocol === 'https:';
  return [
    `${CONSENT_COOKIE}=${encodeURIComponent(id)}`,
    'Path=/auth',
    `Max-Age=${SIGNUP_CONSENT_TTL_SECONDS}`,
    'HttpOnly',
    'SameSite=Lax',
    ...(secure ? ['Secure'] : []),
  ].join('; ');
}

interface WaitUntil {
  waitUntil(promise: Promise<unknown>): void;
}

function executionContext(c: { readonly executionCtx: WaitUntil }): WaitUntil | null {
  try {
    return c.executionCtx;
  } catch {
    return null;
  }
}

function notFound(method: string, path: string): ApiError {
  return new ApiError('not_found', {
    detail: `A rota ${method} ${path} não existe.`,
    hint: 'Confira o método e o caminho na referência da API: https://docs.zapet.dev',
  });
}
