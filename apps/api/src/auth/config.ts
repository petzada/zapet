// Configuração do login a partir dos bindings do Worker. Todo valor sensível chega por
// `wrangler secret put` (D-110); nada mora no código nem no wrangler.jsonc.
//
// Sem `BETTER_AUTH_SECRET`, `TURNSTILE_SECRET_KEY` ou conexão com o banco, as rotas `/auth/*`
// respondem 404, como se não existissem: o Worker publicado continua de pé sem elas.
import { connectionStringFromEnv } from '@zapet/db';
import type { Env } from '../env.js';

export interface AuthConfig {
  readonly secret: string;
  /** Origem pública do Worker da API (onde ficam `/auth/*`). */
  readonly baseURL: string;
  /** Origens que podem chamar o login e receber o redirect (o painel). */
  readonly trustedOrigins: readonly string[];
  readonly turnstileSecret: string;
  readonly connectionString: string;
  /**
   * Domínio do cookie de sessão antigo (`AUTH_COOKIE_DOMAIN`), só para apagá-lo na transição: o
   * cookie novo é host-only na API (`legacy-cookies.ts`). Opcional.
   */
  readonly legacyCookieDomain: string | undefined;
  /** Página de autorização do MCP (F5-03), se `MCP_AUTHORIZE_URL` vier configurado. */
  readonly mcpAuthorizeUrl: string | undefined;
  /** Google só liga com os dois secrets. */
  readonly google: { readonly clientId: string; readonly clientSecret: string } | undefined;
}

/** Tamanho mínimo do segredo do Better Auth (ele mesmo recusa menos de 32). */
const MIN_SECRET_LENGTH = 32;

export function authConfigFromEnv(env: Env | undefined, requestUrl: string): AuthConfig | null {
  const secret = env?.BETTER_AUTH_SECRET?.trim();
  const turnstileSecret = env?.TURNSTILE_SECRET_KEY?.trim();
  if (!env || !secret || secret.length < MIN_SECRET_LENGTH || !turnstileSecret) return null;

  let connectionString: string;
  try {
    connectionString = connectionStringFromEnv(env);
  } catch {
    return null;
  }

  const baseURL = env.BETTER_AUTH_URL?.trim() || new URL(requestUrl).origin;
  const googleId = env.GOOGLE_CLIENT_ID?.trim();
  const googleSecret = env.GOOGLE_CLIENT_SECRET?.trim();
  return {
    secret,
    baseURL,
    trustedOrigins: [baseURL, ...splitList(env.AUTH_TRUSTED_ORIGINS)],
    turnstileSecret,
    connectionString,
    legacyCookieDomain: env.AUTH_COOKIE_DOMAIN?.trim() || undefined,
    mcpAuthorizeUrl: env.MCP_AUTHORIZE_URL?.trim() || undefined,
    google:
      googleId && googleSecret ? { clientId: googleId, clientSecret: googleSecret } : undefined,
  };
}

function splitList(value: string | undefined): string[] {
  return (value ?? '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
}
