// Validação do cartão no início do trial: R$ 1,00 estornado na hora (D-114).
//
// O AbacatePay não guarda cartão sem cobrar e não tem pré-autorização: o `cardToken` só vem na
// resposta de uma cobrança, e o mínimo é R$ 1,00. Então o trial cobra R$ 1,00 com o `ctok_` do
// `abacatepay.js` (cliente presente, com 3DS), guarda o `cardToken` e pede o reembolso na hora.
// A taxa não volta. Se o reembolso falhar, o cartão vale mesmo assim; quem chama registra a
// pendência e tenta de novo (`refundCharge` é seguro de repetir).
import { type ChargeDeps, chargeOnce } from './charge.js';
import { GatewayError } from './errors.js';
import { parseChargeKey } from './key.js';
import { type RefundOutcome, refundCharge } from './refund.js';
import type { CardSource, Payer } from './types.js';

/** O valor da validação: o mínimo do AbacatePay no cartão. */
export const VALIDATION_AMOUNT_CENTS = 100;

const REFUND_REASON = 'Validacao do cartao: estorno automatico';

export type ValidationOutcome =
  | {
      readonly outcome: 'valid';
      readonly cardToken: string;
      readonly chargeId: string;
      readonly brand: string | null;
      readonly lastFour: string | null;
      readonly refund: RefundOutcome;
    }
  | { readonly outcome: 'rejected'; readonly reason: string }
  | { readonly outcome: 'processing' }
  | { readonly outcome: 'not_sent' };

export interface ValidationRequest {
  /** Chave com finalidade `validation`. */
  readonly key: string;
  /** Normalmente o `token` (`ctok_`) da tokenização. */
  readonly source: CardSource;
  readonly payer: Payer;
}

/**
 * Cobra R$ 1,00, guarda o cartão e estorna. Repetir com a mesma chave não cobra de novo: conclui
 * a tentativa (inclusive o estorno que tiver ficado para trás).
 */
export async function validateCard(
  deps: ChargeDeps,
  request: ValidationRequest,
): Promise<ValidationOutcome> {
  if (parseChargeKey(request.key)?.purpose !== 'validation') {
    throw new GatewayError(
      'invalid_input',
      'A validação precisa de chave com finalidade validation.',
    );
  }
  const result = await chargeOnce(deps, {
    key: request.key,
    amountCents: VALIDATION_AMOUNT_CENTS,
    source: request.source,
    payer: request.payer,
  });
  if (result.outcome !== 'charged') return result;

  let charge = result.charge;
  // Só aprovada (ou já liquidada ou devolvida, o que só acontece depois de aprovada) valida o
  // cartão, como na troca de cartão do Garimpo. Pendente espera; em disputa não vale.
  if (charge.status === 'pending') return { outcome: 'processing' };
  if (charge.status === 'disputed') {
    return { outcome: 'rejected', reason: 'Contestação aberta na validação do cartão.' };
  }
  if (!charge.cardToken) {
    try {
      charge = await deps.gateway.getCharge(charge.id);
    } catch {
      return { outcome: 'processing' };
    }
    if (!charge.cardToken) return { outcome: 'processing' };
  }
  const refund =
    charge.status === 'refunded'
      ? 'already_refunded'
      : await refundCharge(deps.gateway, charge.id, REFUND_REASON);
  return {
    outcome: 'valid',
    cardToken: charge.cardToken as string,
    chargeId: charge.id,
    brand: charge.brand,
    lastFour: charge.lastFour,
    refund,
  };
}
