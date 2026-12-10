// Gateway Pix em memória para testes e para o CI (D-109: o CI roda tudo com fakes). Portado da
// `woovi-simulada` do Garimpo (D-127). Nunca chama a Woovi.
//
// Responde como a Woovi documentada: idempotência pelo `correlationID`, QR com validade mínima de
// 5 min, mandato na jornada 2 com 1ª cobrança a pelo menos 3 dias e na jornada 3 cobrando hoje,
// parcelas com `endToEndId`, reembolso parcial pelo `endToEndId`, webhooks no formato da Woovi
// assinados com RSA-SHA256 (par de chaves próprio do fake, gerado em memória).
import { GatewayError } from './errors.js';
import { correlationIdFor, keyFromCorrelationId, parseChargeKey } from './key.js';
import {
  ALREADY_REFUNDED_MESSAGE,
  checkMandateRequest,
  checkPixChargeRequest,
  checkRefundAmount,
  installmentRef,
  type Mandate,
  type MandateJourney,
  type MandateRequest,
  type MandateStatus,
  NOT_PAID_MESSAGE,
  type PixCharge,
  type PixChargeRequest,
  type PixGateway,
  type PixRefundRequest,
  parsePixRef,
  pixChargeRef,
  pixPaid,
} from './pix.js';
import type {
  ChargeListOptions,
  ChargePage,
  RefundReceipt,
  WebhookEvent,
  WebhookRequest,
  WebhookVerification,
} from './types.js';
import {
  generateWebhookKeyPair,
  parseWooviWebhook,
  signWooviWebhook,
  simulatedChargeBody,
  simulatedInstallmentBody,
  simulatedMandateBody,
  verifyWooviWebhook,
  type WebhookKeyPair,
} from './woovi/webhook.js';

let fakeKeys: Promise<WebhookKeyPair> | undefined;

/** Par RSA do fake, gerado uma vez por processo. */
export function fakeWebhookKeys(): Promise<WebhookKeyPair> {
  fakeKeys ??= generateWebhookKeyPair();
  return fakeKeys;
}

interface StoredMandate {
  readonly id: string;
  readonly correlationId: string;
  readonly amountCents: number;
  readonly journey: MandateJourney;
  status: MandateStatus;
  readonly createdAt: number;
}

interface StoredRefund {
  readonly correlationId: string;
  readonly amountCents: number;
  readonly ref: string;
}

export interface FakePixGatewayOptions {
  /** Sem a chave pública configurada, todo webhook é `not_configured`, como no adapter real. */
  readonly webhookConfigured?: boolean;
  readonly now?: () => number;
}

export class FakePixGateway implements PixGateway {
  readonly id = 'fake' as const;
  /** QR avulsos por `correlationID`. */
  readonly charges = new Map<string, PixCharge>();
  readonly mandates = new Map<string, StoredMandate>();
  readonly installments = new Map<string, PixCharge>();
  /** Reembolsos por referência da cobrança. */
  readonly refunds = new Map<string, StoredRefund[]>();
  /** Corpos de mandato enviados, em ordem (para conferir o que o Zapet pediu). */
  readonly mandateRequests: MandateRequest[] = [];
  /** Itens por página da listagem. */
  pageSize = 100;
  readonly #webhookConfigured: boolean;
  readonly #now: () => number;
  #sequence = 0;
  #clock = 0;

  constructor(options: FakePixGatewayOptions = {}) {
    this.#webhookConfigured = options.webhookConfigured ?? true;
    this.#now = options.now ?? Date.now;
  }

