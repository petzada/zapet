// URL do endpoint do cliente: só `https` público (regra contra SSRF). Conferida ao gravar e de
// novo antes de cada entrega (a regra pode endurecer depois de a URL ter sido gravada).
//
// - `https:` na porta padrão, sem usuário/senha na URL e com até 2048 caracteres.
// - Nada de `localhost`, nomes sem ponto, sufixos internos (`.local`, `.internal`...) nem IP
//   literal privado, reservado ou de loopback. IPv6 literal é recusado por inteiro.
// - Nada que aponte para o próprio Zapet (evita laço de entrega).
//
// O parser WHATWG (`new URL`) já normaliza IPv4 escrito em decimal, octal ou hex
// (`https://2130706433` → `127.0.0.1`), então a checagem de IP vale para todas as grafias.
// Resolução de DNS para IP privado não é possível daqui; o `fetch` do Worker sai pela rede da
// Cloudflare, que não alcança redes privadas, e não segue redirect (`redirect: 'manual'`).

export const MAX_WEBHOOK_URL_LENGTH = 2048;

export type UrlRejection =
  | 'invalid'
  | 'not_https'
  | 'credentials'
  | 'port'
  | 'too_long'
  | 'private_host';

export type UrlCheck = { ok: true; url: string } | { ok: false; reason: UrlRejection };

const BLOCKED_SUFFIXES = [
  '.localhost',
  '.local',
  '.internal',
  '.intranet',
  '.lan',
  '.home',
  '.corp',
  '.home.arpa',
  '.test',
  '.example',
  '.invalid',
  // O próprio Zapet: um webhook apontando para cá viraria laço.
  '.zapet.com.br',
  '.zapet.dev',
];
const BLOCKED_HOSTS = new Set(['localhost', 'zapet.com.br', 'zapet.dev']);

/** Confere a URL e devolve a forma normalizada que vai para o banco. */
export function checkWebhookUrl(raw: unknown): UrlCheck {
  if (typeof raw !== 'string') return { ok: false, reason: 'invalid' };
  const value = raw.trim();
  if (value.length > MAX_WEBHOOK_URL_LENGTH) return { ok: false, reason: 'too_long' };
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return { ok: false, reason: 'invalid' };
  }
  if (url.protocol !== 'https:') return { ok: false, reason: 'not_https' };
  if (url.username !== '' || url.password !== '') return { ok: false, reason: 'credentials' };
  if (url.port !== '' && url.port !== '443') return { ok: false, reason: 'port' };
  if (isPrivateHost(url.hostname)) return { ok: false, reason: 'private_host' };
  url.hash = '';
  const normalized = url.toString();
  if (normalized.length > MAX_WEBHOOK_URL_LENGTH) return { ok: false, reason: 'too_long' };
  return { ok: true, url: normalized };
}

/** Texto do `detail` para cada recusa, em pt-BR. Nunca ecoa a URL recebida. */
export function rejectionDetail(reason: UrlRejection): string {
  switch (reason) {
    case 'invalid':
      return 'A URL do webhook não é válida.';
    case 'not_https':
      return 'A URL do webhook precisa começar com https://.';
    case 'credentials':
      return 'A URL do webhook não pode ter usuário ou senha.';
    case 'port':
      return 'A URL do webhook precisa usar a porta padrão do https (443).';
    case 'too_long':
      return `A URL do webhook pode ter até ${MAX_WEBHOOK_URL_LENGTH} caracteres.`;
    case 'private_host':
      return 'A URL do webhook precisa ser um endereço público na internet.';
  }
}

function isPrivateHost(rawHost: string): boolean {
  const host = rawHost.toLowerCase().replace(/\.$/, '');
  if (host === '' || BLOCKED_HOSTS.has(host)) return true;
  if (BLOCKED_SUFFIXES.some((suffix) => host.endsWith(suffix))) return true;
  // IPv6 literal (`[::1]`, `[fd00::]`, `[::ffff:127.0.0.1]`...): recusado por inteiro.
  if (host.startsWith('[') || host.includes(':')) return true;
  const ipv4 = parseIpv4(host);
  if (ipv4 !== null) return isReservedIpv4(ipv4);
  // Nome sem ponto (`intranet`, `metadata`) só resolve em rede interna.
  return !host.includes('.');
}

function parseIpv4(host: string): [number, number, number, number] | null {
  const parts = host.split('.');
  if (parts.length !== 4 || !parts.every((p) => /^\d{1,3}$/.test(p))) return null;
  const octets = parts.map(Number);
  if (octets.some((o) => o > 255)) return null;
  return octets as [number, number, number, number];
}

/** Faixas que não são internet pública (RFC 6890 e afins). */
function isReservedIpv4([a, b, c]: [number, number, number, number]): boolean {
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 0 && (c === 0 || c === 2)) ||
    (a === 192 && b === 88 && c === 99) ||
    (a === 192 && b === 168) ||
    (a === 198 && (b === 18 || b === 19)) ||
    (a === 198 && b === 51 && c === 100) ||
    (a === 203 && b === 0 && c === 113) ||
    a >= 224
  );
}
