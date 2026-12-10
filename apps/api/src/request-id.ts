// `request_id` de toda requisição (D-21): `req_` + 20 caracteres base62, o formato que a
// OpenAPI exige (`^req_[A-Za-z0-9]+$`). Vai no corpo de todo erro e nas tags do Sentry, para
// o suporte achar a requisição. Nunca vem do cliente: é sempre gerado aqui.

const ALPHABET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
const LENGTH = 20;

export function generateRequestId(): string {
  // 62 * 4 = 248: descartar bytes >= 248 deixa a distribuição uniforme.
  let id = '';
  while (id.length < LENGTH) {
    const bytes = crypto.getRandomValues(new Uint8Array(LENGTH * 2));
    for (const byte of bytes) {
      if (byte >= 248) continue;
      id += ALPHABET[byte % 62];
      if (id.length === LENGTH) break;
    }
  }
  return `req_${id}`;
}
