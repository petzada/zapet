// Segredos de terceiros das ferramentas do agente (F8-05): o token do sistema do cliente
// (`customer_api`) e o refresh token da Google Agenda. Nunca em claro no banco nem em log.
//
// - Cifra: AES-256-GCM com chave derivada do secret `AGENT_SECRETS_KEY` do Worker (32+
//   caracteres), separada da chave dos webhooks. Dados associados amarram o texto cifrado ao
//   tenant, ao agente e ao tipo da integração: o cifrado de um agente não abre em outro.
// - `state` do OAuth do Google: carga em base64url + HMAC-SHA256 com a mesma chave (outro
//   rótulo de derivação). O uso único vem do `oauth_nonce` gravado na integração.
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

/** `AGENT_SECRETS_KEY` utilizável (32+ caracteres, sem espaços nas pontas), ou `null`. */
export function usableAgentSecretsKey(raw: string | undefined): string | null {
  const key = raw?.trim();
  return key && key.length >= MIN_AGENT_SECRETS_KEY_LENGTH ? key : null;
}

export async function sealSecret(
  masterKey: string,
  secret: string,
  scope: SecretScope,
): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const sealed = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: associatedData(scope) },
    await aesKey(masterKey),
    encoder.encode(secret),
  );
  return `${CIPHER_VERSION}:${base64(iv)}:${base64(new Uint8Array(sealed))}`;
}

export async function openSecret(
  masterKey: string,
  ciphertext: string,
  scope: SecretScope,
): Promise<string> {
  const [version, ivB64, sealedB64] = ciphertext.split(':');
  if (version !== CIPHER_VERSION || !ivB64 || !sealedB64) {
    throw new Error('agents: segredo cifrado em formato desconhecido');
  }
  const opened = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: fromBase64(ivB64), additionalData: associatedData(scope) },
    await aesKey(masterKey),
    fromBase64(sealedB64),
  );
  return new TextDecoder().decode(opened);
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
  return `${payload}.${await hmac(masterKey, payload)}`;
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
  if (!constantTimeEqual(await hmac(masterKey, payload), mac)) return null;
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

async function derive(masterKey: string, label: string): Promise<ArrayBuffer> {
  if (masterKey.length < MIN_AGENT_SECRETS_KEY_LENGTH) {
    throw new Error('agents: AGENT_SECRETS_KEY curta demais');
  }
  return crypto.subtle.digest('SHA-256', encoder.encode(`${label}:${masterKey}`));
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
