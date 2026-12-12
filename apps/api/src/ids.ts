// Ids públicos no estilo Stripe (D-18): prefixo do recurso + o uuid interno em base62, com
// largura fixa. A conversão é reversível e estável (o mesmo uuid sempre gera o mesmo id), então
// não há coluna extra no banco e o id nunca muda. Ex.: `proj_0Xc3...` ↔ uuid de `projects.id`.
//
// Uso: `toPublicId('proj', uuid)` na saída e `fromPublicId('proj', raw)` na entrada. Entrada
// malformada ou de outro recurso vira `null`, e quem chama responde `404 not_found`.

/** Prefixos dos recursos públicos. Prefixo novo entra aqui. */
export const ID_PREFIXES = [
  'proj',
  'inst',
  'key',
  'wh',
  'dlv',
  'clink',
  'mcpa',
  'med',
  'agt',
  'arun',
  'kdoc',
  'lead',
  // Membros de time e convites (F7-02).
  'usr',
  'tinv',
] as const;
export type IdPrefix = (typeof ID_PREFIXES)[number];

const ALPHABET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
const BASE = 62n;
/** 62^22 > 2^128: 22 dígitos cabem qualquer uuid. */
const BODY_LENGTH = 22;
const MAX = 1n << 128n;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const BODY_RE = /^[0-9A-Za-z]{22}$/;

/** Id público de um uuid interno. Lança se o uuid for inválido (erro de programação). */
export function toPublicId(prefix: IdPrefix, uuid: string): string {
  if (!UUID_RE.test(uuid)) throw new Error(`ids: uuid inválido para ${prefix}`);
  let n = BigInt(`0x${uuid.replace(/-/g, '')}`);
  let body = '';
  for (let i = 0; i < BODY_LENGTH; i += 1) {
    body = ALPHABET[Number(n % BASE)] + body;
    n /= BASE;
  }
  return `${prefix}_${body}`;
}

/** Uuid interno de um id público, ou `null` se o id for malformado ou de outro recurso. */
export function fromPublicId(prefix: IdPrefix, raw: string | null | undefined): string | null {
  if (typeof raw !== 'string' || !raw.startsWith(`${prefix}_`)) return null;
  const body = raw.slice(prefix.length + 1);
  if (!BODY_RE.test(body)) return null;
  let n = 0n;
  for (const ch of body) n = n * BASE + BigInt(ALPHABET.indexOf(ch));
  if (n >= MAX) return null;
  const hex = n.toString(16).padStart(32, '0');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
