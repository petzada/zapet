// Transição do cookie de sessão de domínio (`Domain=zapet.dev`) para host-only em `api.zapet.dev`.
//
// Até a F7-02b o cookie da sessão ia com `Domain=<AUTH_COOKIE_DOMAIN>`, para ser dividido com o
// painel. O painel nunca leu o cookie: é uma SPA que chama `api.zapet.dev` com
// `credentials: 'include'`, e o navegador manda os cookies do host da API. Com os endereços das
// agências em `<slug>.zapet.dev` (página de conexão no Worker zapet-connect), o cookie de domínio
// passaria a ir também para eles. Por isso o Better Auth agora grava o cookie só no host da API.
//
// Quem entrou antes ainda tem o cookie velho, de domínio. Enquanto `AUTH_COOKIE_DOMAIN` existir,
// ele só serve para apagá-lo:
// - sair, entrar ou renovar a sessão (toda resposta de `/auth/*` que grava o cookie da sessão)
//   também expira os cookies velhos (`Domain=<domínio>; Max-Age=0`);
// - `GET /auth/me` (o painel chama ao abrir) regrava a sessão válida como host-only e expira a
//   velha, sem pedir login de novo.
// Depois de `SESSION_EXPIRES_IN_SECONDS` (30 dias) do deploy, nenhum cookie velho vale mais e o
// secret pode ser apagado.
import type { Auth } from './better-auth.js';
import { CONSENT_COOKIE } from './better-auth.js';

interface CookieAttributes {
  readonly secure?: boolean;
  readonly sameSite?: string;
  readonly path?: string;
  readonly httpOnly?: boolean;
}

interface NamedCookie {
  readonly name: string;
  readonly attributes: CookieAttributes;
}

async function authCookies(auth: Auth): Promise<{
  readonly session: NamedCookie;
  readonly all: readonly NamedCookie[];
}> {
  const { authCookies: cookies } = await auth.$context;
  const session = cookies.sessionToken as NamedCookie;
  return {
    session,
    all: [
      session,
      cookies.sessionData as NamedCookie,
      cookies.accountData as NamedCookie,
      cookies.dontRememberToken as NamedCookie,
    ],
  };
}

/** `Set-Cookie` que expira um cookie gravado com `Domain=<domain>`. */
export function expireDomainCookie(
  name: string,
  domain: string,
  options: { path: string; secure: boolean },
): string {
  return [
    `${name}=`,
    `Path=${options.path}`,
    `Domain=${domain}`,
    'Max-Age=0',
    'Expires=Thu, 01 Jan 1970 00:00:00 GMT',
    'HttpOnly',
    'SameSite=Lax',
    ...(options.secure ? ['Secure'] : []),
  ].join('; ');
}

function legacyExpirations(cookies: readonly NamedCookie[], domain: string): string[] {
  const secure = cookies[0]?.attributes.secure === true;
  return [
    ...cookies.map((cookie) =>
      expireDomainCookie(cookie.name, domain, {
        path: cookie.attributes.path ?? '/',
        secure: cookie.attributes.secure === true,
      }),
    ),
    expireDomainCookie(CONSENT_COOKIE, domain, { path: '/auth', secure }),
  ];
}

function withSetCookies(response: Response, cookies: readonly string[]): Response {
  const out = new Response(response.body, response);
  for (const cookie of cookies) out.headers.append('Set-Cookie', cookie);
  return out;
}

/**
 * Resposta de `/auth/*` que mexe no cookie da sessão (entrar, renovar, sair): os `Set-Cookie` que
 * expiram os cookies velhos de domínio, para irem junto. Sem domínio legado (ou se a resposta já
 * os leva), nenhum.
 */
export async function legacyExpirationsOnSessionChange(
  auth: Auth,
  response: Response,
  input: { legacyDomain: string | undefined; path: string },
): Promise<string[]> {
  if (!input.legacyDomain) return [];
  const { session, all } = await authCookies(auth);
  const setCookies = response.headers.getSetCookie();
  const domainAttr = `domain=${input.legacyDomain.toLowerCase()}`;
  if (setCookies.some((cookie) => cookie.toLowerCase().includes(domainAttr))) return [];
  const touchesSession =
    input.path.endsWith('/sign-out') ||
    setCookies.some((cookie) => cookie.startsWith(`${session.name}=`));
  return touchesSession ? legacyExpirations(all, input.legacyDomain) : [];
}

/**
 * Sessão válida em `GET /auth/me`: regrava o cookie dela como host-only (mesmo valor assinado, até
 * a validade da sessão) e expira os velhos de domínio. Se o navegador mandar o cookie duas vezes
 * (velho e novo), vale o primeiro, o mesmo que o Better Auth usou para achar a sessão.
 */
export async function migrateLegacySessionCookie(
  auth: Auth,
  response: Response,
  input: { legacyDomain: string | undefined; cookieHeader: string | null; expiresAt: Date },
): Promise<Response> {
  if (!input.legacyDomain) return response;
  const { session, all } = await authCookies(auth);
  const value = firstRawCookie(input.cookieHeader, session.name);
  const maxAge = Math.floor((input.expiresAt.getTime() - Date.now()) / 1000);
  const cookies = legacyExpirations(all, input.legacyDomain);
  if (value && maxAge > 0) {
    cookies.push(
      [
        `${session.name}=${value}`,
        `Path=${session.attributes.path ?? '/'}`,
        `Max-Age=${maxAge}`,
        'HttpOnly',
        'SameSite=Lax',
        ...(session.attributes.secure ? ['Secure'] : []),
      ].join('; '),
    );
  }
  return withSetCookies(response, cookies);
}

/**
 * Primeiro valor (cru, sem decodificar) de um cookie no header `Cookie`, ou `null`. É o que o
 * Better Auth lê (`better-call`: o primeiro de cada nome vale).
 */
export function firstRawCookie(header: string | null, name: string): string | null {
  if (!header) return null;
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq === -1 || part.slice(0, eq).trim() !== name) continue;
    const value = part.slice(eq + 1).trim();
    return COOKIE_VALUE.test(value) ? value : null;
  }
  return null;
}

/** `cookie-octet` da RFC 6265: nada de espaço, aspas, vírgula, ponto e vírgula ou barra invertida. */
const COOKIE_VALUE = /^[\x21\x23-\x2b\x2d-\x3a\x3c-\x5b\x5d-\x7e]+$/;
