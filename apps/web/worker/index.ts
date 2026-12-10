// Worker do site estático (F1-05, D-58): serve o `dist/client` do build e faz só duas coisas a
// mais: manda `www.<domínio>` para o domínio sem `www` (301, mesmo caminho e query) e devolve
// com 303 o POST do formulário enviado antes da hidratação. Nenhum
// domínio fixo aqui: as rotas ficam no wrangler.jsonc.

export interface WebEnv {
  readonly ASSETS: { fetch(request: Request): Promise<Response> };
}

/** `https://www.zapet.dev/a?b` → `https://zapet.dev/a?b`; `null` se não é `www.`. */
export function wwwRedirect(url: string): string | null {
  const target = new URL(url);
  if (!target.hostname.startsWith('www.')) return null;
  target.hostname = target.hostname.slice('www.'.length);
  target.protocol = 'https:';
  return target.toString();
}

export default {
  async fetch(request: Request, env: WebEnv): Promise<Response> {
    const redirect = wwwRedirect(request.url);
    if (redirect) return Response.redirect(redirect, 301);
    // O site é estático: um POST só chega aqui quando o formulário da lista é enviado antes de o
    // React assumir a página. O corpo (com o e-mail) é ignorado, nunca lido nem registrado; a
    // pessoa volta para a mesma página (303) e envia de novo, agora pela API.
    if (request.method === 'POST') {
      const back = new URL(request.url);
      back.search = '';
      return new Response(null, {
        status: 303,
        headers: { Location: back.toString(), 'Cache-Control': 'no-store' },
      });
    }
    return env.ASSETS.fetch(request);
  },
};
