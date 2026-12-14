// Chamadas da Entrada às rotas reais de `apps/api/src/auth` (Better Auth em `/auth/*`):
// - `POST /auth/sign-in/magic-link`: pede o link; o token do Turnstile vai no header.
// - `POST /auth/sign-in/social`: devolve o endereço do Google para onde o navegador vai.
// - `POST /auth/terms`: aceite dos termos já logado; no 1º acesso cria a conta e o sandbox.
// Beta fechado (F2-14, D-97), em `apps/api/src/invites`:
// - `GET /auth/signup/status?invite=`: o cadastro está aberto? O link do convite vale?
// - `POST /auth/signup/magic-link` e `POST /auth/signup/google`: cadastro com o `invite_token` do
//   link do convite e o aceite dos termos; a recusa vem em 422 com o motivo em `Zapet-Signup-Error`.
// - `POST /auth/signup/request-invite`: "Pedir convite", grava na lista de espera.
// O `fetch` é injetável: nos testes entra um falso, e nada chama produção.
import type { Me } from '../shell';
import { INVITE_CONSENT_VERSION, SIGNUP_TERMS_VERSION } from './legal';

/** Versões dos aceites: ficam em `legal.ts`, o ponto único a trocar quando o #145 entrar. */
export { INVITE_CONSENT_VERSION, SIGNUP_TERMS_VERSION };

export const TURNSTILE_HEADER = 'X-Turnstile-Token';
/** Motivo da recusa do cadastro no beta fechado (F2-14). */
export const SIGNUP_ERROR_HEADER = 'Zapet-Signup-Error';
/** Motivo da recusa do "Pedir convite" (o mesmo da lista de espera, F1-03). */
export const WAITLIST_ERROR_HEADER = 'Zapet-Waitlist-Error';

/** Por que o cadastro foi recusado (header `Zapet-Signup-Error`). */
export type SignupRefusal = 'invite_required' | 'invite_email_mismatch' | 'invite_invalid';

/** Situação do link de convite (`?convite=`), ou `null` sem link. */
export type InviteLinkStatus = 'valid' | 'expired' | 'used' | 'revoked' | 'not_found';

export interface SignupStatus {
  /** Cadastro aberto para todos (flag `signup.open`). No beta, `false`. */
  readonly open: boolean;
  readonly invite: InviteLinkStatus | null;
}

export type MagicLinkResult =
  | { readonly status: 'sent' }
  /** Muitos pedidos (429). `retryAfterSeconds` vem do `X-Retry-After` da API. */
  | { readonly status: 'rate_limited'; readonly retryAfterSeconds: number }
  | { readonly status: 'invalid_email' }
  /** O Turnstile não confirmou que é uma pessoa. */
  | { readonly status: 'robot' }
  | { readonly status: 'failed' };

export type GoogleResult =
  | { readonly status: 'redirect'; readonly url: string }
  | { readonly status: 'failed' };

/** Recusa do cadastro no beta fechado. */
export type SignupRefused = { readonly status: 'refused'; readonly reason: SignupRefusal };

export type SignupLinkResult = MagicLinkResult | SignupRefused;

export type SignupGoogleResult = GoogleResult | SignupRefused | { readonly status: 'robot' };

export type RequestInviteResult =
  | { readonly status: 'joined' }
  /** Já estava na lista: não é erro. `since` em texto de tela, como "02/12". */
  | { readonly status: 'already_joined'; readonly since: string }
  | { readonly status: 'invalid_email' }
  /** O texto do aceite mudou desde que a página abriu. */
  | { readonly status: 'consent' }
  | { readonly status: 'robot' }
  | { readonly status: 'failed' };

export interface SignupInput {
  /** Token do link do convite (`?convite=`). */
  readonly inviteToken: string | null;
  readonly turnstileToken: string;
  /** Endereço de volta, de sucesso e de erro (as rotas de cadastro só aceitam um). */
  readonly callbackURL: string;
}

export interface CallbackUrls {
  /** Para onde o navegador volta depois de entrar. */
  readonly callbackURL: string;
  /** Para onde volta quando o link ou o Google falham. */
  readonly errorCallbackURL: string;
}

