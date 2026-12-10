// Cloudflare Turnstile invisível no cadastro (D-101). O token vem do widget do painel e é
// conferido no siteverify com o secret do Worker (`TURNSTILE_SECRET_KEY`), nunca do código.
//
// Chaves de teste públicas da Cloudflare (servem para dev local e testes, nunca em produção):
// https://developers.cloudflare.com/turnstile/troubleshooting/testing/
export const TURNSTILE_TEST_SECRET_PASS = '1x0000000000000000000000000000000AA';
export const TURNSTILE_TEST_SECRET_FAIL = '2x0000000000000000000000000000000AA';
/** Token que o widget devolve com as sitekeys de teste. */
export const TURNSTILE_TEST_TOKEN = 'XXXX.DUMMY.TOKEN.XXXX';

export const TURNSTILE_SITEVERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';

/** Tamanho máximo do token aceito pelo siteverify. */
const MAX_TOKEN_LENGTH = 2048;

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface TurnstileInput {
  readonly secret: string;
  readonly token: string | null | undefined;
  readonly remoteIp?: string | undefined;
  readonly fetch?: FetchLike;
}

/** `true` só quando o siteverify confirma o token. Erro de rede ou resposta estranha: `false`. */
export async function verifyTurnstile(input: TurnstileInput): Promise<boolean> {
  const token = input.token?.trim();
  if (!token || token.length > MAX_TOKEN_LENGTH) return false;
  const body = new FormData();
  body.set('secret', input.secret);
  body.set('response', token);
  if (input.remoteIp) body.set('remoteip', input.remoteIp);
  try {
    const doFetch = input.fetch ?? ((url, init) => fetch(url, init));
    const response = await doFetch(TURNSTILE_SITEVERIFY_URL, { method: 'POST', body });
    if (!response.ok) return false;
    const result = (await response.json()) as { success?: unknown };
    return result.success === true;
  } catch {
    return false;
  }
}
