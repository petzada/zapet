// Segredo e assinatura dos webhooks (D-24).
//
// - Segredo: `whsec_` + 32 bytes aleatórios em base64url. Aparece em claro só na criação e na
//   troca (como a API key); no banco fica cifrado com AES-256-GCM, chave derivada do secret
//   `WEBHOOK_SECRETS_KEY` do Worker, e com o id do endpoint e do tenant como dados associados
//   (o texto cifrado de um endpoint não abre em outro). Nunca vai para log.
// - Assinatura: `Zapet-Signature: t=<unix>,v1=<hex>`, onde `v1` é o HMAC-SHA256 de
//   `<t>.<corpo>` com o segredo inteiro (string UTF-8) como chave. O `t` permite ao cliente
//   recusar replays fora da tolerância (padrão de 5 minutos em `verifyWebhookSignature`).

export const SECRET_PREFIX = 'whsec_';
/** Mínimo de caracteres do `WEBHOOK_SECRETS_KEY` (o mesmo do Better Auth). */
export const MIN_SECRETS_KEY_LENGTH = 32;
/** Quantos caracteres do segredo aparecem no painel (`whsec_` + 4). */
export const SECRET_VISIBLE_LENGTH = SECRET_PREFIX.length + 4;
/** Tolerância padrão do `t` na verificação (proteção contra replay). */
export const SIGNATURE_TOLERANCE_SECONDS = 300;

const CIPHER_VERSION = 'v1';
const encoder = new TextEncoder();

/** Segredo novo, em claro. Mostre uma vez e guarde só `encryptSecret(...)`. */
export function generateSecret(): string {
  return `${SECRET_PREFIX}${base64url(crypto.getRandomValues(new Uint8Array(32)))}`;
}

export function secretPrefix(secret: string): string {
  return secret.slice(0, SECRET_VISIBLE_LENGTH);
}

/** `WEBHOOK_SECRETS_KEY` utilizável (32+ caracteres, sem espaços nas pontas), ou `null`. */
export function usableSecretsKey(raw: string | undefined): string | null {
  const key = raw?.trim();
  return key && key.length >= MIN_SECRETS_KEY_LENGTH ? key : null;
}

/** Contexto que amarra o texto cifrado ao endpoint (dados associados do AES-GCM). */
export interface SecretContext {
  readonly tenantId: string;
  readonly endpointId: string;
}

export async function encryptSecret(
  masterKey: string,
  secret: string,
  context: SecretContext,
): Promise<string> {
  const key = await aesKey(masterKey);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const sealed = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: associatedData(context) },
    key,
    encoder.encode(secret),
  );
  return `${CIPHER_VERSION}:${base64(iv)}:${base64(new Uint8Array(sealed))}`;
}

export async function decryptSecret(
  masterKey: string,
  ciphertext: string,
  context: SecretContext,
): Promise<string> {
  const [version, ivB64, sealedB64] = ciphertext.split(':');
  if (version !== CIPHER_VERSION || !ivB64 || !sealedB64) {
    throw new Error('webhooks: segredo cifrado em formato desconhecido');
  }
  const opened = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: fromBase64(ivB64), additionalData: associatedData(context) },
    await aesKey(masterKey),
    fromBase64(sealedB64),
  );
  return new TextDecoder().decode(opened);
}

/** Valor do header `Zapet-Signature` para o corpo exato que será enviado. */
export async function signWebhook(
  secret: string,
  body: string,
  timestampSeconds: number,
): Promise<string> {
  return `t=${timestampSeconds},v1=${await hmacHex(secret, `${timestampSeconds}.${body}`)}`;
}

export interface VerifyOptions {
  /** Segundos de tolerância entre `t` e agora. */
  readonly toleranceSeconds?: number;
  /** Agora, em segundos Unix (para testes). */
  readonly nowSeconds?: number;
}

/**
 * Confere `Zapet-Signature` contra o corpo cru recebido: formato, `t` dentro da tolerância e
 * HMAC em tempo constante. Referência para o `zapet.webhooks.verify` do SDK (D-25).
 */
export async function verifyWebhookSignature(
  secret: string,
  header: string | null | undefined,
  body: string,
  options: VerifyOptions = {},
): Promise<boolean> {
  const match = /^t=(\d+),v1=([0-9a-f]{64})$/.exec(header ?? '');
  if (!match) return false;
  const t = Number(match[1]);
  const now = options.nowSeconds ?? Math.floor(Date.now() / 1000);
  if (Math.abs(now - t) > (options.toleranceSeconds ?? SIGNATURE_TOLERANCE_SECONDS)) return false;
  const expected = await hmacHex(secret, `${t}.${body}`);
  return constantTimeEqual(expected, match[2] ?? '');
}

async function hmacHex(secret: string, payload: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', key, encoder.encode(payload)));
  return [...mac].map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function aesKey(masterKey: string): Promise<CryptoKey> {
  if (masterKey.length < MIN_SECRETS_KEY_LENGTH)
    throw new Error('webhooks: WEBHOOK_SECRETS_KEY curta demais');
  const raw = await crypto.subtle.digest('SHA-256', encoder.encode(masterKey));
  return crypto.subtle.importKey('raw', raw, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
}

function associatedData(context: SecretContext): Uint8Array {
  return encoder.encode(`zapet-webhook:${context.tenantId}:${context.endpointId}`);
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

function fromBase64(value: string): Uint8Array {
  const binary = atob(value);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}
