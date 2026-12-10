// Rotinas do Pix Automático por cima do `PixGateway`: conferência das parcelas (a cada 5 min,
// D-127) e troca de mandato no upgrade e no extra (D-124). Portado de
// `garimpo/shared/pagamento/woovi/conferencia.ts` e `encerrar.ts`.
import type { Mandate, MandateRequest, PixCharge, PixGateway } from './pix.js';
import { pixPaid } from './pix.js';

export interface InstallmentCheck {
  /** Parcelas pagas que o Zapet ainda não registrou, da mais antiga para a mais nova. */
  readonly paid: readonly PixCharge[];
  /** Mandatos que a Woovi não respondeu (ficam para a próxima rodada). */
  readonly failed: readonly string[];
}

/**
 * A Woovi desiste do webhook depois de ~42 min e não reenvia sozinha. A rotina de 5 min
 * (`PIX_RECONCILE_INTERVAL_MS`) passa pelos mandatos vivos e aplica, pelo mesmo caminho do
 * webhook, as parcelas pagas que não estão registradas. Idempotente pela parcela: conferir duas
 * vezes, ou conferir e depois receber o webhook atrasado, nunca aplica duas vezes.
 */
export async function findUnrecordedPaidInstallments(
  gateway: Pick<PixGateway, 'listInstallments'>,
  mandateIds: readonly string[],
  isRecorded: (installmentId: string) => boolean | Promise<boolean>,
): Promise<InstallmentCheck> {
  const paid: PixCharge[] = [];
  const failed: string[] = [];
  for (const mandateId of mandateIds) {
    let installments: PixCharge[];
    try {
      installments = await gateway.listInstallments(mandateId);
    } catch {
      failed.push(mandateId);
      continue;
    }
    for (const installment of installments) {
      if (!pixPaid(installment) && installment.status !== 'refunded') continue;
      if (installment.mandateId !== null && installment.mandateId !== mandateId) continue;
      if (await isRecorded(installment.id)) continue;
      paid.push(installment);
    }
  }
  paid.sort((a, b) => (a.createdAt ?? Infinity) - (b.createdAt ?? Infinity));
  return { paid, failed };
}

/**
 * Upgrade e extra no Pix (D-124): a autorização antiga é encerrada ANTES, e só então nasce a nova
 * na jornada `PAYMENT_ON_APPROVAL` (o QR autoriza o valor novo e paga o 1º mês dele). Nunca ficam
 * duas autorizações vivas. O crédito dos dias não usados volta por `refundPix` (quem chama calcula
 * o valor, F4-05).
 */
export async function replaceMandate(
  gateway: Pick<PixGateway, 'cancelMandate' | 'createMandate'>,
  oldMandateId: string | null,
  request: Omit<MandateRequest, 'journey' | 'firstChargeAt'>,
): Promise<Mandate> {
  if (oldMandateId) await gateway.cancelMandate(oldMandateId);
  return gateway.createMandate({ ...request, journey: 'PAYMENT_ON_APPROVAL' });
}
