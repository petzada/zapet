// Webhooks da Woovi. Portado de `garimpo/shared/pagamento/woovi` (`assinatura-do-aviso.ts`,
// `chaves-publicas.ts` e `aviso.ts`, D-127). Referência: fornecedores/woovi.md §6.
//
// Autenticidade: `x-webhook-signature` = base64(RSA-SHA256(corpo CRU)), conferida com a chave
// pública da Woovi, antes de qualquer `JSON.parse`. A chave do ambiente (`WOOVI_WEBHOOK_PUBLIC_KEY`)
// vale primeiro; se ela não validar, vale qualquer chave da lista `GET /api/v1/webhook/public-keys`
// (rotação), guardada por 1 h. Sem a chave do ambiente, nenhum webhook é aceito (falha fechada).
//
// Idempotência: a Woovi não manda id de entrega e não garante ordem (até 8 reentregas). O `id` do
// evento é `<evento>:<globalID>` (da parcela, do mandato ou da cobrança), único por fato; o índice
// único `(gateway, id)` fica com quem grava.
//
// O corpo traz CPF, e-mail, telefone e endereço do pagador: só o resumo (`WebhookEvent`) sai daqui.
import { markOfCorrelationId } from '../key.js';
import { installmentRef, pixChargeRef } from '../pix.js';
import type {
  WebhookEvent,
  WebhookEventKind,
  WebhookMark,
  WebhookRequest,
  WebhookVerification,
} from '../types.js';

export const WOOVI_SIGNATURE_HEADER = 'x-webhook-signature';

// ------------------------------------------------------------------------------------------------
// Leitura defensiva
// ------------------------------------------------------------------------------------------------

type Fields = Record<string, unknown>;

export function asRecord(value: unknown): Fields | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Fields)
    : null;
}

