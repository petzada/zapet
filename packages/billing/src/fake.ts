// Gateway em memória para testes e para o CI (D-109: o CI roda tudo com fakes). Portado da
// `AbacatePaySimulada` do Garimpo (D-127). Nunca chama a API real nem cobra cartão.
//
// Responde como o AbacatePay documentado: mínimo de R$ 1,00, `cardToken` só depois da primeira
// cobrança, listagem sem `cardToken`, reembolso único, webhooks no mesmo formato e assinatura
// (com chave de assinatura própria do fake).
import {
  parseAbacatePayWebhook,
  type SimulatedDelivery,
  signAbacatePayWebhook,
  verifyAbacatePayWebhook,
} from './abacatepay/webhook.js';
import { GatewayError } from './errors.js';
import { keyFromMetadata, metadataFor } from './key.js';
import { normalizePayer } from './payer.js';
import type {
  BillingGateway,
  Charge,
  ChargeListOptions,
  ChargePage,
  ChargeRequest,
  ChargeStatus,
  Customer,
  Payer,
  RefundReceipt,
  WebhookEvent,
  WebhookRequest,
  WebhookVerification,
} from './types.js';

/** O que a próxima cobrança faz. */
export type FakeBehavior =
  | { readonly type: 'approve' }
  | { readonly type: 'pending' }
  | { readonly type: 'decline' }
  /** A cobrança é criada, mas a resposta se perde (tempo esgotado). */
  | { readonly type: 'lose_response'; readonly status?: ChargeStatus }
  /** O gateway fica fora do ar: nada é criado. */
  | { readonly type: 'down' };

/** Token que o fake recusa como o cartão de teste recusado do AbacatePay. */
export const FAKE_DECLINED_TOKEN = 'ctok_fake_declined';
export const FAKE_SIGNING_KEY = 'fake-signing-key';
export const DECLINE_MESSAGE = 'Não foi possível processar o pagamento com este cartão';

export interface FakeGatewayOptions {
  /** Segredo do webhook. Sem ele, todo webhook é `not_configured`, como no adapter real. */
  readonly webhookSecret?: string;
}

export class FakeGateway implements BillingGateway {
  readonly id = 'fake' as const;
  readonly customers = new Map<string, Customer>();
  readonly charges = new Map<string, Charge>();
  /** `cardToken` -> e-mail do titular da primeira cobrança. */
  readonly cards = new Map<string, string>();
  /** Pedidos de cobrança recebidos, em ordem (inclusive os que falharam). */
  readonly chargeRequests: ChargeRequest[] = [];
  readonly refunds: { id: string; reason: string | undefined }[] = [];
  /** Comportamentos das próximas cobranças; acabou a fila, vale `fallback`. */
  readonly next: FakeBehavior[] = [];
  fallback: FakeBehavior = { type: 'approve' };
  /** Itens por página da listagem. */
  pageSize = 100;
  /** Próximos reembolsos respondem 400 com esta mensagem (ex.: venda liquidada). */
  refundRefusal: string | null = null;
  readonly #webhookSecret: string | undefined;
  #sequence = 0;
  #clock = 0;

  constructor(options: FakeGatewayOptions = {}) {
    this.#webhookSecret = options.webhookSecret;
  }

