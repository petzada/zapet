// Key nunca no navegador (D-79): a API pública `/v1` não aceita chamada vinda de navegador,
// nem com `zp_test_` nem com `zp_live_`. O CORS fica fechado (nenhum `Access-Control-*` sai
// daqui, nem no preflight) e a chamada recebe `403 browser_requests_blocked`, com o prompt
// pronto para mover a chamada para uma Edge Function ou servidor no `hint`.
//
// - Roda antes da autenticação: a key nem é lida, e o banco nem é aberto.
// - Só vale para `/v1/*`. O painel (`/auth/*`, `/dashboard/*`) é chamado do navegador de
//   propósito, pela sessão, e tem a barreira de origem dele (`dashboard/session.ts`).
// - Rotas internas sem key, feitas para o navegador (a lista de espera do site, F1-03), ficam
//   em `except` e têm o CORS delas (`site-cors.ts`).
import type { MiddlewareHandler } from 'hono';
import { ApiError } from '../errors.js';

/**
 * Valores de `Sec-Fetch-Mode` que só um script de página manda (fetch, XHR, WebSocket).
 * `navigate` fica de fora: abrir a URL na barra de endereço não carrega key nenhuma.
 */
const SCRIPT_FETCH_MODES = new Set(['cors', 'no-cors', 'same-origin', 'websocket']);

export const BROWSER_BLOCKED_DETAIL =
  'Chamadas à API do Zapet vindas do navegador são bloqueadas: a API key ficaria exposta no código do site.';

/** Prompt para colar na ferramenta de IA (Lovable, Bolt, Cursor...) ou seguir à mão. */
export const BROWSER_BLOCKED_HINT =
  'Mova a chamada para o servidor. Prompt para a sua IA: "Tire a chamada à API do Zapet do ' +
  'código do navegador. Crie uma Edge Function (ou rota de servidor) que chame a API do Zapet ' +
  'com o header Authorization: Bearer lido do secret ZAPET_API_KEY, e faça o front chamar essa ' +
  'função no lugar da API do Zapet. A key nunca pode aparecer no front nem no repositório." ' +
  'Depois, revogue em API keys qualquer key que já tenha ido para o navegador.';

/**
 * A requisição saiu de um script de página? (`Origin`, ou `Sec-Fetch-Mode` de fetch junto com
 * `Sec-Fetch-Site`.)
 *
 * O `fetch` do Node (undici) manda `Sec-Fetch-Mode: cors` sozinho, sem `Sec-Fetch-Site` nem
 * `Origin`; contar só o modo barraria todo servidor Node e o próprio SDK. Navegador sempre manda
 * `Sec-Fetch-Site` junto com o modo (é cabeçalho proibido, o script não tira).
 */
export function isBrowserRequest(headers: Headers): boolean {
  if (headers.has('Origin')) return true;
  if (!headers.has('Sec-Fetch-Site')) return false;
  const mode = headers.get('Sec-Fetch-Mode')?.trim().toLowerCase();
  return mode !== undefined && SCRIPT_FETCH_MODES.has(mode);
}

export interface BlockBrowserOptions {
  /** Paths exatos que não passam pelo bloqueio (rotas internas sem key, chamadas pelo site). */
  readonly except?: readonly string[];
}

export function blockBrowserRequests(options: BlockBrowserOptions = {}): MiddlewareHandler {
  const except = new Set(options.except ?? []);
  return async (c, next) => {
    if (except.has(c.req.path)) return next();
    if (isBrowserRequest(c.req.raw.headers)) {
      throw new ApiError('browser_requests_blocked', {
        detail: BROWSER_BLOCKED_DETAIL,
        hint: BROWSER_BLOCKED_HINT,
      });
    }
    await next();
    // CORS fechado: nada abaixo daqui libera a API pública para o navegador.
    const cors = [...c.res.headers.keys()].filter((name) =>
      name.toLowerCase().startsWith('access-control-'),
    );
    for (const name of cors) c.res.headers.delete(name);
  };
}