export interface AuthApi {
  requestMagicLink(
    input: CallbackUrls & { readonly email: string; readonly turnstileToken: string },
  ): Promise<MagicLinkResult>;
  googleUrl(input: CallbackUrls): Promise<GoogleResult>;
  /** Grava o aceite da versão vigente e devolve a sessão atualizada. */
  acceptTerms(termsVersion: string): Promise<Me>;
  /** Beta fechado: o cadastro está aberto? O link do convite vale? Rejeita se a API falhar. */
  signupStatus(inviteToken: string | null): Promise<SignupStatus>;
  /** Cadastro pelo link do convite, com o aceite dos termos. */
  signupMagicLink(input: SignupInput & { readonly email: string }): Promise<SignupLinkResult>;
  /** Cadastro com Google pelo link do convite, com o aceite dos termos. */
  signupGoogle(input: SignupInput): Promise<SignupGoogleResult>;
  /** "Pedir convite": grava na lista de espera do beta. */
  requestInvite(input: {
    readonly email: string;
    readonly turnstileToken: string;
  }): Promise<RequestInviteResult>;
}

export interface AuthApiOptions {
  /** Origem da API, sem barra no fim. */
  readonly baseUrl: string;
  readonly fetch?: typeof fetch;
}

export class AuthRequestError extends Error {
  readonly status: number;

  constructor(status: number) {
    super(`A API de entrada respondeu ${status}.`);
    this.name = 'AuthRequestError';
    this.status = status;
  }
}

/**
 * O aceite dos termos não virou conta: no beta fechado, quem não tem convite do beta (ex.: foi
 * removido do time) não ganha conta própria (`invite_required` no `Zapet-Signup-Error`).
 */
export class NoAccountError extends Error {
  constructor() {
    super('Sem convite do beta para criar conta própria.');
    this.name = 'NoAccountError';
  }
}

/** Espera padrão quando a API não diz quanto falta. */
const DEFAULT_RETRY_AFTER_SECONDS = 60;

export function createAuthApi(options: AuthApiOptions): AuthApi {
  const baseUrl = options.baseUrl.replace(/\/+$/, '');
  const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
    (options.fetch ?? globalThis.fetch)(`${baseUrl}${path}`, {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json', ...headers },
      body: JSON.stringify(body),
    });

  return {
    async requestMagicLink(input) {
      const response = await post(
        '/auth/sign-in/magic-link',
        {
          email: input.email,
          callbackURL: input.callbackURL,
          newUserCallbackURL: input.callbackURL,
          errorCallbackURL: input.errorCallbackURL,
        },
        { [TURNSTILE_HEADER]: input.turnstileToken },
      );
      if (response.ok) return { status: 'sent' };
      if (response.status === 429) return rateLimited(response);
      const code = await errorCode(response);
      if (code === 'INVALID_EMAIL') return { status: 'invalid_email' };
      if (code === 'validation_failed') return { status: 'robot' };
      return { status: 'failed' };
    },

    async googleUrl(input) {
      const response = await post('/auth/sign-in/social', {
        provider: 'google',
        disableRedirect: true,
        callbackURL: input.callbackURL,
        newUserCallbackURL: input.callbackURL,
        errorCallbackURL: input.errorCallbackURL,
      });
      if (!response.ok) return { status: 'failed' };
      const body = (await response.json().catch(() => null)) as { url?: unknown } | null;
      return typeof body?.url === 'string' && body.url
        ? { status: 'redirect', url: body.url }
        : { status: 'failed' };
    },

    async acceptTerms(termsVersion) {
      const response = await post('/auth/terms', {
        terms_accepted: true,
        terms_version: termsVersion,
      });
      if (signupRefusal(response)?.reason === 'invite_required') throw new NoAccountError();
      if (!response.ok) throw new AuthRequestError(response.status);
      return (await response.json()) as Me;
    },

    async signupStatus(inviteToken) {
      const query = inviteToken ? `?invite=${encodeURIComponent(inviteToken)}` : '';
      const response = await (options.fetch ?? globalThis.fetch)(
        `${baseUrl}/auth/signup/status${query}`,
        { credentials: 'include', headers: { Accept: 'application/json' } },
      );
      if (!response.ok) throw new AuthRequestError(response.status);
      const body = (await response.json()) as { open?: unknown; invite?: unknown };
      return {
        open: body.open === true,
        invite: isInviteLinkStatus(body.invite) ? body.invite : null,
      };
    },

    async signupMagicLink(input) {
      const response = await post('/auth/signup/magic-link', {
        email: input.email,
        terms_accepted: true,
        terms_version: SIGNUP_TERMS_VERSION,
        turnstile_token: input.turnstileToken,
        callback_url: input.callbackURL,
        ...(input.inviteToken && { invite_token: input.inviteToken }),
      });
      if (response.ok) return { status: 'sent' };
      const refused = signupRefusal(response);
      if (refused) return refused;
      if (response.status === 429) return rateLimited(response);
      const code = await errorCode(response);
      if (code === 'INVALID_EMAIL' || code === 'invalid_email') return { status: 'invalid_email' };
      if (code === 'validation_failed') return { status: 'robot' };
      return { status: 'failed' };
    },

    async signupGoogle(input) {
      const response = await post('/auth/signup/google', {
        terms_accepted: true,
        terms_version: SIGNUP_TERMS_VERSION,
        turnstile_token: input.turnstileToken,
        callback_url: input.callbackURL,
        ...(input.inviteToken && { invite_token: input.inviteToken }),
      });
      if (!response.ok) {
        const refused = signupRefusal(response);
        if (refused) return refused;
        return (await errorCode(response)) === 'validation_failed'
          ? { status: 'robot' }
          : { status: 'failed' };
      }
      const body = (await response.json().catch(() => null)) as { url?: unknown } | null;
      return typeof body?.url === 'string' && body.url
        ? { status: 'redirect', url: body.url }
        : { status: 'failed' };
    },

    async requestInvite(input) {
      const response = await post('/auth/signup/request-invite', {
        email: input.email,
        consent: true,
        consent_version: INVITE_CONSENT_VERSION,
        turnstile_token: input.turnstileToken,
      });
      if (response.status === 201) return { status: 'joined' };
      if (response.status === 200) {
        const body = (await response.json().catch(() => null)) as { joined_at?: unknown } | null;
        const since = typeof body?.joined_at === 'string' ? sinceLabel(body.joined_at) : '';
        return since ? { status: 'already_joined', since } : { status: 'joined' };
      }
      if (response.status === 422) {
        const reason = response.headers.get(WAITLIST_ERROR_HEADER);
        if (reason === 'invalid_email') return { status: 'invalid_email' };
        if (reason === 'consent_required') return { status: 'consent' };
        if (reason === 'challenge_required') return { status: 'robot' };
      }
      return { status: 'failed' };
    },
  };
}

