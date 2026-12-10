// Webhooks de cobrança: verificação, descarte do que não é do Zapet (D-126) e conferência na API
// antes de aplicar qualquer coisa (D-127). O corpo do webhook nunca é a fonte da verdade.
import type { Charge, GatewayCore, WebhookEvent, WebhookRequest } from './types.js';

const encoder = new TextEncoder();

async function digest(text: string): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(text)));
}

/** Compara sem vazar tamanho nem posição da diferença (resume antes de comparar). */
export async function constantTimeEqual(a: string, b: string): Promise<boolean> {
  const [da, db] = await Promise.all([digest(a), digest(b)]);
  let diff = 0;
  for (let i = 0; i < da.length; i++) diff |= (da[i] ?? 0) ^ (db[i] ?? 0);
  return diff === 0;
}

/** HMAC-SHA256 em base64. */
export async function hmacSha256Base64(key: string, body: string): Promise<string> {
  const cryptoKey = await crypto.subtle.importKey(
    'raw',
    encoder.encode(key),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const signature = new Uint8Array(
    await crypto.subtle.sign('HMAC', cryptoKey, encoder.encode(body)),
  );
  let binary = '';
  for (const byte of signature) binary += String.fromCharCode(byte);
  return btoa(binary);
}

/** `ping`: o teste de cadastro do endereço no painel da Woovi (sem assinatura, sem evento). */
export type DiscardReason = 'malformed' | 'unsupported' | 'foreign' | 'unmarked' | 'ping';

/**
 * O que fazer com uma entrega. `status` é a resposta HTTP sugerida.
 * - `reject` (401): prova inválida. O AbacatePay não repete 401 (a Woovi repete: ela tenta de novo
 *   em toda resposta acima de 400, até 8 vezes).
 * - `unavailable` (503): segredo não configurado (falha fechada) ou a API não respondeu na
 *   conferência. O gateway repete depois.
 * - `discard` (200): não é do Zapet ou não interessa (D-126).
 * - `apply`: evento do Zapet, com a cobrança lida da API. Quem chama aplica de forma idempotente
 *   pelo `event.id` (índice único `(gateway, id)`) e responde 200.
 */
export type WebhookDecision =
  | { readonly action: 'reject'; readonly status: 401 }
  | { readonly action: 'unavailable'; readonly status: 503 }
  | { readonly action: 'discard'; readonly status: 200; readonly reason: DiscardReason }
  | {
      readonly action: 'apply';
      readonly status: 200;
      readonly event: WebhookEvent;
      readonly charge: Charge;
    };

function discard(reason: DiscardReason): WebhookDecision {
  return { action: 'discard', status: 200, reason };
}

/**
 * Triagem de webhook de cobrança, para os dois gateways. Eventos de mandato e de devolução do Pix
 * passam pela `screenPixWebhook` (`pix-webhook.ts`), que usa esta para as cobranças.
 */
export async function screenWebhook(
  gateway: Pick<GatewayCore, 'verifyWebhook' | 'parseWebhook' | 'getCharge'>,
  request: WebhookRequest,
): Promise<WebhookDecision> {
  const verification = await gateway.verifyWebhook(request);
  if (verification === 'not_configured') return { action: 'unavailable', status: 503 };
  if (verification === 'invalid') return { action: 'reject', status: 401 };

  const event = gateway.parseWebhook(request.rawBody);
  if (!event) return discard('malformed');
  return screenChargeEvent(gateway, event);
}

/** A parte da triagem depois da verificação: descarte pela marca e conferência na API. */
export async function screenChargeEvent(
  gateway: Pick<GatewayCore, 'getCharge'>,
  event: WebhookEvent,
): Promise<WebhookDecision> {
  if (!event.kind.startsWith('charge.') || !event.chargeId) return discard('unsupported');
  // Outro sistema da mesma conta: descarta sem nem consultar a API.
  if (event.mark === 'foreign') return discard('foreign');

  let charge: Charge;
  try {
    charge = await gateway.getCharge(event.chargeId);
  } catch {
    return { action: 'unavailable', status: 503 };
  }
  // Sem a marca na cobrança da API: não é do Zapet (D-126).
  if (!charge.key) return discard('unmarked');
  return { action: 'apply', status: 200, event, charge };
}
