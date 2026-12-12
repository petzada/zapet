// Segredos de terceiros das ferramentas do agente (F8-05): o token do sistema do cliente
// (`customer_api`) e o refresh token da Google Agenda. Nunca em claro no banco nem em log.
//
// - Cifra: AES-256-GCM (autenticada), IV aleatório de 96 bits por registro, chave derivada por
//   HKDF-SHA256 do secret `AGENT_SECRETS_KEY` do Worker (32+ caracteres), separada da chave dos
//   webhooks. Dados associados amarram o texto cifrado ao tenant, ao agente e ao tipo da
//   integração: o cifrado de um agente não abre em outro.
// - Rotação: o registro guarda o id da chave (`kid`, impressão digital curta derivada da própria
//   chave). `AGENT_SECRETS_KEY` aceita várias chaves separadas por vírgula: a primeira cifra; todas
//   abrem (pelo `kid`). Para trocar: `nova,antiga`; tire a antiga quando nada mais a usar.
// - `state` do OAuth do Google: carga em base64url + HMAC-SHA256 com a chave atual (outro
//   rótulo de derivação). O uso único vem do `oauth_nonce` gravado na integração. O
//   `code_verifier` do PKCE é derivado do nonce (HMAC), então não precisa ser guardado.
//
// Sem a chave, nada é guardado: as rotas respondem 404 (recurso indisponível), como a mídia sem
// `MEDIA_URL_SECRET`.

export const MIN_AGENT_SECRETS_KEY_LENGTH = 32;
const CIPHER_VERSION = 'v1';
const encoder = new TextEncoder();

export type SecretKind = 'customer_api' | 'google_calendar';

export interface SecretScope {
  readonly tenantId: string;
  readonly agentId: string;
  readonly kind: SecretKind;
}

/**
 * `AGENT_SECRETS_KEY` utilizável, ou `null`. Uma ou mais chaves separadas por vírgula (a primeira
 * cifra, todas abrem); cada uma com 32+ caracteres. Uma chave curta invalida o conjunto todo.
 */
export function usableAgentSecretsKey(raw: string | undefined): string | null {
  const keys = splitKeys(raw ?? '');
  if (keys.length === 0 || keys.some((k) => k.length < MIN_AGENT_SECRETS_KEY_LENGTH)) return null;
  return keys.join(',');
}

/** Formato: `v1:<kid>:<iv base64>:<cifrado base64>`. */
export async function sealSecret(
  masterKey: string,
  secret: string,
  scope: SecretScope,
): Promise<string> {
  const current = currentKey(masterKey);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const sealed = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: associatedData(scope) },
    await aesKey(current),
    encoder.encode(secret),
  );
  return `${CIPHER_VERSION}:${await keyId(current)}:${base64(iv)}:${base64(new Uint8Array(sealed))}`;
}

/** Abre com a chave do `kid` gravado. Lança `SecretUnavailableError` se não dá para abrir. */
export async function openSecret(
  masterKey: string,
  ciphertext: string,
  scope: SecretScope,
): Promise<string> {
  const [version, kid, ivB64, sealedB64, ...rest] = ciphertext.split(':');
  if (version !== CIPHER_VERSION || !kid || !ivB64 || !sealedB64 || rest.length > 0) {
    throw new SecretUnavailableError('format');
  }
  let key: string | undefined;
  for (const candidate of splitKeys(masterKey)) {
    if ((await keyId(candidate)) === kid) {
      key = candidate;
      break;
    }
  }
  if (!key) throw new SecretUnavailableError('unknown_key');
  try {
    const opened = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: fromBase64(ivB64), additionalData: associatedData(scope) },
      await aesKey(key),
      fromBase64(sealedB64),
    );
    return new TextDecoder().decode(opened);
  } catch {
    throw new SecretUnavailableError('decrypt');
  }
}

/** O segredo guardado não abre (chave trocada sem manter a antiga, registro adulterado...). */
export class SecretUnavailableError extends Error {
  override readonly name = 'SecretUnavailableError';
  constructor(readonly code: 'format' | 'unknown_key' | 'decrypt') {
    super(`agents: segredo indisponível (${code})`);
  }
}

/** `code_verifier` do PKCE (RFC 7636) para o nonce do `state`: 43 caracteres base64url. */
export async function pkceVerifier(masterKey: string, nonce: string): Promise<string> {
  return hmac(currentKey(masterKey), `pkce:${nonce}`);
}

