// Comparação do segredo do ingress e `request_id` das respostas.

/**
 * Compara dois textos em tempo constante: compara os SHA-256 dos dois byte a byte, sem sair
 * cedo, então nem o conteúdo nem o tamanho do segredo vazam pelo tempo de resposta.
 */
export async function safeEqual(a: string, b: string): Promise<boolean> {
  const encoder = new TextEncoder();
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

const ALPHABET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
const LENGTH = 20;

/** `req_` + 20 caracteres base62, o formato do `request_id` da OpenAPI (D-21). */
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
