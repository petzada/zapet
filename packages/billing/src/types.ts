// Interface de gateway de cobrança (D-106, D-114). O resto do monorepo só conhece estes tipos;
// quem fala com o AbacatePay é o `AbacatePayGateway`, e em teste roda o `FakeGateway`.
//
// Valores sempre em centavos inteiros. Nenhum tipo aqui carrega número de cartão: o navegador
// tokeniza com o `abacatepay.js` e o servidor só vê o `ctok_` (uso único) e o `cardToken`.

export type GatewayId = 'abacatepay' | 'fake';

/**
 * Status normalizado de uma cobrança no cartão.
 *
 * - `pending`: criada, ainda sem resposta do emissor.
 * - `approved`: aprovada, ainda não liquidada (o reembolso sai pela API).
 * - `paid`: liquidada (D+1). O reembolso pela API é recusado: vira Pix manual (D-115).
 * - `failed`: recusada, expirada ou cancelada. Nada foi cobrado.
 * - `refunded`: devolvida (pelo reembolso ou por disputa perdida).
 * - `disputed`: em disputa (chargeback).
 */
export type ChargeStatus = 'pending' | 'approved' | 'paid' | 'failed' | 'refunded' | 'disputed';

/** Status em que o dinheiro foi (ou está sendo) recebido. */
export const CHARGED_STATUSES: readonly ChargeStatus[] = ['pending', 'approved', 'paid'];

/** Dados do titular que o AbacatePay exige em toda cobrança de cartão. */
export interface Payer {
  readonly name: string;
  readonly email: string;
  /** CPF ou CNPJ, só dígitos. */
  readonly taxId: string;
  /** Celular com DDD, só dígitos. */
  readonly cellphone: string;
}

export interface Customer extends Payer {
  /** Referência do cliente no gateway (`cust_...`). */
  readonly ref: string;
}

/**
 * De onde sai o dinheiro: o `token` (`ctok_`, 60 s, uso único, cliente presente, 3DS) ou o
 * `cardToken` permanente devolvido pela primeira cobrança (sem cliente presente, sem 3DS).
 */
export type CardSource = { readonly token: string } | { readonly cardToken: string };

export interface ChargeRequest {
  /** Chave da cobrança (`chargeKey`), gravada antes do envio e enviada em `metadata`. */
  readonly key: string;
  /** Total em centavos. Mínimo de 100 (R$ 1,00). */
  readonly amountCents: number;
  readonly source: CardSource;
  readonly payer: Payer;
  /** Parcelas (1 a 12). Padrão 1. */
  readonly installments?: number;
}

export interface Charge {
  /** Referência da cobrança no gateway (`card_...`). */
  readonly id: string;
  readonly amountCents: number;
  readonly status: ChargeStatus;
  /** A chave do Zapet em `metadata`, ou `null` se a cobrança não é do Zapet (D-126). */
  readonly key: string | null;
  /** Só vem na criação e na consulta, nunca na listagem nem no webhook. */
  readonly cardToken: string | null;
  readonly brand: string | null;
  readonly lastFour: string | null;
  readonly installments: number;
  /** Criação em ms. `null` quando o gateway mandou data sem fuso (não dá para confiar). */
  readonly createdAt: number | null;
  /** `false` no modo de teste do gateway. */
  readonly live: boolean;
}

export interface ChargeListOptions {
  /** Cursor da próxima página (`next` da página anterior). */
  readonly after?: string;
  /** Só cobranças criadas a partir deste dia (`AAAA-MM-DD`, horário de Brasília, inclusivo). */
  readonly since?: string;
}

/** Uma página da listagem, da cobrança mais nova para a mais antiga. */
export interface ChargePage {
  readonly charges: readonly Charge[];
  /** Cursor da próxima página, ou `null`. */
  readonly next: string | null;
  /** O gateway confirmou que esta é a última página. */
  readonly last: boolean;
}

export interface RefundReceipt {
  readonly ref: string;
  readonly status: string;
}

/** Requisição de webhook como chegou: corpo cru (antes de qualquer parse), headers e URL. */
export interface WebhookRequest {
  readonly rawBody: string;
  readonly headers: Headers;
  readonly url: URL;
}

export type WebhookVerification = 'authentic' | 'not_configured' | 'invalid';

/** Tipo normalizado do evento. O que não interessa ao cartão vira `other`. */
export type WebhookEventKind =
  | 'charge.paid'
  | 'charge.refunded'
  | 'charge.disputed'
  | 'charge.lost'
  | 'other';

/**
 * - `ours`: `metadata` traz a marca `zapet_cobranca` com chave válida.
 * - `foreign`: `metadata` preenchida sem a marca (outro sistema da mesma conta, D-126).
 * - `absent`: o corpo não traz `metadata`; só a consulta na API decide.
 */
export type WebhookMark = 'ours' | 'foreign' | 'absent';

/** O mínimo que se lê de um webhook. Nada do titular (o corpo traz nome, e-mail e CPF). */
export interface WebhookEvent {
  /** Identificador da entrega. Repete nas reentregas: é a chave de idempotência. */
  readonly id: string;
  /** Evento como o gateway mandou (`transparent.completed`, ...). */
  readonly type: string;
  readonly kind: WebhookEventKind;
  /** Cobrança no cartão a que o evento se refere, se houver. */
  readonly chargeId: string | null;
  readonly live: boolean;
  readonly mark: WebhookMark;
}

/**
 * O gateway de cartão. Toda implementação passa na suíte de contrato
 * (`src/testing/contract.ts`) sem ajuste.
 *
 * Erros saem como `GatewayError`: `rejected` quando o gateway respondeu e nada foi feito,
 * `unknown` quando não dá para saber (tempo esgotado, rede, 5xx). Depois de `unknown`, nunca
 * repetir a cobrança sem conciliar antes (`chargeOnce`).
 */
export interface BillingGateway {
  readonly id: GatewayId;
  saveCustomer(payer: Payer): Promise<Customer>;
  getCustomer(ref: string): Promise<Customer>;
  chargeCard(request: ChargeRequest): Promise<Charge>;
  getCharge(id: string): Promise<Charge>;
  listCharges(options?: ChargeListOptions): Promise<ChargePage>;
  /** Sempre o valor total (o AbacatePay não faz reembolso parcial). */
  refundCharge(id: string, reason?: string): Promise<RefundReceipt>;
  verifyWebhook(request: WebhookRequest): Promise<WebhookVerification>;
  /** Lê um corpo já verificado. `null` se o formato não for o esperado. */
  parseWebhook(rawBody: string): WebhookEvent | null;
}
