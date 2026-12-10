// Interface de gateway de cobrança (D-106, D-114). O resto do monorepo só conhece estes tipos.
// Dois gateways (D-106): cartão pelo AbacatePay (`BillingGateway`, `AbacatePayGateway`) e Pix pela
// Woovi (`PixGateway` em `pix.ts`, `WooviGateway`). Os dois cumprem o núcleo `GatewayCore`
// (consulta, listagem, reembolso e webhook), que a suíte de contrato comum confere. Em teste rodam
// o `FakeGateway` e o `FakePixGateway`.
//
// Valores sempre em centavos inteiros. Nenhum tipo aqui carrega número de cartão: o navegador
// tokeniza com o `abacatepay.js` e o servidor só vê o `ctok_` (uso único) e o `cardToken`.

export type GatewayId = 'abacatepay' | 'woovi' | 'fake';

export type PaymentMethod = 'card' | 'pix';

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
  /**
   * Referência da cobrança no gateway: `card_...` no cartão; no Pix, `charge:<correlationID>` (QR
   * avulso) ou `installment:<globalID>` (parcela do Pix Automático).
   */
  readonly id: string;
  readonly method: PaymentMethod;
  readonly amountCents: number;
  readonly status: ChargeStatus;
  /**
   * A chave do Zapet (`metadata` no cartão, `correlationID` na Woovi), ou `null` se a cobrança não
   * é do Zapet (D-126). Na parcela do Pix Automático, a chave do mandato.
   */
  readonly key: string | null;
  /** Só vem na criação e na consulta, nunca na listagem nem no webhook. Sempre `null` no Pix. */
  readonly cardToken: string | null;
  readonly brand: string | null;
  readonly lastFour: string | null;
  /** Parcelas no cartão. Sempre 1 no Pix. */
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

/**
 * Tipo normalizado do evento. O que não interessa ao Zapet vira `other`.
 *
 * - `charge.*`: a cobrança (`chargeId`) mudou. `charge.failed` é do Pix (QR expirado, parcela
 *   recusada depois das retentativas do BC).
 * - `mandate.*`: o mandato do Pix Automático (`mandateId`) foi aprovado ou recusado/revogado.
 * - `refund.*`: devolução de Pix concluída ou recusada. Não há API que confirme: vira aviso.
 */
export type WebhookEventKind =
  | 'charge.paid'
  | 'charge.failed'
  | 'charge.refunded'
  | 'charge.disputed'
  | 'charge.lost'
  | 'mandate.approved'
  | 'mandate.rejected'
  | 'refund.confirmed'
  | 'refund.rejected'
  | 'other';

/**
 * - `ours`: a marca do Zapet com chave válida (`metadata.zapet_cobranca` ou `correlationID`
 *   com o prefixo `zapet-`).
 * - `foreign`: marca preenchida sem a do Zapet (outro sistema da mesma conta, D-126).
 * - `absent`: o corpo não traz a marca; só a consulta na API decide.
 */
export type WebhookMark = 'ours' | 'foreign' | 'absent';

/** O mínimo que se lê de um webhook. Nada do titular (o corpo traz nome, e-mail e CPF). */
export interface WebhookEvent {
  /** Identificador da entrega. Repete nas reentregas: é a chave de idempotência. */
  readonly id: string;
  /** Evento como o gateway mandou (`transparent.completed`, `PIX_AUTOMATIC_APPROVED`, ...). */
  readonly type: string;
  readonly kind: WebhookEventKind;
  /** Cobrança a que o evento se refere, se houver. */
  readonly chargeId: string | null;
  /** Mandato do Pix Automático a que o evento se refere, se houver. */
  readonly mandateId: string | null;
  /** Pix original de uma devolução ou contestação (`endToEndId`), se houver. */
  readonly reference: string | null;
  readonly live: boolean;
  readonly mark: WebhookMark;
}

/**
 * O que todo gateway faz, cartão ou Pix. É o que a suíte de contrato comum confere
 * (`src/testing/contract.ts`), e o que a conciliação, o reembolso e a triagem de webhook usam.
 *
 * Erros saem como `GatewayError`: `rejected` quando o gateway respondeu e nada foi feito,
 * `unknown` quando não dá para saber (tempo esgotado, rede, 5xx). Depois de `unknown`, nunca
 * repetir sem conciliar antes.
 */
export interface GatewayCore {
  readonly id: GatewayId;
  getCharge(id: string): Promise<Charge>;
  listCharges(options?: ChargeListOptions): Promise<ChargePage>;
  /** Sempre o valor total (ou o que falta devolver, no Pix). */
  refundCharge(id: string, reason?: string): Promise<RefundReceipt>;
  verifyWebhook(request: WebhookRequest): Promise<WebhookVerification>;
  /** Lê um corpo já verificado. `null` se o formato não for o esperado. */
  parseWebhook(rawBody: string): WebhookEvent | null;
}

/**
 * O gateway de cartão. Toda implementação passa na suíte de contrato
 * (`src/testing/contract.ts`) sem ajuste.
 *
 * Depois de `unknown`, nunca repetir a cobrança sem conciliar antes (`chargeOnce`).
 */
export interface BillingGateway extends GatewayCore {
  saveCustomer(payer: Payer): Promise<Customer>;
  getCustomer(ref: string): Promise<Customer>;
  chargeCard(request: ChargeRequest): Promise<Charge>;
}
