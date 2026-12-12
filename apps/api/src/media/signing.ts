// URL assinada da mídia (F3-07, D-93.17, ALINHAMENTO S6): o arquivo é servido pelo próprio Worker
// em `<base>/media/<token>`, sem key e sem o domínio do R2 (o fornecedor não aparece).
//
// token = base64url(JSON {m, k, e}) + "." + base64url(HMAC-SHA256(MEDIA_URL_SECRET, parte 1))
//   m: uuid da mídia; k: chave no R2; e: validade em segundos Unix.
// A validade nunca passa do prazo da mídia: quem assina corta em `expires_at`. Assim o download
// não precisa do banco, e mídia vencida não abre nem com URL antiga.
//
// A chave do R2 não tem telefone nem conteúdo (só ids opacos); mesmo assim o token não vai para log.

export interface MediaToken {
  /** Uuid da mídia. */
  readonly mediaId: string;
  /** Chave do objeto no R2. */
  readonly key: string;
  /** Validade (ms desde a época). */
  readonly expiresAt: number;
}

/** Tamanho mínimo do segredo (como os outros segredos da API). */
export const MIN_SECRET_LENGTH = 32;

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/** Assina e devolve o token da URL. */
export async function signMediaToken(secret: string, token: MediaToken): Promise<string> {
  const payload = base64url(
    encoder.encode(
      JSON.stringify({ m: token.mediaId, k: token.key, e: Math.floor(token.expiresAt / 1000) }),
    ),
  );
  return `${payload}.${await hmac(secret, payload)}`;
}

export type VerifyResult =
  | { readonly ok: true; readonly token: MediaToken }
  | { readonly ok: false; readonly reason: 'invalid' | 'expired' };

/** Confere assinatura e validade. Assinatura errada e formato errado são o mesmo `invalid`. */
export async function verifyMediaToken(
  secret: string,
  raw: string,
  now: number = Date.now(),
): Promise<VerifyResult> {
  const parts = raw.split('.');
  if (parts.length !== 2 || raw.length > 2048) return { ok: false, reason: 'invalid' };
  const [payload, signature] = parts as [string, string];
  if (!(await safeEqual(await hmac(secret, payload), signature))) {
    return { ok: false, reason: 'invalid' };
  }
  let data: unknown;
  try {
    data = JSON.parse(decoder.decode(fromBase64url(payload)));
  } catch {
    return { ok: false, reason: 'invalid' };
  }
  if (
    typeof data !== 'object' ||
    data === null ||
    typeof (data as { m?: unknown }).m !== 'string' ||
    typeof (data as { k?: unknown }).k !== 'string' ||
    typeof (data as { e?: unknown }).e !== 'number'
  ) {
    return { ok: false, reason: 'invalid' };
  }
  const { m, k, e } = data as { m: string; k: string; e: number };
  const expiresAt = e * 1000;
  if (expiresAt <= now) return { ok: false, reason: 'expired' };
  return { ok: true, token: { mediaId: m, key: k, expiresAt } };
}

/** URL pública do arquivo. `base` sem barra no fim (ex.: `https://api.zapet.dev`). */
export function mediaUrl(base: string, token: string): string {
  return `${base.replace(/\/+$/, '')}/media/${token}`;
}

async function hmac(secret: string, payload: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  return base64url(new Uint8Array(await crypto.subtle.sign('HMAC', key, encoder.encode(payload))));
}

/** Compara em tempo constante (pelos SHA-256, que têm o mesmo tamanho). */
async function safeEqual(a: string, b: string): Promise<boolean> {
  const [ha, hb] = await Promise.all([
    crypto.subtle.digest('SHA-256', encoder.encode(a)),
    crypto.subtle.digest('SHA-256', encoder.encode(b)),
  ]);
  const va = new Uint8Array(ha);
  const vb = new Uint8Array(hb);
  let diff = 0;
  for (let i = 0; i < va.length; i++) diff |= (va[i] ?? 0) ^ (vb[i] ?? 0);
  return diff === 0;
}

function base64url(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64url(value: string): Uint8Array {
  if (!/^[A-Za-z0-9_-]*$/.test(value)) throw new Error('base64url inválido');
  const padded = value.replace(/-/g, '+').replace(/_/g, '/');
  const binary = atob(padded + '='.repeat((4 - (padded.length % 4)) % 4));
  return Uint8Array.from(binary, (ch) => ch.charCodeAt(0));
}
