// Worker do site estático (F1-05, D-58): serve o `dist/client` do build e só faz uma coisa a
// mais, mandar `www.<domínio>` para o domínio sem `www` (301, mesmo caminho e query). Nenhum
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
    return env.ASSETS.fetch(request);
  },
};
