// Reembolso pela API (D-114, D-115). Sempre o valor total; a taxa não volta.
import { isAlreadyRefunded, isGatewayError, isSettled } from './errors.js';
import type { BillingGateway } from './types.js';

/**
 * - `refunded`: devolvido agora.
 * - `already_refunded`: já tinha sido devolvido (repetir é seguro).
 * - `settled`: venda já liquidada (D+1). Só volta por Pix do saldo, feito pelo fundador no
 *   painel do AbacatePay (D-115): o suporte pede a chave Pix e abre a tarefa no admin.
 * - `refused`: outra regra do gateway (prazo, saldo, disputa). Também vira tarefa manual.
 * - `unknown`: sem resposta. Tentar de novo depois (o gateway responde `already_refunded` se a
 *   primeira tiver saído).
 */
export type RefundOutcome = 'refunded' | 'already_refunded' | 'settled' | 'refused' | 'unknown';

export async function refundCharge(
  gateway: Pick<BillingGateway, 'refundCharge'>,
  chargeId: string,
  reason?: string,
): Promise<RefundOutcome> {
  try {
    await gateway.refundCharge(chargeId, reason);
    return 'refunded';
  } catch (error) {
    if (isAlreadyRefunded(error)) return 'already_refunded';
    if (isSettled(error)) return 'settled';
    if (isGatewayError(error) && error.kind === 'rejected') return 'refused';
    return 'unknown';
  }
}
