// Webhooks do AbacatePay (https://docs.abacatepay.com/pages/notificacoes/seguranca).
// Portado de `garimpo/shared/pagamento/abacatepay/aviso.ts` (D-127).
//
// As duas provas são exigidas, em tempo constante, e avaliadas juntas para o tempo não revelar
// qual falhou:
// 1. o segredo do webhook (`ABACATEPAY_WEBHOOK_SECRET`, definido ao criar o webhook no painel),
//    no header `X-Webhook-Secret` ou em `?webhookSecret=`: prova a origem;
// 2. `X-Webhook-Signature` = HMAC-SHA256 do corpo CRU, em base64, com a chave pública de
//    assinatura do AbacatePay: prova a integridade.
// Sem o segredo configurado, nenhum webhook é aceito (falha fechada).
import { markOf } from '../key.js';
import type {
  WebhookEvent,
  WebhookEventKind,
  WebhookRequest,
  WebhookVerification,
} from '../types.js';
import { constantTimeEqual, hmacSha256Base64 } from '../webhook.js';

/**
 * Chave de assinatura dos webhooks. NÃO é segredo: é publicada na documentação do AbacatePay
 * (página de segurança dos webhooks), igual para todas as contas, e não tem relação com a chave
 * de API nem com o `pk_` do `abacatepay.js`. A origem quem prova é o segredo do webhook.
 */
export const ABACATEPAY_SIGNING_KEY =
  't9dXRhHHo3yDEj5pVDYz0frf7q6bMKyMRmxxCPIPp3RCplBfXRxqlC6ZpiWmOqj4L63qEaeUOtrCI8P0VMUgo6iIga2ri9ogaHFs0WIIywSMg0q7RmBfybe1E5XJcfC4IW3alNqym0tXoAKkzvfEjZxV6bE0oG2zJrNNYmUCKZyV0KZ3JS8Votf9EAWWYdiDkMkpbMdPggfh1EqHlVkMiTady6jOR3hyzGEHrIz2Ret0xHKMbiqkr9HS1JhNHDX9';

export const SECRET_HEADER = 'x-webhook-secret';
export const SIGNATURE_HEADER = 'x-webhook-signature';
export const SECRET_QUERY = 'webhookSecret';

export async function verifyAbacatePayWebhook(
  request: WebhookRequest,
  configuredSecret: string | undefined,
  signingKey: string = ABACATEPAY_SIGNING_KEY,
): Promise<WebhookVerification> {
  const secret = configuredSecret?.trim();
  if (!secret) return 'not_configured';
  const received =
    request.headers.get(SECRET_HEADER) ?? request.url.searchParams.get(SECRET_QUERY) ?? null;
  const signature = request.headers.get(SIGNATURE_HEADER);
  if (!received || !signature) return 'invalid';
  const expected = await hmacSha256Base64(signingKey, request.rawBody);
  const [secretOk, signatureOk] = await Promise.all([
    constantTimeEqual(received, secret),
    constantTimeEqual(signature.trim(), expected),
  ]);
  return secretOk && signatureOk ? 'authentic' : 'invalid';
}

export interface SimulatedDelivery {
  readonly id: string;
  /** Evento do AbacatePay (`transparent.completed`, ...). */
  readonly event: string;
  readonly chargeId: string;
  readonly metadata?: Record<string, string> | null;
  readonly devMode?: boolean;
}

/**
 * Monta uma entrega no formato do AbacatePay, assinada como ele assina. Para o simulador local, o
 * `FakeGateway` e a suíte de contrato; nunca para responder a um webhook de verdade.
 */
export async function signAbacatePayWebhook(
  delivery: SimulatedDelivery,
  secret: string,
  signingKey: string = ABACATEPAY_SIGNING_KEY,
): Promise<WebhookRequest> {
  const rawBody = JSON.stringify({
    id: delivery.id,
    event: delivery.event,
    apiVersion: 2,
    devMode: delivery.devMode ?? true,
    data: {
      transparent: {
        id: delivery.chargeId,
        ...(delivery.metadata ? { metadata: delivery.metadata } : {}),
      },
    },
  });
  const headers = new Headers({
    'content-type': 'application/json',
    'user-agent': 'AbacatePay/simulado',
    [SECRET_HEADER]: secret,
    [SIGNATURE_HEADER]: await hmacSha256Base64(signingKey, rawBody),
  });
  return { rawBody, headers, url: new URL('https://zapet.invalid/webhooks/abacatepay') };
}

const KINDS: Record<string, WebhookEventKind> = {
  'transparent.completed': 'charge.paid',
  'transparent.refunded': 'charge.refunded',
  'transparent.disputed': 'charge.disputed',
  'transparent.lost': 'charge.lost',
};

/** Lê o mínimo do corpo já verificado. `null` se o formato não for o esperado. */
export function parseAbacatePayWebhook(rawBody: string): WebhookEvent | null {
  let json: unknown;
  try {
    json = JSON.parse(rawBody);
  } catch {
    return null;
  }
  if (!json || typeof json !== 'object') return null;
  const envelope = json as { id?: unknown; event?: unknown; devMode?: unknown; data?: unknown };
  if (typeof envelope.id !== 'string' || !envelope.id) return null;
  if (typeof envelope.event !== 'string' || !envelope.event) return null;
  const data = envelope.data as { transparent?: { id?: unknown; metadata?: unknown } } | undefined;
  const chargeId = data?.transparent?.id;
  const isCard = typeof chargeId === 'string' && chargeId.startsWith('card_');
  return {
    id: envelope.id.slice(0, 200),
    type: envelope.event.slice(0, 100),
    kind: isCard ? (KINDS[envelope.event] ?? 'other') : 'other',
    chargeId: isCard ? chargeId.slice(0, 200) : null,
    mandateId: null,
    reference: null,
    live: envelope.devMode !== true,
    mark: markOf(data?.transparent?.metadata),
  };
}
