// Triagem dos webhooks do Pix (Woovi): verificação, descarte do que não é do Zapet (D-126) e
// conferência na API antes de aplicar (D-127). O corpo do webhook nunca é a fonte da verdade.
import type { Mandate, PixGateway } from './pix.js';
import type { WebhookEvent, WebhookRequest } from './types.js';
import { type DiscardReason, screenChargeEvent, type WebhookDecision } from './webhook.js';
import { isWooviPing } from './woovi/webhook.js';

/**
 * O que fazer com uma entrega da Woovi. Além do que a `screenWebhook` decide para cobranças:
 * - `apply_mandate`: mandato do Zapet aprovado ou recusado, lido da API. Quem chama aplica de forma
 *   idempotente pelo `event.id` (índice único `(gateway, id)`) e responde 200.
 * - `notify`: devolução ou contestação de Pix. Não há API que confirme: vira aviso ao fundador
 *   (como no Garimpo), sem mudar a assinatura sozinho.
 *
 * A Woovi repete toda resposta acima de 400 (até 8 vezes, ~42 min): o 503 de uma consulta que
 * falhou (parcela que ainda não aparece na API) volta a ser triado depois.
 */
export type PixWebhookDecision =
  | WebhookDecision
  | {
      readonly action: 'apply_mandate';
      readonly status: 200;
      readonly event: WebhookEvent;
      readonly mandate: Mandate;
    }
  | { readonly action: 'notify'; readonly status: 200; readonly event: WebhookEvent };

function discard(reason: DiscardReason): PixWebhookDecision {
  return { action: 'discard', status: 200, reason };
}

export async function screenPixWebhook(
  gateway: Pick<PixGateway, 'verifyWebhook' | 'parseWebhook' | 'getCharge' | 'getMandate'>,
  request: WebhookRequest,
): Promise<PixWebhookDecision> {
  // O teste de cadastro do painel vem sem assinatura: 200 sem processar nada.
  if (isWooviPing(request.rawBody)) return discard('ping');
  const verification = await gateway.verifyWebhook(request);
  if (verification === 'not_configured') return { action: 'unavailable', status: 503 };
  if (verification === 'invalid') return { action: 'reject', status: 401 };

  const event = gateway.parseWebhook(request.rawBody);
  if (!event) return discard('malformed');
  if (event.mark === 'foreign') return discard('foreign');

  switch (event.kind) {
    case 'mandate.approved':
    case 'mandate.rejected': {
      if (!event.mandateId) return discard('malformed');
      let mandate: Mandate;
      try {
        mandate = await gateway.getMandate(event.mandateId);
      } catch {
        return { action: 'unavailable', status: 503 };
      }
      if (!mandate.key) return discard('unmarked');
      return { action: 'apply_mandate', status: 200, event, mandate };
    }
    case 'refund.confirmed':
    case 'refund.rejected':
      return { action: 'notify', status: 200, event };
    case 'charge.disputed':
      return event.chargeId
        ? screenChargeEvent(gateway, event)
        : { action: 'notify', status: 200, event };
    default:
      return screenChargeEvent(gateway, event);
  }
}
