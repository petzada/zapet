// API de auth falsa, em memória, para os testes da Entrada e para olhar a tela no `pnpm dev`.
// Responde como as rotas reais de `apps/api/src/auth` (mesmos caminhos, status e corpos), então
// o `createAuthApi` e o `createSessionApi` de verdade rodam contra ela. Nada chama produção.
import type { Me } from '../../shell';
import {
  INVITE_CONSENT_VERSION,
  type InviteLinkStatus,
  SIGNUP_ERROR_HEADER,
  SIGNUP_TERMS_VERSION,
  type SignupRefusal,
  TURNSTILE_HEADER,
  WAITLIST_ERROR_HEADER,
} from '../api';
import type { Turnstile } from '../turnstile';
import type { ConfirmCodeResult, SendCodeResult, WhatsappVerifier } from '../WhatsappStep';

/** Token que o widget devolve com as sitekeys de teste da Cloudflare. */
export const TURNSTILE_TEST_TOKEN = 'XXXX.DUMMY.TOKEN.XXXX';
export const FAKE_TERMS_VERSION = '2026-12-10';
export const FAKE_API_URL = 'http://api.localhost';
export const FAKE_GOOGLE_URL = 'https://accounts.google.test/o/oauth2/auth';

export function createFakeTurnstile(options: { readonly fails?: boolean } = {}): Turnstile & {
  readonly calls: { token: number };
} {
  const calls = { token: 0 };
  return {
    calls,
    async token() {
      calls.token += 1;
      if (options.fails) throw new Error('falha simulada do Turnstile');
      return TURNSTILE_TEST_TOKEN;
    },
  };
}

interface FakeUser {
  readonly id: string;
  readonly email: string;
  name: string;
  accepted: { version: string; at: string } | null;
  /** Identidade sem convite do beta (ex.: removida do time): não ganha conta própria. */
  noBetaInvite?: boolean;
}

interface FakeLink {
  readonly email: string;
  readonly callbackURL: string;
  readonly errorCallbackURL: string;
  used: boolean;
  expired: boolean;
}

/** Convite do beta (F2-14): o link `?convite=<token>` vale só para `email`. */
export interface FakeBetaInvite {
  readonly token: string;
  readonly email: string;
  status: InviteLinkStatus;
}

export interface FakeRequest {
  readonly method: string;
  readonly path: string;
  readonly query: URLSearchParams;
  readonly headers: Headers;
  readonly body: Record<string, unknown> | null;
}

export interface FakeAuthServerOptions {
  /** A partir de quantos pedidos de link a API responde 429. */
  readonly rateLimitAfter?: number;
  readonly retryAfterSeconds?: number;
  /** `false` simula a API sem os secrets do Google (404). */
  readonly google?: boolean;
  /** Simula a rede fora: toda chamada rejeita. */
  readonly offline?: boolean;
  /** `POST /auth/terms` responde 500. */
  readonly termsFail?: boolean;
  /**
   * Flag `signup.open` (F2-14). Padrão `true`, para os testes de antes do beta fechado; com
   * `false`, só cria conta quem tem convite em aberto (ou quem já tem conta).
   */
  readonly signupOpen?: boolean;
  readonly betaInvites?: readonly {
    readonly token: string;
    readonly email: string;
    readonly status?: InviteLinkStatus;
  }[];
  /** E-mails que já têm conta (com os termos aceitos). */
  readonly accounts?: readonly string[];
  /**
   * E-mails com identidade de login, mas sem conta e sem convite do beta (ex.: removidos do time,
   * F7-02): com o cadastro fechado, `POST /auth/terms` recusa com `invite_required`.
   */
  readonly identities?: readonly string[];
  /** E-mails que já estão na lista de espera, com a data de entrada. */
  readonly waitlist?: Readonly<Record<string, string>>;
  /** `GET /auth/signup/status` responde 500. */
  readonly statusFail?: boolean;
}

export interface FakeAuthServer {
  readonly fetch: typeof fetch;
  readonly requests: FakeRequest[];
  /** "E-mails" enviados: o link mágico de cada pedido. */
  readonly outbox: { readonly to: string; readonly url: string }[];
  /**
   * Abre o link do e-mail como o navegador faria: consome o token, cria a sessão e devolve
   * para onde a API redireciona (a volta de sucesso, ou a de erro com `?error=`).
   */
  openLink(url: string): string;
  /** Faz o link mais recente de um e-mail passar da validade. */
  expireLink(email: string): void;
  /** Simula a volta do Google com sucesso: cria a sessão dessa pessoa. */
  signInWithGoogle(email: string, name: string): void;
  /** Liga ou desliga a rede no meio do teste. */
  setOffline(offline: boolean): void;
  /** Conta de quem está logado agora, como o banco guardaria. */
  currentUser(): FakeUser | null;
  /** Lista de espera do "Pedir convite": e-mail → quando entrou. */
  readonly waitlist: Map<string, string>;
  readonly betaInvites: FakeBetaInvite[];
}