export function asText(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

export function asCents(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

// ------------------------------------------------------------------------------------------------
// Assinatura
// ------------------------------------------------------------------------------------------------

function base64ToBytes(base64: string): Uint8Array<ArrayBuffer> | null {
  try {
    const binary = atob(base64.replace(/\s+/g, ''));
    const bytes = new Uint8Array(new ArrayBuffer(binary.length));
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return bytes;
  } catch {
    return null;
  }
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

/**
 * Bytes DER (SPKI) da chave pública. Aceita PEM (com quebras reais ou `\n` escritos), o PEM
 * inteiro em Base64 (como a Woovi publica) ou só o corpo Base64 do SPKI.
 */
export function publicKeyDer(key: string): Uint8Array<ArrayBuffer> | null {
  let pem = key.trim().replace(/\\n/g, '\n');
  if (!pem) return null;
  if (!pem.includes('BEGIN')) {
    const bytes = base64ToBytes(pem);
    if (!bytes) return null;
    const decoded = new TextDecoder().decode(bytes);
    if (decoded.includes('BEGIN')) pem = decoded;
    else return bytes;
  }
  const body = pem
    .replace(/-----BEGIN [^-]+-----/, '')
    .replace(/-----END [^-]+-----/, '')
    .replace(/\s+/g, '');
  return body ? base64ToBytes(body) : null;
}

const RSA = { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' } as const;
const imported = new Map<string, Promise<CryptoKey | null>>();

function importPublicKey(key: string): Promise<CryptoKey | null> {
  let found = imported.get(key);
  if (!found) {
    const der = publicKeyDer(key);
    found = der
      ? crypto.subtle.importKey('spki', der, RSA, false, ['verify']).catch(() => null)
      : Promise.resolve(null);
    imported.set(key, found);
  }
  return found;
}

/** `true` só quando a assinatura confere com a chave e com o corpo cru recebido. */
export async function signatureMatches(
  rawBody: string,
  signature: string | null | undefined,
  publicKey: string,
): Promise<boolean> {
  const bytes = signature?.trim() ? base64ToBytes(signature.trim()) : null;
  if (!bytes || bytes.length === 0) return false;
  const key = await importPublicKey(publicKey);
  if (!key) return false;
  try {
    return await crypto.subtle.verify(RSA, key, bytes, new TextEncoder().encode(rawBody));
  } catch {
    return false;
  }
}

// ------------------------------------------------------------------------------------------------
// Lista de chaves públicas (rotação)
// ------------------------------------------------------------------------------------------------

/** Validade da lista em memória (o `max-age` da resposta). */
export const PUBLIC_KEYS_TTL_MS = 60 * 60_000;
/** Depois de uma busca que falhou, espera isto: webhooks forjados em série não viram chamadas. */
export const PUBLIC_KEYS_RETRY_MS = 60_000;
const PUBLIC_KEYS_TIMEOUT_MS = 3_000;
const PUBLIC_KEYS_MAX_BYTES = 64 * 1024;
const PUBLIC_KEYS_MAX = 10;

interface CachedKeys {
  readonly baseUrl: string;
  /** Vazia depois de uma busca que falhou. */
  readonly keys: readonly string[];
  readonly nextFetchAt: number;
}

// Memória do isolate. Guarda só o resultado pronto, nunca a busca em andamento: nos Workers, a
// promessa aberta por um pedido não pode ser esperada por outro.
let cached: CachedKeys | null = null;

/** Só para testes: a memória do módulo atravessa os testes do mesmo arquivo. */
export function forgetWooviPublicKeys(): void {
  cached = null;
}

/** Lê `{ public_keys: [{ key }] }`. Só entram chaves que a Web Crypto consegue importar. */
export function readPublicKeys(body: unknown): string[] {
  const list = asRecord(body)?.public_keys;
  if (!Array.isArray(list)) return [];
  const keys: string[] = [];
  for (const item of list) {
    const key = asText(asRecord(item)?.key);
    if (key && publicKeyDer(key) && !keys.includes(key)) keys.push(key);
    if (keys.length >= PUBLIC_KEYS_MAX) break;
  }
  return keys;
}

async function fetchPublicKeys(baseUrl: string, fetcher: typeof fetch): Promise<string[]> {
  const response = await fetcher(`${baseUrl}/api/v1/webhook/public-keys`, {
    method: 'GET',
    headers: { accept: 'application/json' },
    // A lista decide quem assina: não segue redirecionamento (3xx cai no `!ok` abaixo).
    redirect: 'manual',
    signal: AbortSignal.timeout(PUBLIC_KEYS_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const raw = await response.text();
  if (raw.length > PUBLIC_KEYS_MAX_BYTES) throw new Error('resposta grande demais');
  const keys = readPublicKeys(JSON.parse(raw));
  if (keys.length === 0) throw new Error('lista sem chave utilizável');
  return keys;
}

/** As chaves da lista, da memória ou buscadas agora. Nunca lança: sem lista, `[]`. */
export async function wooviPublicKeys(
  baseUrl: string,
  fetcher: typeof fetch,
  now: number,
): Promise<readonly string[]> {
  if (cached && cached.baseUrl === baseUrl && now < cached.nextFetchAt) return cached.keys;
  try {
    const keys = await fetchPublicKeys(baseUrl, fetcher);
    cached = { baseUrl, keys, nextFetchAt: now + PUBLIC_KEYS_TTL_MS };
    return keys;
  } catch {
    // Vale só a chave do ambiente; a lista anterior não é reaproveitada (mais restrito que a
    // sugestão da Woovi). A Woovi reenvia o webhook recusado.
    cached = { baseUrl, keys: [], nextFetchAt: now + PUBLIC_KEYS_RETRY_MS };
    return [];
  }
}

export interface WooviVerifyOptions {
  /** `WOOVI_WEBHOOK_PUBLIC_KEY`. Sem ela: `not_configured`. */
  readonly publicKey: string | undefined;
  /** Consulta a lista de chaves da Woovi quando a do ambiente não valida. */
  readonly keyList?: { readonly baseUrl: string; readonly fetch: typeof fetch } | undefined;
  readonly now?: number;
}

export async function verifyWooviWebhook(
  request: WebhookRequest,
  options: WooviVerifyOptions,
): Promise<WebhookVerification> {
  const publicKey = options.publicKey?.trim();
  if (!publicKey) return 'not_configured';
  const signature = request.headers.get(WOOVI_SIGNATURE_HEADER);
  if (await signatureMatches(request.rawBody, signature, publicKey)) return 'authentic';
  if (!options.keyList) return 'invalid';
  // Só assinatura com cara de RSA (128 a 1024 bytes) faz o Zapet chamar a Woovi.
  const bytes = signature?.trim() ? base64ToBytes(signature.trim()) : null;
  if (!bytes || bytes.length < 128 || bytes.length > 1024) return 'invalid';
  const keys = await wooviPublicKeys(
    options.keyList.baseUrl,
    options.keyList.fetch,
    options.now ?? Date.now(),
  );
  for (const key of keys) {
    if (key !== publicKey && (await signatureMatches(request.rawBody, signature, key))) {
      return 'authentic';
    }
  }
  return 'invalid';
}

// ------------------------------------------------------------------------------------------------
// Assinar como a Woovi (fake, simulador e suíte de contrato; nunca para responder webhook real)
// ------------------------------------------------------------------------------------------------

export interface WebhookKeyPair {
  /** PEM da chave pública (o que iria em `WOOVI_WEBHOOK_PUBLIC_KEY`). */
  readonly publicKeyPem: string;
  readonly privateKey: CryptoKey;
}

/** Par RSA de 2048 bits gerado na hora, só em memória. */
export async function generateWebhookKeyPair(): Promise<WebhookKeyPair> {
  const pair = (await crypto.subtle.generateKey(
    { ...RSA, modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]) },
    true,
    ['sign', 'verify'],
  )) as { readonly publicKey: CryptoKey; readonly privateKey: CryptoKey };
  const spki = new Uint8Array(
    (await crypto.subtle.exportKey('spki', pair.publicKey)) as ArrayBuffer,
  );
  const body = bytesToBase64(spki).replace(/(.{64})/g, '$1\n');
  return {
    publicKeyPem: `-----BEGIN PUBLIC KEY-----\n${body}\n-----END PUBLIC KEY-----`,
    privateKey: pair.privateKey,
  };
}

/** Entrega no formato da Woovi, assinada com a chave privada dada. */
export async function signWooviWebhook(
  body: Record<string, unknown>,
  privateKey: CryptoKey,
): Promise<WebhookRequest> {
  const rawBody = JSON.stringify(body);
  const signature = new Uint8Array(
    await crypto.subtle.sign(RSA, privateKey, new TextEncoder().encode(rawBody)),
  );
  const headers = new Headers({
    'content-type': 'application/json',
    [WOOVI_SIGNATURE_HEADER]: bytesToBase64(signature),
  });
  return { rawBody, headers, url: new URL('https://zapet.invalid/webhooks/woovi') };
}

/** Corpo simulado de `OPENPIX:CHARGE_*` (só o que o Zapet lê). */
export function simulatedChargeBody(
  type: string,
  charge: { readonly correlationId: string; readonly globalId?: string; readonly value?: number },
): Record<string, unknown> {
  return {
    event: type,
    charge: {
      correlationID: charge.correlationId,
      globalID: charge.globalId ?? `Q2hhcmdl_${charge.correlationId}`,
      ...(charge.value !== undefined ? { value: charge.value } : {}),
      status: type === 'OPENPIX:CHARGE_COMPLETED' ? 'COMPLETED' : 'EXPIRED',
    },
  };
}

/** Corpo simulado de `PIX_AUTOMATIC_APPROVED` e `_REJECTED` (o corpo é o mandato). */
export function simulatedMandateBody(
  type: string,
  mandate: { readonly globalId: string; readonly correlationId: string | null },
): Record<string, unknown> {
  return {
    event: type,
    globalID: mandate.globalId,
    ...(mandate.correlationId ? { correlationID: mandate.correlationId } : {}),
    pixRecurring: { status: type === 'PIX_AUTOMATIC_APPROVED' ? 'APPROVED' : 'REJECTED' },
  };
}

/** Corpo simulado de `PIX_AUTOMATIC_COBR_*` (o corpo é a parcela). */
export function simulatedInstallmentBody(
  type: string,
  installment: {
    readonly globalId: string;
    readonly mandateId: string;
    readonly correlationId: string | null;
    readonly value: number;
  },
): Record<string, unknown> {
  return {
    event: type,
    globalID: installment.globalId,
    paymentSubscriptionGlobalID: installment.mandateId,
    ...(installment.correlationId ? { correlationID: installment.correlationId } : {}),
    value: installment.value,
    status: type === 'PIX_AUTOMATIC_COBR_COMPLETED' ? 'COMPLETED' : 'ACTIVE',
  };
}

// ------------------------------------------------------------------------------------------------
// Eventos
// ------------------------------------------------------------------------------------------------

export const WOOVI_EVENTS = {
  mandateApproved: 'PIX_AUTOMATIC_APPROVED',
  mandateRejected: 'PIX_AUTOMATIC_REJECTED',
  installmentPaid: 'PIX_AUTOMATIC_COBR_COMPLETED',
  installmentRejected: 'PIX_AUTOMATIC_COBR_REJECTED',
  chargePaid: 'OPENPIX:CHARGE_COMPLETED',
  chargeExpired: 'OPENPIX:CHARGE_EXPIRED',
  refundSent: 'PIX_TRANSACTION_REFUND_SENT_CONFIRMED',
  refundSentLegacy: 'OPENPIX:TRANSACTION_REFUND_RECEIVED',
  refundRejected: 'PIX_TRANSACTION_REFUND_SENT_REJECTED',
  disputeCreated: 'OPENPIX:DISPUTE_CREATED',
  disputeAccepted: 'OPENPIX:DISPUTE_ACCEPTED',
  disputeRejected: 'OPENPIX:DISPUTE_REJECTED',
  disputeCanceled: 'OPENPIX:DISPUTE_CANCELED',
} as const;

const DISPUTES: ReadonlySet<string> = new Set([
  WOOVI_EVENTS.disputeCreated,
  WOOVI_EVENTS.disputeAccepted,
  WOOVI_EVENTS.disputeRejected,
  WOOVI_EVENTS.disputeCanceled,
]);

/**
 * Teste de cadastro do endereço no painel da Woovi (sem assinatura válida): corpo vazio ou
 * `{ evento: 'teste_webhook' }`. Responde-se 200 sem processar nada.
 */
export function isWooviPing(rawBody: string): boolean {
  if (!rawBody.trim()) return true;
  try {
    const body = asRecord(JSON.parse(rawBody));
    return body?.evento === 'teste_webhook' && asText(body.event) === null;
  } catch {
    return false;
  }
}

/** Nome do evento numa linha e curto (vem do corpo e pode ir para o log). */
function eventName(value: unknown): string | null {
  const name = asText(value)
    ?.replace(/[^\w:.-]+/g, ' ')
    .trim()
    .slice(0, 80);
  return name || null;
}

function cut(value: string): string {
  return value.slice(0, 200);
}

interface Parts {
  readonly kind: WebhookEventKind;
  readonly fact: string;
  readonly chargeId?: string | null;
  readonly mandateId?: string | null;
  readonly reference?: string | null;
  readonly mark: WebhookMark;
}

function event(type: string, live: boolean, parts: Parts): WebhookEvent {
  return {
    id: cut(`${type}:${parts.fact}`),
    type,
    kind: parts.kind,
    chargeId: parts.chargeId ? cut(parts.chargeId) : null,
    mandateId: parts.mandateId ? cut(parts.mandateId) : null,
    reference: parts.reference ? cut(parts.reference) : null,
    live,
    mark: parts.mark,
  };
}

/** Lê o mínimo do corpo já verificado. `null` se faltar o que o evento exige. */
export function parseWooviWebhook(rawBody: string, live: boolean): WebhookEvent | null {
  let json: unknown;
  try {
    json = JSON.parse(rawBody);
  } catch {
    return null;
  }
  const body = asRecord(json);
  const type = eventName(body?.event);
  if (!body || !type) return null;

  switch (type) {
    case WOOVI_EVENTS.mandateApproved:
    case WOOVI_EVENTS.mandateRejected: {
      // O corpo é o mandato (às vezes dentro de `subscription`).
      const mandate = asRecord(body.subscription) ?? body;
      const id = asText(mandate.globalID);
      if (!id) return null;
      return event(type, live, {
        kind: type === WOOVI_EVENTS.mandateApproved ? 'mandate.approved' : 'mandate.rejected',
        fact: id,
        mandateId: id,
        mark: markOfCorrelationId(mandate.correlationID),
      });
    }
    case WOOVI_EVENTS.installmentPaid:
    case WOOVI_EVENTS.installmentRejected: {
      // O corpo é a parcela; `correlationID` é o do mandato.
      const installment = asRecord(body.installment) ?? body;
      const id = asText(installment.globalID);
      const mandateId = asText(installment.paymentSubscriptionGlobalID);
      if (!id || !mandateId) return null;
      return event(type, live, {
        kind: type === WOOVI_EVENTS.installmentPaid ? 'charge.paid' : 'charge.failed',
        fact: id,
        chargeId: installmentRef(id),
        mandateId,
        mark: markOfCorrelationId(installment.correlationID),
      });
    }
    case WOOVI_EVENTS.chargePaid:
    case WOOVI_EVENTS.chargeExpired: {
      const charge = asRecord(body.charge);
      const correlationId = asText(charge?.correlationID);
      if (!charge || !correlationId) return null;
      return event(type, live, {
        kind: type === WOOVI_EVENTS.chargePaid ? 'charge.paid' : 'charge.failed',
        fact: asText(charge.globalID) ?? correlationId,
        chargeId: pixChargeRef(correlationId),
        mark: markOfCorrelationId(correlationId),
      });
    }
    case WOOVI_EVENTS.refundSent:
    case WOOVI_EVENTS.refundSentLegacy:
    case WOOVI_EVENTS.refundRejected: {
      // Formato atual: `refundTransaction` (a devolução) e `originalTransaction` (o Pix devolvido).
      // Formato antigo: `pix`/`refund` e `charge`.
      const refund =
        asRecord(body.refundTransaction) ?? asRecord(body.refund) ?? asRecord(body.pix);
      const original = asRecord(body.originalTransaction) ?? asRecord(body.charge);
      const fact =
        asText(refund?.endToEndId) ??
        asText(refund?.returnIdentification) ??
        asText(refund?.correlationID);
      if (!fact) return null;
      return event(type, live, {
        kind: type === WOOVI_EVENTS.refundRejected ? 'refund.rejected' : 'refund.confirmed',
        fact,
        reference: asText(original?.endToEndId) ?? asText(original?.globalID),
        mark: markOfCorrelationId(refund?.correlationID),
      });
    }
    default: {
      if (DISPUTES.has(type)) {
        const dispute = asRecord(body.dispute);
        // Contestação que a conta abriu contra um Pix que ela enviou: não é de cobrança.
        const direction = asText(dispute?.sentOrReceived) ?? asText(body.sentOrReceived);
        const contested = asText(dispute?.endToEndId);
        if (direction !== 'SENT' && contested) {
          return event(type, live, {
            kind: 'charge.disputed',
            fact: contested,
            reference: contested,
            mark: 'absent',
          });
        }
      }
      const fact =
        asText(body.globalID) ??
        asText(asRecord(body.charge)?.globalID) ??
        asText(asRecord(body.pix)?.endToEndId) ??
        'sem-id';
      return event(type, live, { kind: 'other', fact, mark: 'absent' });
    }
  }
}
