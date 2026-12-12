// CORS do painel: a única exceção ao "CORS fechado" da D-79. O painel mora em outra origem e
// chama `/auth/*` e `/dashboard/*` com o cookie de sessão, então só essas rotas liberam o
// navegador, e só para as origens listadas em `AUTH_TRUSTED_ORIGINS` (com credenciais).
//
// - Origem fora da lista (ou sem lista configurada): nenhum `Access-Control-*` sai, e o
//   navegador barra a leitura da resposta.
// - Nunca `*`: com credenciais, a origem volta sempre exata.
// - A API pública `/v1/*` não passa por aqui; lá vale o `blockBrowserRequests`.
import type { MiddlewareHandler } from 'hono';
import type { Env } from '../env.js';

const ALLOW_METHODS = 'GET, POST, PATCH, PUT, DELETE';
// X-Turnstile-Token: o painel manda o token do Turnstile do login (F2-01) neste header.
const ALLOW_HEADERS = 'Content-Type, Accept, X-Turnstile-Token';
const MAX_AGE_SECONDS = '600';

/** Origens do painel, de `AUTH_TRUSTED_ORIGINS` (separadas por vírgula). */
export function panelOrigins(env: Pick<Env, 'AUTH_TRUSTED_ORIGINS'> | undefined): string[] {
  return (env?.AUTH_TRUSTED_ORIGINS ?? '')
    .split(',')
    .map((item) => item.trim())
    .filter((item) => item !== '' && item !== '*');
}

export interface PanelCorsOptions {
  /** Headers da resposta que o painel pode ler (`Access-Control-Expose-Headers`). */
  readonly exposeHeaders?: readonly string[];
}

export function panelCors(options: PanelCorsOptions = {}): MiddlewareHandler<{ Bindings: Env }> {
  const expose = (options.exposeHeaders ?? []).join(', ');
  return async (c, next) => {
    const origin = c.req.header('Origin');
    const allowed = origin !== undefined && panelOrigins(c.env).includes(origin);

    if (allowed && c.req.method === 'OPTIONS' && c.req.header('Access-Control-Request-Method')) {
      return new Response(null, {
        status: 204,
        headers: {
          'Access-Control-Allow-Origin': origin,
          'Access-Control-Allow-Credentials': 'true',
          'Access-Control-Allow-Methods': ALLOW_METHODS,
          'Access-Control-Allow-Headers': ALLOW_HEADERS,
          'Access-Control-Max-Age': MAX_AGE_SECONDS,
          Vary: 'Origin',
        },
      });
    }

    await next();
    c.res.headers.append('Vary', 'Origin');
    if (allowed) {
      c.res.headers.set('Access-Control-Allow-Origin', origin);
      c.res.headers.set('Access-Control-Allow-Credentials', 'true');
      if (expose) c.res.headers.set('Access-Control-Expose-Headers', expose);
    }
    return undefined;
  };
}