/** `code_challenge` S256 do verifier. */
export async function pkceChallenge(verifier: string): Promise<string> {
  return base64url(new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(verifier))));
}

/** Carga do `state` do OAuth: quem pediu, qual agente, nonce de uso único e validade. */
export interface OAuthState {
  readonly tenantId: string;
  readonly agentId: string;
  readonly nonce: string;
  /** Validade em segundos Unix. */
  readonly expiresAt: number;
}

export async function signState(masterKey: string, state: OAuthState): Promise<string> {
  const payload = base64url(
    encoder.encode(
      JSON.stringify({ t: state.tenantId, a: state.agentId, n: state.nonce, e: state.expiresAt }),
    ),
  );
  return `${payload}.${await hmac(currentKey(masterKey), payload)}`;
}

/** Confere assinatura e validade. `null` em qualquer problema (sem dizer qual). */
export async function verifyState(
  masterKey: string,
  raw: string | null | undefined,
  nowSeconds: number,
): Promise<OAuthState | null> {
  if (typeof raw !== 'string' || raw.length > 1000) return null;
  const [payload, mac] = raw.split('.');
  if (!payload || !mac) return null;
  if (!constantTimeEqual(await hmac(currentKey(masterKey), payload), mac)) return null;
  let data: unknown;
  try {
    data = JSON.parse(new TextDecoder().decode(fromBase64(fromUrl(payload))));
  } catch {
    return null;
  }
  if (typeof data !== 'object' || data === null) return null;
  const { t, a, n, e } = data as Record<string, unknown>;
  if (typeof t !== 'string' || typeof a !== 'string' || typeof n !== 'string') return null;
  if (typeof e !== 'number' || e < nowSeconds) return null;
  return { tenantId: t, agentId: a, nonce: n, expiresAt: e };
}

/** Nonce aleatório (base64url de 24 bytes). */
export function randomNonce(): string {
  return base64url(crypto.getRandomValues(new Uint8Array(24)));
}

async function aesKey(masterKey: string): Promise<CryptoKey> {
  const raw = await derive(masterKey, 'zapet-agent-secrets:aes');
  return crypto.subtle.importKey('raw', raw, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
}

/** Impressão digital curta da chave (12 caracteres base64url), sem revelar a chave. */
async function keyId(masterKey: string): Promise<string> {
  return base64url(new Uint8Array(await derive(masterKey, 'zapet-agent-secrets:kid'))).slice(0, 12);
}

function splitKeys(raw: string): string[] {
  return raw
    .split(',')
    .map((k) => k.trim())
    .filter((k) => k !== '');
}

function currentKey(masterKey: string): string {
  const [first] = splitKeys(masterKey);
  if (!first) throw new Error('agents: AGENT_SECRETS_KEY vazia');
  return first;
}

async function hmac(masterKey: string, payload: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    await derive(masterKey, 'zapet-agent-secrets:state'),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  return base64url(new Uint8Array(await crypto.subtle.sign('HMAC', key, encoder.encode(payload))));
}

/** HKDF-SHA256 (RFC 5869): 32 bytes por rótulo, a partir da chave mestra. */
async function derive(masterKey: string, label: string): Promise<ArrayBuffer> {
  if (masterKey.length < MIN_AGENT_SECRETS_KEY_LENGTH) {
    throw new Error('agents: AGENT_SECRETS_KEY curta demais');
  }
  const ikm = await crypto.subtle.importKey('raw', encoder.encode(masterKey), 'HKDF', false, [
    'deriveBits',
  ]);
  return crypto.subtle.deriveBits(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt: encoder.encode('zapet-agent-secrets'),
      info: encoder.encode(label),
    },
    ikm,
    256,
  );
}

function associatedData(scope: SecretScope): Uint8Array {
  return encoder.encode(`zapet-agent:${scope.kind}:${scope.tenantId}:${scope.agentId}`);
}

function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function base64(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function base64url(bytes: Uint8Array): string {
  return base64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromUrl(value: string): string {
  const padded = value.replace(/-/g, '+').replace(/_/g, '/');
  return padded + '='.repeat((4 - (padded.length % 4)) % 4);
}

function fromBase64(value: string): Uint8Array {
  const binary = atob(value);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}
