// Envelope de evento de webhook (D-24, D-93.6). O schema vive na OpenAPI
// (`WebhookEvent`); aqui ficam os nomes que o servidor e o SDK compartilham.

/** Header da assinatura HMAC-SHA256: `t=<unix>,v1=<hex>` (D-24). */
export const WEBHOOK_SIGNATURE_HEADER = 'Zapet-Signature';

/** O cliente tem 8 s para responder 2xx antes de a entrega contar como falha (D-93.17). */
export const WEBHOOK_TIMEOUT_MS = 8_000;