const json = (body: unknown, status = 200, headers: Record<string, string> = {}): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });

const problem = (status: number, code: string, detail: string): Response =>
  new Response(JSON.stringify({ type: 'about:blank', status, code, detail }), {
    status,
    headers: { 'Content-Type': 'application/problem+json' },
  });

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const signupRefused = (reason: SignupRefusal): Response =>
  new Response(
    JSON.stringify({ type: 'about:blank', status: 422, code: 'validation_failed', detail: reason }),
    {
      status: 422,
      headers: { 'Content-Type': 'application/problem+json', [SIGNUP_ERROR_HEADER]: reason },
    },
  );

const waitlistRefused = (reason: string): Response =>
  new Response(
    JSON.stringify({ type: 'about:blank', status: 422, code: 'validation_failed', detail: reason }),
    {
      status: 422,
      headers: { 'Content-Type': 'application/problem+json', [WAITLIST_ERROR_HEADER]: reason },
    },
  );

export function createFakeAuthServer(options: FakeAuthServerOptions = {}): FakeAuthServer {
  const users = new Map<string, FakeUser>();
  const links = new Map<string, FakeLink>();
  const requests: FakeRequest[] = [];
  const outbox: { to: string; url: string }[] = [];
  let session: FakeUser | null = null;
  let offline = options.offline ?? false;
  let linkRequests = 0;
  let sequence = 0;
  const signupOpen = options.signupOpen ?? true;
  const betaInvites: FakeBetaInvite[] = (options.betaInvites ?? []).map((invite) => ({
    token: invite.token,
    email: invite.email,
    status: invite.status ?? 'valid',
  }));
  const waitlist = new Map<string, string>(Object.entries(options.waitlist ?? {}));
  /** Aceite dado no cadastro, aplicado no 1º login (como o `claim_signup_consent`). */
  const pendingConsent = new Set<string>();
  for (const email of options.accounts ?? []) {
    users.set(email, {
      id: `usr_fake_conta_${users.size + 1}`,
      email,
      name: '',
      accepted: { version: FAKE_TERMS_VERSION, at: '2026-12-01T12:00:00.000Z' },
    });
  }

  for (const email of options.identities ?? []) {
    users.set(email, {
      id: `usr_fake_identidade_${users.size + 1}`,
      email,
      name: '',
      accepted: null,
      noBetaInvite: true,
    });
  }

  const openInvite = (email: string) =>
    betaInvites.find((invite) => invite.email === email && invite.status === 'valid');

  /** Mesma regra do `checkSignup` da API (`apps/api/src/invites/gate.ts`). */
  function checkSignup(email: string | null, token: string | undefined): SignupRefusal | null {
    if (signupOpen) return null;
    if (token) {
      const invite = betaInvites.find((item) => item.token === token);
      if (invite?.status !== 'valid') return 'invite_invalid';
      if (email !== null && invite.email !== email) return 'invite_email_mismatch';
      return null;
    }
    return email && openInvite(email) ? null : 'invite_required';
  }

  function userFor(email: string, name = ''): FakeUser {
    let user = users.get(email);
    if (!user) {
      sequence += 1;
      user = { id: `usr_fake_${sequence}`, email, name, accepted: null };
      users.set(email, user);
    }
    return user;
  }

  function meBody(user: FakeUser): Me {
    return {
      user: { id: user.id, email: user.email, name: user.name, email_verified: true },
      account: user.accepted && {
        tenant_id: `ten_${user.id}`,
        user_id: user.id,
        role: 'owner',
        tenant_status: 'active',
        default_project_id: `proj_${user.id}`,
      },
      terms: {
        current_version: FAKE_TERMS_VERSION,
        accepted_version: user.accepted?.version ?? null,
        accepted_at: user.accepted?.at ?? null,
        needs_acceptance: user.accepted?.version !== FAKE_TERMS_VERSION,
      },
    };
  }

  const noSession = () => problem(401, 'invalid_api_key', 'Sessão ausente ou expirada.');

  function route(request: FakeRequest): Response {
    const { method, path, body } = request;

    if (method === 'POST' && path === '/auth/sign-in/magic-link') {
      if (request.headers.get(TURNSTILE_HEADER) !== TURNSTILE_TEST_TOKEN) {
        return problem(422, 'validation_failed', 'Não conseguimos confirmar que é uma pessoa.');
      }
      linkRequests += 1;
      if (options.rateLimitAfter !== undefined && linkRequests > options.rateLimitAfter) {
        return json({ message: 'Too many requests. Please try again later.' }, 429, {
          'X-Retry-After': String(options.retryAfterSeconds ?? 240),
        });
      }
      const email = typeof body?.email === 'string' ? body.email : '';
      if (!EMAIL.test(email)) return json({ code: 'INVALID_EMAIL', message: 'Invalid email' }, 400);
      sequence += 1;
      const token = `tok_fake_${sequence}`;
      const callbackURL = String(body?.callbackURL ?? '/');
      links.set(token, {
        email,
        callbackURL,
        errorCallbackURL: String(body?.errorCallbackURL ?? callbackURL),
        used: false,
        expired: false,
      });
      outbox.push({ to: email, url: `${FAKE_API_URL}/auth/magic-link/verify?token=${token}` });
      return json({ status: true });
    }

    if (method === 'GET' && path === '/auth/signup/status') {
      if (options.statusFail) return problem(500, 'internal_error', 'Falha simulada.');
      const token = request.query.get('invite');
      const invite = token
        ? (betaInvites.find((item) => item.token === token)?.status ?? 'not_found')
        : null;
      return json({ open: signupOpen, invite });
    }

    if (
      method === 'POST' &&
      (path === '/auth/signup/magic-link' || path === '/auth/signup/google')
    ) {
      if (body?.turnstile_token !== TURNSTILE_TEST_TOKEN) {
        return problem(422, 'validation_failed', 'Não conseguimos confirmar que é uma pessoa.');
      }
      if (body.terms_accepted !== true || body.terms_version !== SIGNUP_TERMS_VERSION) {
        return problem(422, 'validation_failed', 'É preciso aceitar os termos de uso.');
      }
      const google = path === '/auth/signup/google';
      const email =
        typeof body.email === 'string' ? body.email.trim().toLowerCase() : google ? null : '';
      if (!google && !EMAIL.test(email ?? '')) {
        return problem(422, 'validation_failed', 'O e-mail informado não é válido.');
      }
      const token = typeof body.invite_token === 'string' ? body.invite_token : undefined;
      const refused = checkSignup(email, token);
      if (refused) return signupRefused(refused);
      const callbackURL = String(body.callback_url ?? '/');
      if (google) return json({ url: FAKE_GOOGLE_URL });
      const to = email ?? '';
      pendingConsent.add(to);
      sequence += 1;
      const linkToken = `tok_fake_${sequence}`;
      links.set(linkToken, {
        email: to,
        callbackURL,
        errorCallbackURL: callbackURL,
        used: false,
        expired: false,
      });
      outbox.push({ to, url: `${FAKE_API_URL}/auth/magic-link/verify?token=${linkToken}` });
      return json({ status: 'sent' }, 202);
    }

    if (method === 'POST' && path === '/auth/signup/request-invite') {
      const email = typeof body?.email === 'string' ? body.email.trim().toLowerCase() : '';
      if (!EMAIL.test(email)) return waitlistRefused('invalid_email');
      if (body?.consent !== true || body.consent_version !== INVITE_CONSENT_VERSION) {
        return waitlistRefused('consent_required');
      }
      if (body.turnstile_token !== TURNSTILE_TEST_TOKEN) {
        return waitlistRefused('challenge_required');
      }
      const since = waitlist.get(email);
      if (since) return json({ status: 'already_joined', joined_at: since });
      const now = new Date().toISOString();
      waitlist.set(email, now);
      return json({ status: 'joined', joined_at: now }, 201);
    }

    if (method === 'POST' && path === '/auth/sign-in/social') {
      if (options.google === false) return problem(404, 'not_found', 'Rota não encontrada.');
      return json({ url: FAKE_GOOGLE_URL, redirect: false });
    }

    if (method === 'GET' && path === '/auth/me') {
      return session ? json(meBody(session)) : noSession();
    }

    if (method === 'POST' && path === '/auth/terms') {
      if (!session) return noSession();
      if (options.termsFail) return problem(500, 'internal_error', 'Falha simulada.');
      if (body?.terms_accepted !== true || body.terms_version !== FAKE_TERMS_VERSION) {
        return problem(422, 'validation_failed', 'É preciso aceitar os termos de uso.');
      }
      // Mesma trava do `provisionGatedAccount` da API: sem conta e sem convite do beta.
      if (!signupOpen && !session.accepted && session.noBetaInvite && !openInvite(session.email)) {
        return signupRefused('invite_required');
      }
      if (session.accepted?.version !== FAKE_TERMS_VERSION) {
        session.accepted = { version: FAKE_TERMS_VERSION, at: new Date().toISOString() };
      }
      return json(meBody(session));
    }

    if (method === 'POST' && path === '/auth/sign-out') {
      session = null;
      return json({ success: true });
    }

    return problem(404, 'not_found', `A rota ${method} ${path} não existe.`);
  }

  const fakeFetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    if (offline) throw new TypeError('Failed to fetch');
    const url = new URL(input instanceof Request ? input.url : String(input));
    const rawBody = typeof init?.body === 'string' ? init.body : null;
    const request: FakeRequest = {
      method: (init?.method ?? 'GET').toUpperCase(),
      path: url.pathname,
      query: url.searchParams,
      headers: new Headers(init?.headers),
      body: rawBody ? (JSON.parse(rawBody) as Record<string, unknown>) : null,
    };
    requests.push(request);
    return route(request);
  };

  return {
    fetch: fakeFetch as typeof fetch,
    requests,
    outbox,
    openLink(url) {
      const token = new URL(url).searchParams.get('token') ?? '';
      const link = links.get(token);
      if (!link || link.used || link.expired) {
        // Sem o link, a API não sabe para onde voltar: usa o endereço de erro do último pedido.
        const fallback = link ?? [...links.values()].at(-1);
        const back = new URL(fallback?.errorCallbackURL ?? '/', FAKE_API_URL);
        back.searchParams.set('error', link?.expired ? 'EXPIRED_TOKEN' : 'INVALID_TOKEN');
        return back.toString();
      }
      link.used = true;
      // Beta fechado: sem conta e sem convite em aberto, a conta não nasce (hook do Better Auth).
      if (!signupOpen && !users.has(link.email)) {
        const invite = openInvite(link.email);
        if (!invite) {
          const back = new URL(link.errorCallbackURL, FAKE_API_URL);
          back.searchParams.set('error', 'signup_closed');
          return back.toString();
        }
        invite.status = 'used';
      }
      session = userFor(link.email);
      if (pendingConsent.delete(link.email) && !session.accepted) {
        session.accepted = { version: FAKE_TERMS_VERSION, at: new Date().toISOString() };
      }
      return link.callbackURL;
    },
    expireLink(email) {
      const link = [...links.values()].findLast((item) => item.email === email);
      if (link) link.expired = true;
    },
    signInWithGoogle(email, name) {
      session = userFor(email, name);
      session.name = name;
    },
    setOffline(value) {
      offline = value;
    },
    currentUser: () => session,
    waitlist,
    betaInvites,
  };
}

