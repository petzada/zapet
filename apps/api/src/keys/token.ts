// Formato das API keys (D-18, D-57): `zp_<modo>_<segredo>`, com o segredo em base62.
//
// - A key em claro existe só na memória da requisição que a cria e na resposta dessa criação.
//   Nunca vai para o banco, log ou Sentry: o banco guarda só o SHA-256 (hex) e o prefixo visível.
// - O prefixo visível (`zp_live_7Kx2`) é o modo + os 4 primeiros caracteres do segredo, como na
//   tela de keys. Ele identifica a key na lista sem permitir reconstruí-la.
// - SHA-256 sem sal basta: o segredo tem ~190 bits aleatórios, então não há dicionário a atacar,
//   e o hash determinístico permite achar a key por índice único (`app.resolve_api_key`).

export const API_KEY_MODES = ['test', 'live'] as const;
export type ApiKeyMode = (typeof API_KEY_MODES)[number];

const ALPHABET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
/** Caracteres aleatórios depois de `zp_<modo>_`: 32 em base62 ≈ 190 bits. */
export const SECRET_LENGTH = 32;
/** Caracteres do segredo que aparecem no prefixo visível. */
export const VISIBLE_SECRET_CHARS = 4;
/** Maior múltiplo de 62 que cabe num byte: acima dele o byte é descartado (sem viés). */
const UNBIASED_LIMIT = 248;

const KEY_RE = /^zp_(live|test)_([0-9A-Za-z]{32})$/;

export interface GeneratedApiKey {
  /** A key em claro. Mostre uma vez e descarte. */
  readonly key: string;
  /** Prefixo visível, ex.: `zp_test_4fK9`. */
  readonly prefix: string;
  /** SHA-256 da key em hex (64 caracteres), o que vai para o banco. */
  readonly hash: string;
}

export function isApiKeyMode(value: unknown): value is ApiKeyMode {
  return value === 'test' || value === 'live';
}

/** Gera uma key nova do modo dado. */
export async function generateApiKey(mode: ApiKeyMode): Promise<GeneratedApiKey> {
  const secret = randomBase62(SECRET_LENGTH);
  const key = `zp_${mode}_${secret}`;
  return {
    key,
    prefix: `zp_${mode}_${secret.slice(0, VISIBLE_SECRET_CHARS)}`,
    hash: await hashApiKey(key),
  };
}

/** Modo de uma key bem formada, ou `null` se o texto não tem o formato de uma key do Zapet. */
export function parseApiKey(raw: string): ApiKeyMode | null {
  const match = KEY_RE.exec(raw);
  return match ? (match[1] as ApiKeyMode) : null;
}

/** SHA-256 da key em hex minúsculo, o formato da coluna `api_keys.key_hash`. */
export async function hashApiKey(key: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(key));
  let hex = '';
  for (const byte of new Uint8Array(digest)) hex += byte.toString(16).padStart(2, '0');
  return hex;
}

/** Texto aleatório em base62, sem viés (também usado pelo token do link de conexão, F3-05). */
export function randomBase62(length: number): string {
  let out = '';
  while (out.length < length) {
    const bytes = crypto.getRandomValues(new Uint8Array(length * 2));
    for (const byte of bytes) {
      if (byte >= UNBIASED_LIMIT) continue;
      out += ALPHABET[byte % 62];
      if (out.length === length) break;
    }
  }
  return out;
}