const INVITE_LINK_STATUSES: readonly string[] = [
  'valid',
  'expired',
  'used',
  'revoked',
  'not_found',
];

function isInviteLinkStatus(value: unknown): value is InviteLinkStatus {
  return typeof value === 'string' && INVITE_LINK_STATUSES.includes(value);
}

const SIGNUP_REFUSALS: readonly string[] = [
  'invite_required',
  'invite_email_mismatch',
  'invite_invalid',
];

/** Recusa do beta fechado: 422 com o motivo no header. */
function signupRefusal(response: Response): SignupRefused | null {
  if (response.status !== 422) return null;
  const reason = response.headers.get(SIGNUP_ERROR_HEADER);
  return reason && SIGNUP_REFUSALS.includes(reason)
    ? { status: 'refused', reason: reason as SignupRefusal }
    : null;
}

function rateLimited(response: Response): MagicLinkResult {
  const seconds = Number(
    response.headers.get('X-Retry-After') ?? response.headers.get('Retry-After'),
  );
  return {
    status: 'rate_limited',
    retryAfterSeconds:
      Number.isFinite(seconds) && seconds > 0 ? seconds : DEFAULT_RETRY_AFTER_SECONDS,
  };
}

/** `2026-12-02T13:00:00Z` → `02/12`, no fuso de São Paulo. */
export function sinceLabel(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return new Intl.DateTimeFormat('pt-BR', {
    day: '2-digit',
    month: '2-digit',
    timeZone: 'America/Sao_Paulo',
  }).format(date);
}

/** `code` do erro: o do Better Auth (`INVALID_EMAIL`) ou o do problem+json das nossas rotas. */
async function errorCode(response: Response): Promise<string | null> {
  const body = (await response.json().catch(() => null)) as { code?: unknown } | null;
  return typeof body?.code === 'string' ? body.code : null;
}