  #id(prefix: string): string {
    this.#sequence += 1;
    return `${prefix}${String(this.#sequence).padStart(6, '0')}`;
  }

  /** Relógio próprio, sempre crescente: a listagem fica em ordem estável. */
  #now(): number {
    this.#clock = Math.max(Date.now(), this.#clock + 1);
    return this.#clock;
  }

  async saveCustomer(payer: Payer): Promise<Customer> {
    const p = normalizePayer(payer);
    const existing = [...this.customers.values()].find(
      (c) => c.taxId === p.taxId || c.email === p.email,
    );
    const customer: Customer = { ...p, ref: existing?.ref ?? this.#id('cust_fake_') };
    this.customers.set(customer.ref, customer);
    return customer;
  }

  async getCustomer(ref: string): Promise<Customer> {
    const customer = this.customers.get(ref);
    if (!customer) throw new GatewayError('rejected', 'Customer not found', { status: 400 });
    return { ...customer };
  }

  async chargeCard(request: ChargeRequest): Promise<Charge> {
    this.chargeRequests.push(request);
    const metadata = metadataFor(request.key);
    if (!Number.isInteger(request.amountCents) || request.amountCents < 100) {
      throw new GatewayError('invalid_input', 'Valor abaixo de R$ 1,00 ou não inteiro.');
    }
    const installments = request.installments ?? 1;
    if (!Number.isInteger(installments) || installments < 1 || installments > 12) {
      throw new GatewayError('invalid_input', 'Parcelas fora de 1 a 12.');
    }
    const token = 'token' in request.source ? request.source.token : '';
    const cardToken = 'cardToken' in request.source ? request.source.cardToken : '';
    if (Boolean(token) === Boolean(cardToken)) {
      throw new GatewayError('invalid_input', 'Informe token ou cardToken (exatamente um).');
    }
    const payer = normalizePayer(request.payer);

    const behavior = this.next.shift() ?? this.fallback;
    if (behavior.type === 'down') {
      throw new GatewayError('unknown', 'AbacatePay sem resposta.');
    }
    if (behavior.type === 'decline' || token === FAKE_DECLINED_TOKEN) {
      throw new GatewayError('rejected', DECLINE_MESSAGE, { status: 400 });
    }
    if (token && !token.startsWith('ctok_')) {
      throw new GatewayError('rejected', 'Invalid or expired card token', { status: 400 });
    }
    if (cardToken && !this.cards.has(cardToken)) {
      throw new GatewayError('rejected', 'Card token not found', { status: 400 });
    }
    const status: ChargeStatus =
      behavior.type === 'pending'
        ? 'pending'
        : behavior.type === 'lose_response'
          ? (behavior.status ?? 'approved')
          : 'approved';
    const permanent = cardToken || this.#id('card_token_fake_');
    this.cards.set(permanent, payer.email);
    const charge: Charge = {
      id: this.#id('card_fake_'),
      method: 'card',
      amountCents: request.amountCents,
      status,
      key: keyFromMetadata(metadata),
      cardToken: permanent,
      brand: 'VISA',
      lastFour: '4242',
      installments,
      createdAt: this.#now(),
      live: false,
    };
    this.charges.set(charge.id, charge);
    if (behavior.type === 'lose_response') {
      throw new GatewayError('unknown', 'AbacatePay sem resposta.');
    }
    return { ...charge };
  }

  async getCharge(id: string): Promise<Charge> {
    const charge = this.charges.get(id);
    if (!charge) throw new GatewayError('rejected', 'Transparent not found', { status: 400 });
    return { ...charge };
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
    const start = options.after ? all.findIndex((c) => c.id === options.after) + 1 : 0;
    const page = all.slice(start, start + this.pageSize);
    const hasMore = start + page.length < all.length;
    return {
      // A listagem não traz o `cardToken` (só a consulta traz).
      charges: page.map((c) => ({ ...c, cardToken: null })),
      next: hasMore ? (page.at(-1)?.id ?? null) : null,
      last: !hasMore,
    };
  }

  async refundCharge(id: string, reason?: string): Promise<RefundReceipt> {
    const charge = this.charges.get(id);
    if (!charge) throw new GatewayError('rejected', 'Transparent not found', { status: 400 });
    if (this.refundRefusal) throw new GatewayError('rejected', this.refundRefusal, { status: 400 });
    if (charge.status === 'refunded') {
      throw new GatewayError('rejected', 'Esta cobrança já foi reembolsada.', { status: 400 });
    }
    this.charges.set(id, { ...charge, status: 'refunded' });
    this.refunds.push({ id, reason });
    return { ref: `tran_fake_${id}`, status: 'COMPLETE' };
  }

  verifyWebhook(request: WebhookRequest): Promise<WebhookVerification> {
    return verifyAbacatePayWebhook(request, this.#webhookSecret, FAKE_SIGNING_KEY);
  }

  parseWebhook(rawBody: string): WebhookEvent | null {
    return parseAbacatePayWebhook(rawBody);
  }

  // ------------------------------------------------------------------------------------------
  // Controles de teste
  // ------------------------------------------------------------------------------------------

  /** Entrega assinada como o fake confere. Sem `webhookSecret`, assina com um valor qualquer. */
  webhook(delivery: SimulatedDelivery): Promise<WebhookRequest> {
    return signAbacatePayWebhook(delivery, this.#webhookSecret ?? 'sem-segredo', FAKE_SIGNING_KEY);
  }

  /** Muda o status de uma cobrança, como o gateway faria (liquidação, disputa). */
  setStatus(id: string, status: ChargeStatus): void {
    const charge = this.charges.get(id);
    if (!charge) throw new Error(`cobrança ${id} não existe`);
    this.charges.set(id, { ...charge, status });
  }

  /** Cobranças de outros sistemas da mesma conta (sem a marca do Zapet, D-126). */
  addForeignCharges(count: number): void {
    for (let i = 0; i < count; i++) {
      const id = this.#id('card_fake_');
      this.charges.set(id, {
        id,
        method: 'card',
        amountCents: 9900,
        status: 'approved',
        key: null,
        cardToken: null,
        brand: 'MASTERCARD',
        lastFour: '0000',
        installments: 1,
        createdAt: this.#now(),
        live: false,
      });
    }
  }

  /** Cobranças enviadas com `cardToken` (sem o cliente presente). */
  get recurringRequests(): ChargeRequest[] {
    return this.chargeRequests.filter((r) => 'cardToken' in r.source);
  }
}
