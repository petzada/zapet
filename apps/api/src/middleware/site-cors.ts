// CORS do site (origens em `SITE_ORIGINS`), que é estático (D-58) e chama a lista de espera direto do
// navegador (F1-03). Vale só nas rotas internas montadas com ele, nunca no resto de `/v1`.
//
// - Só as origens de `SITE_ORIGINS` (separadas por vírgula). Fora da lista, ou sem lista, nenhum
//   `Access-Control-*` sai e o navegador barra a chamada.
// - Sem credenciais: o site não tem sessão nem cookie.
import type { MiddlewareHandler } from 'hono';
import type { Env } from '../env.js';

const ALLOW_METHODS = 'POST';
const ALLOW_HEADERS = 'Content-Type, Accept';
const MAX_AGE_SECONDS = '600';

/** Origens do site, de `SITE_ORIGINS`. `*` é ignorado: a lista é sempre explícita. */
export function siteOrigins(env: Pick<Env, 'SITE_ORIGINS'> | undefined): string[] {
  return (env?.SITE_ORIGINS ?? '')
    .split(',')
    .map((item) => item.trim())
    .filter((item) => item !== '' && item !== '*');
}

export interface SiteCorsOptions {
  /** Headers de resposta que o script do site pode ler. */
  readonly exposeHeaders?: readonly string[];
}

export function siteCors(options: SiteCorsOptions = {}): MiddlewareHandler<{ Bindings: Env }> {
  const expose = (options.exposeHeaders ?? []).join(', ');
  return async (c, next) => {
    const origin = c.req.header('Origin');
    const allowed = origin !== undefined && siteOrigins(c.env).includes(origin);

    if (c.req.method === 'OPTIONS' && c.req.header('Access-Control-Request-Method')) {
      if (!allowed) return new Response(null, { status: 204, headers: { Vary: 'Origin' } });
      return new Response(null, {
        status: 204,
        headers: {
          'Access-Control-Allow-Origin': origin,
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
      if (expose) c.res.headers.set('Access-Control-Expose-Headers', expose);
    }
    return undefined;
  };
}