  #id(prefix: string): string {
    this.#sequence += 1;
    return `${prefix}${String(this.#sequence).padStart(6, '0')}`;
  }

  /** Relógio próprio, sempre crescente: a listagem fica em ordem estável. */
  #stamp(): number {
    this.#clock = Math.max(this.#now(), this.#clock + 1);
    return this.#clock;
  }

  #withRefunds(charge: PixCharge): PixCharge {
    const refunded = (this.refunds.get(charge.id) ?? []).reduce((s, r) => s + r.amountCents, 0);
    return {
      ...charge,
      refundedCents: refunded,
      status:
        charge.status === 'paid' && refunded >= charge.amountCents ? 'refunded' : charge.status,
    };
  }

  // --------------------------------------------------------------------------------------------
  // QR avulso
  // --------------------------------------------------------------------------------------------

  async createPixCharge(request: PixChargeRequest): Promise<PixCharge> {
    const checked = checkPixChargeRequest(request);
    const existing = this.charges.get(checked.correlationId);
    if (existing) {
      if (existing.amountCents !== checked.amountCents) {
        throw new GatewayError('invalid_input', 'Chave já usada numa cobrança de outro valor.');
      }
      return this.#withRefunds(existing);
    }
    const now = this.#stamp();
    const charge: PixCharge = {
      id: pixChargeRef(checked.correlationId),
      method: 'pix',
      amountCents: checked.amountCents,
      status: 'pending',
      key: keyFromCorrelationId(checked.correlationId),
      cardToken: null,
      brand: null,
      lastFour: null,
      installments: 1,
      createdAt: now,
      live: false,
      brCode: `00020101021226fake${this.#id('')}5204000053039865802BR6304FAKE`,
      paymentLinkUrl: `https://zapet.invalid/pix/${encodeURIComponent(checked.correlationId)}`,
      expiresAt: now + checked.expiresInSeconds * 1000,
      endToEndId: null,
      mandateId: null,
      refundedCents: 0,
    };
    this.charges.set(checked.correlationId, charge);
    return { ...charge };
  }

  async getCharge(id: string): Promise<PixCharge> {
    const ref = parsePixRef(id);
    const charge = ref.type === 'charge' ? this.charges.get(ref.id) : this.installments.get(ref.id);
    if (!charge) throw new GatewayError('rejected', 'Cobrança não encontrada.', { status: 404 });
    return this.#withRefunds(charge);
  }

  async listCharges(options: ChargeListOptions = {}): Promise<ChargePage> {
    const all = [...this.charges.values()]
      .reverse()
      .filter(
        (c) =>
          !options.since ||
          c.createdAt === null ||
          new Date(c.createdAt).toISOString().slice(0, 10) >= options.since,
      );
    const start = options.after ? Number(options.after) : 0;
    const page = all.slice(start, start + this.pageSize);
    const hasMore = start + page.length < all.length;
    return {
      charges: page.map((c) => ({ ...c })),
      next: hasMore ? String(start + page.length) : null,
      last: !hasMore,
    };
  }

  async deleteCharge(id: string): Promise<void> {
    const ref = parsePixRef(id);
    if (ref.type !== 'charge') {
      throw new GatewayError('invalid_input', 'Só o QR avulso pode ser apagado.');
    }
    const charge = this.charges.get(ref.id);
    if (!charge) return;
    if (charge.status !== 'pending') {
      throw new GatewayError('rejected', 'Cobrança paga ou expirada não é apagada.', {
        status: 400,
      });
    }
    this.charges.delete(ref.id);
  }

  // --------------------------------------------------------------------------------------------
  // Reembolso
  // --------------------------------------------------------------------------------------------

  #refund(charge: PixCharge, correlationId: string, amountCents: number): RefundReceipt {
    const ref = this.#id('E00000000fakerefund');
    const list = this.refunds.get(charge.id) ?? [];
    list.push({ correlationId, amountCents, ref });
    this.refunds.set(charge.id, list);
    return { ref, status: 'IN_PROCESSING' };
  }

  async refundCharge(id: string, _reason?: string): Promise<RefundReceipt> {
    const charge = await this.getCharge(id);
    if (charge.status === 'refunded') {
      throw new GatewayError('rejected', ALREADY_REFUNDED_MESSAGE, { status: 400 });
    }
    if (!pixPaid(charge)) throw new GatewayError('rejected', NOT_PAID_MESSAGE, { status: 400 });
    return this.#refund(charge, `${charge.id}:refund`, charge.amountCents - charge.refundedCents);
  }

  async refundPix(request: PixRefundRequest): Promise<RefundReceipt> {
    const correlationId = correlationIdFor(request.key);
    const charge = await this.getCharge(request.chargeId);
    const same = (this.refunds.get(charge.id) ?? []).find((r) => r.correlationId === correlationId);
    if (same) return { ref: same.ref, status: 'IN_PROCESSING' };
    if (!pixPaid(charge)) {
      throw new GatewayError(
        'rejected',
        charge.status === 'refunded' ? ALREADY_REFUNDED_MESSAGE : NOT_PAID_MESSAGE,
        { status: 400 },
      );
    }
    checkRefundAmount(request.amountCents, charge.amountCents - charge.refundedCents);
    return this.#refund(charge, correlationId, request.amountCents);
  }

  // --------------------------------------------------------------------------------------------
  // Pix Automático
  // --------------------------------------------------------------------------------------------

  #mandate(stored: StoredMandate): Mandate {
    return {
      id: stored.id,
      key: keyFromCorrelationId(stored.correlationId),
      amountCents: stored.amountCents,
      status: stored.status,
      journey: stored.journey,
      emv: stored.status === 'pending' ? `00020101021226fakepixautomatico${stored.id}` : null,
      paymentLinkUrl: `https://zapet.invalid/pix-automatico/${stored.id}`,
      live: false,
    };
  }

  #findMandate(id: string): StoredMandate | undefined {
    const correlationId = parseChargeKey(id) ? correlationIdFor(id) : id;
    return (
      this.mandates.get(id) ??
      [...this.mandates.values()].find((m) => m.correlationId === correlationId)
    );
  }

  async createMandate(request: MandateRequest): Promise<Mandate> {
    const checked = checkMandateRequest(request, this.#now());
    const existing = this.#findMandate(checked.correlationId);
    if (existing) {
      if (existing.amountCents !== checked.amountCents) {
        throw new GatewayError('invalid_input', 'Chave já usada num mandato de outro valor.');
      }
      return this.#mandate(existing);
    }
    this.mandateRequests.push(request);
    const stored: StoredMandate = {
      id: this.#id('fake_sub_'),
      correlationId: checked.correlationId,
      amountCents: checked.amountCents,
      journey: checked.journey,
      status: 'pending',
      createdAt: this.#stamp(),
    };
    this.mandates.set(stored.id, stored);
    return this.#mandate(stored);
  }

  async getMandate(id: string): Promise<Mandate> {
    const stored = this.#findMandate(id);
    if (!stored) throw new GatewayError('rejected', 'Mandato não encontrado.', { status: 404 });
    return this.#mandate(stored);
  }

  async cancelMandate(id: string): Promise<void> {
    const stored = this.#findMandate(id);
    if (stored && (stored.status === 'pending' || stored.status === 'approved')) {
      stored.status = 'canceled';
    }
  }

  async listInstallments(mandateId: string): Promise<PixCharge[]> {
    const stored = this.#findMandate(mandateId);
    if (!stored) throw new GatewayError('rejected', 'Mandato não encontrado.', { status: 404 });
    return [...this.installments.values()]
      .filter((i) => i.mandateId === stored.id)
      .map((i) => this.#withRefunds(i));
  }

  // --------------------------------------------------------------------------------------------
  // Webhooks
  // --------------------------------------------------------------------------------------------

  async verifyWebhook(request: WebhookRequest): Promise<WebhookVerification> {
    const keys = await fakeWebhookKeys();
    return verifyWooviWebhook(request, {
      publicKey: this.#webhookConfigured ? keys.publicKeyPem : undefined,
    });
  }

  parseWebhook(rawBody: string): WebhookEvent | null {
    return parseWooviWebhook(rawBody, false);
  }

  // --------------------------------------------------------------------------------------------
  // Controles de teste (o que o pagador e o banco fariam)
  // --------------------------------------------------------------------------------------------

  /** O pagador paga o QR avulso. */
  payCharge(id: string): PixCharge {
    const ref = parsePixRef(id);
    const charge = this.charges.get(ref.id);
    if (ref.type !== 'charge' || !charge) throw new Error(`cobrança ${id} não existe`);
    const paid: PixCharge = {
      ...charge,
      status: 'paid',
      brCode: null,
      endToEndId: this.#id('E00000000fakepix'),
    };
    this.charges.set(ref.id, paid);
    return { ...paid };
  }

  /** O QR passou da validade sem pagamento. */
  expireCharge(id: string): void {
    const ref = parsePixRef(id);
    const charge = this.charges.get(ref.id);
    if (ref.type !== 'charge' || !charge) throw new Error(`cobrança ${id} não existe`);
    this.charges.set(ref.id, { ...charge, status: 'failed', brCode: null });
  }

  /**
   * O pagador autoriza no banco. Na jornada 3 o mesmo QR paga a 1ª parcela (que a Woovi avisa
   * de forma independente: a ordem dos webhooks não é garantida).
   */
  approveMandate(id: string): PixCharge | null {
    const stored = this.#findMandate(id);
    if (stored?.status !== 'pending') throw new Error(`mandato ${id} não está pendente`);
    stored.status = 'approved';
    return stored.journey === 'PAYMENT_ON_APPROVAL' ? this.payInstallment(stored.id) : null;
  }

  /** O pagador recusa (ou revoga depois) no banco. */
  rejectMandate(id: string): void {
    const stored = this.#findMandate(id);
    if (!stored) throw new Error(`mandato ${id} não existe`);
    stored.status = 'rejected';
  }

  /** A Woovi cobra uma parcela do mandato aprovado e ela é paga. */
  payInstallment(mandateId: string): PixCharge {
    const stored = this.#findMandate(mandateId);
    if (stored?.status !== 'approved') {
      throw new Error(`mandato ${mandateId} não está aprovado`);
    }
    const globalId = this.#id('fake_inst_');
    const installment: PixCharge = {
      id: installmentRef(globalId),
      method: 'pix',
      amountCents: stored.amountCents,
      status: 'paid',
      key: keyFromCorrelationId(stored.correlationId),
      cardToken: null,
      brand: null,
      lastFour: null,
      installments: 1,
      createdAt: this.#stamp(),
      live: false,
      brCode: null,
      paymentLinkUrl: null,
      expiresAt: null,
      endToEndId: this.#id('E00000000fakecobr'),
      mandateId: stored.id,
      refundedCents: 0,
    };
    this.installments.set(globalId, installment);
    return { ...installment };
  }

  /** Assina um corpo qualquer como a Woovi assina. */
  async webhook(body: Record<string, unknown>): Promise<WebhookRequest> {
    return signWooviWebhook(body, (await fakeWebhookKeys()).privateKey);
  }

  /** Webhook de QR avulso (`OPENPIX:CHARGE_COMPLETED` ou `_EXPIRED`). */
  chargeWebhook(type: string, chargeId: string): Promise<WebhookRequest> {
    const ref = parsePixRef(chargeId);
    return this.webhook(simulatedChargeBody(type, { correlationId: ref.id }));
  }

  /** Webhook de mandato (`PIX_AUTOMATIC_APPROVED` ou `_REJECTED`). */
  mandateWebhook(type: string, mandateId: string): Promise<WebhookRequest> {
    const stored = this.#findMandate(mandateId);
    return this.webhook(
      simulatedMandateBody(type, {
        globalId: stored?.id ?? mandateId,
        correlationId: stored?.correlationId ?? null,
      }),
    );
  }

  /** Webhook de parcela (`PIX_AUTOMATIC_COBR_COMPLETED` ou `_REJECTED`). */
  installmentWebhook(type: string, installmentId: string): Promise<WebhookRequest> {
    const ref = parsePixRef(installmentId);
    const installment = this.installments.get(ref.id);
    const stored = installment?.mandateId ? this.mandates.get(installment.mandateId) : undefined;
    return this.webhook(
      simulatedInstallmentBody(type, {
        globalId: ref.id,
        mandateId: installment?.mandateId ?? 'fake_sub_desconhecido',
        correlationId: stored?.correlationId ?? null,
        value: installment?.amountCents ?? 0,
      }),
    );
  }
}