export interface FakeWhatsappOptions {
  /** Código certo. */
  readonly code?: string;
  readonly send?: SendCodeResult | ((phone: string) => SendCodeResult);
  /** Resposta fixa do confirmar; sem isso, compara com `code`. */
  readonly confirm?: ConfirmCodeResult;
  readonly maxAttempts?: number;
}

export function createFakeWhatsapp(options: FakeWhatsappOptions = {}): WhatsappVerifier & {
  readonly calls: { sendCode: string[]; confirmCode: string[] };
} {
  const calls = { sendCode: [] as string[], confirmCode: [] as string[] };
  const expected = options.code ?? '482913';
  const maxAttempts = options.maxAttempts ?? 5;
  let wrong = 0;
  return {
    calls,
    async sendCode(phone) {
      calls.sendCode.push(phone);
      wrong = 0;
      const send = options.send;
      return typeof send === 'function' ? send(phone) : (send ?? { status: 'sent' });
    },
    async confirmCode(_phone, code) {
      calls.confirmCode.push(code);
      if (options.confirm) return options.confirm;
      if (code === expected) return { status: 'confirmed' };
      wrong += 1;
      return wrong >= maxAttempts
        ? { status: 'locked', retryAfterSeconds: 15 * 60 }
        : { status: 'wrong', attemptsLeft: maxAttempts - wrong };
    },
  };
}
