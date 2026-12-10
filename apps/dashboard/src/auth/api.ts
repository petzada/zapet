// Chamadas da Entrada às rotas reais de `apps/api/src/auth` (Better Auth em `/auth/*`):
// - `POST /auth/sign-in/magic-link`: pede o link; o token do Turnstile vai no header.
// - `POST /auth/sign-in/social`: devolve o endereço do Google para onde o navegador vai.
// - `POST /auth/terms`: aceite dos termos já logado; no 1º acesso cria a conta e o sandbox.
// O `fetch` é injetável: nos testes entra um falso, e nada chama produção.
import type { Me } from '../shell';

export const TURNSTILE_HEADER = 'X-Turnstile-Token';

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
      if (response.status === 429) {
        const seconds = Number(
          response.headers.get('X-Retry-After') ?? response.headers.get('Retry-After'),
        );
        return {
          status: 'rate_limited',
          retryAfterSeconds:
            Number.isFinite(seconds) && seconds > 0 ? seconds : DEFAULT_RETRY_AFTER_SECONDS,
        };
      }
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
      if (!response.ok) throw new AuthRequestError(response.status);
      return (await response.json()) as Me;
    },
  };
}

/** `code` do erro: o do Better Auth (`INVALID_EMAIL`) ou o do problem+json das nossas rotas. */
async function errorCode(response: Response): Promise<string | null> {
  const body = (await response.json().catch(() => null)) as { code?: unknown } | null;
  return typeof body?.code === 'string' ? body.code : null;
}
