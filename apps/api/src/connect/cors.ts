// CORS da página de conexão (F3-05): `conectar.zapet.dev` chama `/connect/*` direto do navegador.
// Só as origens de `CONNECT_ORIGINS` (separadas por vírgula; `*` é ignorado). Sem credenciais: a
// página não tem sessão nem cookie, a credencial é o token no caminho. Fora da lista, nenhum
// `Access-Control-*` sai e o navegador barra a leitura.
//
// Domínio próprio (F7-02, D-14): a página aberta no domínio do cliente (`https://conectar.agencia...`)
// também passa, se o domínio estiver ativo numa conta com a flag `connect.custom_domain` ligada.
import type { MiddlewareHandler } from 'hono';
import type { Env } from '../env.js';
import { isActiveConnectDomain } from '../team/public.js';

const ALLOW_METHODS = 'GET, POST';
const ALLOW_HEADERS = 'Content-Type, Accept';
const EXPOSE_HEADERS = 'Retry-After';
const MAX_AGE_SECONDS = '600';

/** Origens da página de conexão, de `CONNECT_ORIGINS`. */
export function connectOrigins(env: Pick<Env, 'CONNECT_ORIGINS'> | undefined): string[] {
  return (env?.CONNECT_ORIGINS ?? '')
    .split(',')
    .map((item) => item.trim())
    .filter((item) => item !== '' && item !== '*');
}

export function connectCors(): MiddlewareHandler<{ Bindings: Env }> {
  return async (c, next) => {
    const origin = c.req.header('Origin');
    const allowed =
      origin !== undefined &&
      (connectOrigins(c.env).includes(origin) || (await isActiveConnectDomain(c.env, origin)));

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
    // A resposta 101 do WebSocket tem cabeçalhos imutáveis e não passa por CORS.
    if (c.res.status === 101) return undefined;
    c.res.headers.append('Vary', 'Origin');
    if (allowed) {
      c.res.headers.set('Access-Control-Allow-Origin', origin);
      c.res.headers.set('Access-Control-Expose-Headers', EXPOSE_HEADERS);
    }
    return undefined;
  };
}
