// Adapter da Woovi (Pix Automático e Pix avulso, HTTP direto por `fetch`). Portado de
// `garimpo/shared/pagamento/woovi/cliente.ts` (D-127). Referência: fornecedores/woovi.md.
//
// - `POST /api/v1/subscriptions` (`PIX_RECURRING`, `MONTHLY`, `THREE_RETRIES_7_DAYS`, valor fixo):
//   jornada 2 no trial (1ª cobrança em D+7, D-116) e jornada 3 no upgrade e no extra (D-124).
// - `GET /api/v1/subscriptions/{id}` (aceita o `globalID` ou o `correlationID`) e
//   `PUT /api/v1/subscriptions/{id}/cancel`.
// - `GET /api/v1/subscriptions/{id}/installments` e `GET /api/v1/installments/{id}`: parcelas.
// - `POST /api/v1/refund` com o `endToEndId` da parcela: reembolso total ou parcial (D-123).
// - `POST /api/v1/charge?return_existing=true`: QR avulso, idempotente pelo `correlationID`.
// - `GET|DELETE /api/v1/charge/{id}`, `GET /api/v1/charge` e `POST /api/v1/charge/{id}/refund`.
//
// Autenticação: `Authorization: <AppID>`, sem `Bearer`. O SDK Node não cobre o Pix Automático e o
// sandbox foi abandonado (D-123): só produção, com a conta interna.
//
// Lições da D-127: `dayGenerateCharge` pelo dia em UTC (e, se a Woovi pedir outro dia, repetir com
// ele); a borda Cloudflare da Woovi às vezes devolve o desafio "Just a moment" (repetir com pausas
// de 400 e 1.200 ms, com `User-Agent` próprio); `comment` com menos de 30 caracteres, sem emoji nem
// travessão; a doc alterna `pixRecurring` e `pixRecurringOptions`.
//
// Nunca registrar o corpo das respostas: trazem CPF, e-mail, telefone e endereço.
import { GatewayError, kindForStatus } from '../errors.js';
import { correlationIdFor, keyFromCorrelationId, parseChargeKey } from '../key.js';
import { sanitizeText } from '../payer.js';
import {
  ALREADY_REFUNDED_MESSAGE,
  type CheckedMandate,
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
} from '../pix.js';
import type {
  ChargeListOptions,
  ChargePage,
  ChargeStatus,
  RefundReceipt,
  WebhookEvent,
  WebhookRequest,
  WebhookVerification,
} from '../types.js';
import { asCents, asRecord, asText, parseWooviWebhook, verifyWooviWebhook } from './webhook.js';

export const WOOVI_BASE_URL = 'https://api.woovi.com';
export const WOOVI_SANDBOX_URL = 'https://api.woovi-sandbox.com';
/** Sem resposta neste tempo: resultado desconhecido (não é recusa). */
export const WOOVI_TIMEOUT_MS = 15_000;
/**
 * O `fetch` dos Workers não manda `User-Agent`; com ele, a Woovi acha as chamadas do Zapet nos
 * registros dela (e libera na proteção, se preciso).
 */
export const WOOVI_USER_AGENT = 'Zapet/1.0 (+https://zapet.com.br)';
/**
 * Pausas antes de repetir um pedido desafiado pela borda Cloudflare da Woovi (403 com "Just a
 * moment...", `cf-mitigated: challenge`). O pedido não chegou à API: repetir é seguro.
 */
export const WOOVI_CHALLENGE_PAUSES_MS: readonly number[] = [400, 1_200];
/** Itens por página nas listagens. */
export const WOOVI_PAGE_SIZE = 100;
/** Teto de páginas de parcelas de um mandato (300 meses), contra laço sem fim. */
export const WOOVI_INSTALLMENT_PAGES = 3;

/** Mandato ainda pode ser autorizado ou cobrar. */
export function mandateAlive(status: MandateStatus): boolean {
  return status === 'pending' || status === 'approved';
}

// ------------------------------------------------------------------------------------------------
// Erros sem dado pessoal
// ------------------------------------------------------------------------------------------------

const REASON_MAX = 200;

/** E-mails e sequências de 3 ou mais dígitos (CPF, telefone, CEP, IP) viram `***`. */
function mask(value: string): string {
  return value
    .replace(/[^\s@]+@[^\s@]+/g, '***')
    .replace(/\d[\d.\-/() ]*\d/g, (part) => (part.replace(/\D/g, '').length >= 3 ? '***' : part));
}

/**
 * O motivo do erro da Woovi para o log, sem dado pessoal. Lê `error` (texto ou `{ message }`),
 * `message` ou `errors[].message`; página HTML vira texto sem marcas.
 */
export function safeReason(raw: string): string | null {
  if (!raw.trim()) return null;
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    const loose = raw
      .replace(/<(script|style)[\s\S]*?<\/(script|style)>/gi, ' ')
      .replace(/<[^>]*>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    return loose ? `não é JSON: ${mask(loose)}`.slice(0, REASON_MAX) : null;
  }
  const record = asRecord(body);
  const list: unknown[] = Array.isArray(record?.errors) ? record.errors : [];
  const reason =
    asText(record?.error) ??
    asText(asRecord(record?.error)?.message) ??
    asText(record?.message) ??
    list.map((item) => asText(asRecord(item)?.message) ?? asText(item)).find(Boolean) ??
    null;
  if (reason) return mask(reason).slice(0, REASON_MAX);
  if (!record) return null;
  return `sem mensagem; chaves: ${Object.keys(record).join(', ')}`.slice(0, REASON_MAX);
}

/** A resposta é o desafio de navegador da Cloudflare, e não a API da Woovi? */
export function isEdgeChallenge(response: Response, raw: string): boolean {
  if (response.status !== 403) return false;
  if (response.headers.get('cf-mitigated') === 'challenge') return true;
  return /<title>\s*Just a moment/i.test(raw);
}

/** O dia que a Woovi pede num 400 da jornada 3 ("dayGenerateCharge deve ser 25 ..."). */
export function dayAskedByWoovi(error: unknown): number | null {
  if (!(error instanceof GatewayError) || error.status !== 400) return null;
  const day = Number(error.message.match(/dayGenerateCharge\D{1,40}?(\d{1,2})(?!\d)/i)?.[1]);
  return Number.isInteger(day) && day >= 1 && day <= 31 ? day : null;
}

// ------------------------------------------------------------------------------------------------
// Leitura das respostas
// ------------------------------------------------------------------------------------------------

/** Instante em ms, só com fuso explícito (sem fuso, o Worker leria como UTC e erraria 3 h). */
export function parseInstant(value: unknown): number | null {
  const text = asText(value);
  if (!text || !/([zZ]|[+-]\d\d:?\d\d)$/.test(text)) return null;
  const instant = Date.parse(text);
  return Number.isFinite(instant) ? instant : null;
}

const CHARGE_STATUS: Record<string, ChargeStatus> = {
  ACTIVE: 'pending',
  COMPLETED: 'paid',
  EXPIRED: 'failed',
};

const INSTALLMENT_PAID = new Set(['COMPLETED', 'CONCLUDED']);
const INSTALLMENT_FAILED = new Set(['EXPIRED', 'CANCELED']);
const COBR_FAILED = new Set(['REJECTED', 'CANCELED']);

/** Devoluções que contam como feitas (em andamento ou concluídas). */
const REFUND_COUNTED = new Set(['IN_PROCESSING', 'CONFIRMED', 'REFUNDED', 'COMPLETED']);

export interface RawRefund {
  readonly correlationId: string | null;
  readonly amountCents: number;
  readonly status: string;
  readonly ref: string;
}

export function readRefund(value: unknown): RawRefund | null {
  const record = asRecord(asRecord(value)?.refund) ?? asRecord(value);
  if (!record) return null;
  const amountCents = asCents(record.value);
  const status = asText(record.status) ?? 'IN_PROCESSING';
  const correlationId = asText(record.correlationID);
  const ref =
    asText(record.refundId) ??
    asText(record.globalID) ??
    asText(record.endToEndId) ??
    correlationId;
  if (amountCents === null) return null;
  // Sem identificador ainda conta no total devolvido.
  return { correlationId, amountCents, status, ref: ref ?? 'sem-id' };
}

export function readRefunds(body: unknown): RawRefund[] {
  const record = asRecord(body);
  const list: unknown[] = Array.isArray(record?.refunds)
    ? record.refunds
    : Array.isArray(record?.pixTransactionRefunds)
      ? record.pixTransactionRefunds
      : Array.isArray(body)
        ? body
        : [];
  return list.map(readRefund).filter((r): r is RawRefund => r !== null);
}

function refundedCents(refunds: readonly RawRefund[]): number {
  return refunds
    .filter((r) => REFUND_COUNTED.has(r.status))
    .reduce((sum, r) => sum + r.amountCents, 0);
}

function withRefunds(charge: PixCharge, refunds: readonly RawRefund[]): PixCharge {
  const refunded = refundedCents(refunds);
  return {
    ...charge,
    refundedCents: refunded,
    status: charge.status === 'paid' && refunded >= charge.amountCents ? 'refunded' : charge.status,
  };
}

export function readPixCharge(body: unknown, live: boolean): PixCharge | null {
  const charge = asRecord(asRecord(body)?.charge) ?? asRecord(body);
  const correlationId = asText(charge?.correlationID);
  const amountCents = asCents(charge?.value);
  if (!charge || !correlationId || amountCents === null) return null;
  const status = CHARGE_STATUS[asText(charge.status) ?? ''] ?? 'pending';
  const pix = asRecord(charge.pix) ?? asRecord(charge.paymentMethods);
  return {
    id: pixChargeRef(correlationId),
    method: 'pix',
    amountCents,
    status,
    key: keyFromCorrelationId(correlationId),
    cardToken: null,
    brand: null,
    lastFour: null,
    installments: 1,
    createdAt: parseInstant(charge.createdAt),
    live,
    brCode: status === 'pending' ? asText(charge.brCode) : null,
    paymentLinkUrl: asText(charge.paymentLinkUrl),
    expiresAt: parseInstant(charge.expiresDate),
    endToEndId: asText(pix?.endToEndId) ?? asText(charge.endToEndId),
    mandateId: null,
    refundedCents: 0,
  };
}

export function readInstallment(
  body: unknown,
  live: boolean,
  fallback: { mandateId?: string; key?: string | null } = {},
): PixCharge | null {
  const installment = asRecord(asRecord(body)?.installment) ?? asRecord(body);
  const id = asText(installment?.globalID);
  if (!installment || !id) return null;
  const cobr = asRecord(installment.cobr);
  const status = asText(installment.status) ?? '';
  const cobrStatus = asText(cobr?.status) ?? '';
  const chargeStatus: ChargeStatus =
    INSTALLMENT_PAID.has(status) || INSTALLMENT_PAID.has(cobrStatus)
      ? 'paid'
      : INSTALLMENT_FAILED.has(status) || COBR_FAILED.has(cobrStatus)
        ? 'failed'
        : 'pending';
  const key = keyFromCorrelationId(installment.correlationID) ?? fallback.key ?? null;
  return {
    id: installmentRef(id),
    method: 'pix',
    amountCents: asCents(installment.value) ?? 0,
    status: chargeStatus,
    key,
    cardToken: null,
    brand: null,
    lastFour: null,
    installments: 1,
    createdAt: parseInstant(installment.dateGenerateCharge) ?? parseInstant(installment.createdAt),
    live,
    brCode: null,
    paymentLinkUrl: null,
    expiresAt: null,
    endToEndId: asText(cobr?.endToEndId),
    mandateId: asText(installment.paymentSubscriptionGlobalID) ?? fallback.mandateId ?? null,
    refundedCents: 0,
  };
}

function mandateStatus(subscription: string | null, authorization: string | null): MandateStatus {
  if (authorization === 'REJECTED') return 'rejected';
  if (authorization === 'CANCELED' || subscription === 'INACTIVE') return 'canceled';
  if (authorization === 'EXPIRED' || subscription === 'EXPIRED') return 'expired';
  if (subscription === 'COMPLETED') return 'canceled';
  if (authorization === 'APPROVED' && subscription === 'ACTIVE') return 'approved';
  return 'pending';
}

export function readMandate(body: unknown, live: boolean): Mandate | null {
  const subscription = asRecord(asRecord(body)?.subscription) ?? asRecord(body);
  const id = asText(subscription?.globalID);
  if (!subscription || !id) return null;
  // A página de criação mostra `pixRecurring`; a referência da API, `pixRecurringOptions`.
  const recurring =
    asRecord(subscription.pixRecurring) ?? asRecord(subscription.pixRecurringOptions);
  const journey = asText(recurring?.journey);
  return {
    id,
    key: keyFromCorrelationId(subscription.correlationID),
    amountCents: asCents(subscription.value),
    status: mandateStatus(asText(subscription.status), asText(recurring?.status)),
    journey:
      journey === 'ONLY_RECURRENCY' || journey === 'PAYMENT_ON_APPROVAL'
        ? (journey as MandateJourney)
        : null,
    emv: asText(recurring?.emv),
    paymentLinkUrl: asText(subscription.paymentLinkUrl),
    live,
  };
}

/** Corpo de `POST /api/v1/subscriptions`. Puro, para teste. */
export function mandateBody(checked: CheckedMandate): Record<string, unknown> {
  const { payer } = checked;
  const address = payer.address;
  return {
    name: 'Assinatura Zapet',
    value: checked.amountCents,
    customer: {
      name: payer.name,
      taxID: payer.taxId,
      email: payer.email,
      phone: `55${payer.cellphone}`,
      address: {
        zipcode: address.zipcode,
        street: address.street,
        number: address.number,
        neighborhood: address.neighborhood,
        city: address.city,
        state: address.state,
        ...(address.complement ? { complement: address.complement } : {}),
      },
    },
    correlationID: checked.correlationId,
    comment: checked.comment,
    type: 'PIX_RECURRING',
    frequency: 'MONTHLY',
    dayGenerateCharge: checked.dayGenerateCharge,
    pixRecurringOptions: {
      journey: checked.journey,
      // Falhou a parcela: até 3 novas tentativas em 7 dias (regra do BC). Esgotadas, a Woovi
      // cancela o mandato e voltar exige nova autorização (D-116).
      retryPolicy: 'THREE_RETRIES_7_DAYS',
    },
  };
}

// ------------------------------------------------------------------------------------------------
// Adapter
// ------------------------------------------------------------------------------------------------

export interface WooviOptions {
  /** `WOOVI_APP_ID`. */
  readonly appId: string;
  /** `WOOVI_WEBHOOK_PUBLIC_KEY`. Sem ela, todo webhook é recusado (falha fechada). */
  readonly webhookPublicKey?: string | undefined;
  /**
   * Consultar `GET /api/v1/webhook/public-keys` quando a chave do ambiente não valida (rotação).
   * Padrão: sim. A suíte de contrato desliga (assina com uma chave própria).
   */
  readonly webhookKeyList?: boolean;
  readonly baseUrl?: string | undefined;
  readonly fetch?: typeof fetch;
  readonly timeoutMs?: number;
  /** Espera entre as repetições do desafio da borda. Para testes. */
  readonly wait?: (ms: number) => Promise<void>;
  readonly now?: () => number;
}

type Method = 'GET' | 'POST' | 'PUT' | 'DELETE';

interface Loaded {
  readonly charge: PixCharge;
  readonly refunds: readonly RawRefund[];
}

export class WooviGateway implements PixGateway {
  readonly id = 'woovi' as const;
  readonly #appId: string;
  readonly #webhookPublicKey: string | undefined;
  readonly #webhookKeyList: boolean;
  readonly #baseUrl: string;
  readonly #fetch: typeof fetch;
  readonly #timeoutMs: number;
  readonly #wait: (ms: number) => Promise<void>;
  readonly #now: () => number;

  constructor(options: WooviOptions) {
    const appId = options.appId.trim();
    if (!appId) throw new GatewayError('not_configured', 'AppID da Woovi ausente.');
    this.#appId = appId;
    this.#webhookPublicKey = options.webhookPublicKey;
    this.#webhookKeyList = options.webhookKeyList ?? true;
    this.#baseUrl = (options.baseUrl?.trim() || WOOVI_BASE_URL).replace(/\/+$/, '');
    this.#fetch = options.fetch ?? ((...args) => fetch(...args));
    this.#timeoutMs = options.timeoutMs ?? WOOVI_TIMEOUT_MS;
    this.#wait = options.wait ?? ((ms) => new Promise((done) => setTimeout(done, ms)));
    this.#now = options.now ?? Date.now;
  }

  /** `false` no sandbox da Woovi. */
  get live(): boolean {
    return this.#baseUrl !== WOOVI_SANDBOX_URL;
  }

  /** JSON da resposta; `null` em 404 quando `allow404`. */
  async #request(
    operation: string,
    method: Method,
    path: string,
    options: { body?: unknown; allow404?: boolean } = {},
  ): Promise<unknown> {
    for (let attempt = 0; ; attempt++) {
      let response: Response;
      try {
        response = await this.#fetch(`${this.#baseUrl}${path}`, {
          method,
          headers: {
            Authorization: this.#appId,
            Accept: 'application/json',
            'User-Agent': WOOVI_USER_AGENT,
            ...(options.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
          },
          ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
          signal: AbortSignal.timeout(this.#timeoutMs),
        });
      } catch (error) {
        // Tempo esgotado ou rede: a operação pode ter acontecido.
        throw new GatewayError('unknown', `Woovi sem resposta (${operation}).`, { cause: error });
      }
      const raw = await response.text().catch(() => '');
      if (isEdgeChallenge(response, raw)) {
        const pause = WOOVI_CHALLENGE_PAUSES_MS[attempt];
        if (pause !== undefined) {
          await this.#wait(pause);
          continue;
        }
        // O pedido não chegou à API. `unknown` mantém o lado seguro (repetir depois); tudo que o
        // Zapet cria na Woovi é idempotente pelo `correlationID`.
        const ray = (response.headers.get('cf-ray') ?? '-').replace(/[^\w-]/g, '').slice(0, 40);
        throw new GatewayError(
          'unknown',
          `Woovi: desafio da Cloudflare (${operation}); cf-ray ${ray}.`,
          { status: 403 },
        );
      }
      if (options.allow404 && response.status === 404) return null;
      if (!response.ok) {
        // O corpo pode trazer CPF, e-mail e telefone: só o motivo mascarado vai para o erro.
        const reason = safeReason(raw) ?? `corpo vazio; server: ${response.headers.get('server')}`;
        throw new GatewayError(kindForStatus(response.status), `Woovi (${operation}): ${reason}`, {
          status: response.status,
        });
      }
      if (!raw.trim()) return {};
      try {
        return JSON.parse(raw) as unknown;
      } catch {
        throw new GatewayError('unknown', `Woovi (${operation}): resposta não é JSON.`, {
          status: response.status,
        });
      }
    }
  }

  // --------------------------------------------------------------------------------------------
  // Cobrança avulsa (QR)
  // --------------------------------------------------------------------------------------------

  async createPixCharge(request: PixChargeRequest): Promise<PixCharge> {
    const checked = checkPixChargeRequest(request);
    const payer = checked.payer;
    const body = await this.#request(
      'criar cobrança',
      'POST',
      '/api/v1/charge?return_existing=true',
      {
        body: {
          correlationID: checked.correlationId,
          value: checked.amountCents,
          expiresIn: checked.expiresInSeconds,
          ...(payer
            ? {
                customer: {
                  name: payer.name,
                  email: payer.email,
                  taxID: payer.taxId,
                  phone: `55${payer.cellphone}`,
                },
              }
            : {}),
        },
      },
    );
    const charge = readPixCharge(body, this.live);
    if (!charge) throw new GatewayError('unknown', 'Woovi: cobrança fora do formato.');
    if (charge.amountCents !== checked.amountCents) {
      // `return_existing` devolveu a cobrança de antes: a chave foi usada com outro valor.
      throw new GatewayError('invalid_input', 'Chave já usada numa cobrança de outro valor.');
    }
    return charge;
  }

  async #chargeRefunds(correlationId: string): Promise<RawRefund[]> {
    const body = await this.#request(
      'listar reembolsos',
      'GET',
      `/api/v1/charge/${encodeURIComponent(correlationId)}/refund`,
      { allow404: true },
    );
    return body === null ? [] : readRefunds(body);
  }

  async #transactionRefunds(endToEndId: string): Promise<RawRefund[]> {
    const body = await this.#request(
      'listar reembolsos',
      'GET',
      `/api/v1/transaction/${encodeURIComponent(endToEndId)}/refund`,
      { allow404: true },
    );
    return body === null ? [] : readRefunds(body);
  }

  async #getPixCharge(correlationId: string): Promise<Loaded> {
    const body = await this.#request(
      'consultar cobrança',
      'GET',
      `/api/v1/charge/${encodeURIComponent(correlationId)}`,
    );
    const charge = readPixCharge(body, this.live);
    if (!charge) throw new GatewayError('unknown', 'Woovi: cobrança fora do formato.');
    if (!pixPaid(charge)) return { charge, refunds: [] };
    const refunds = await this.#chargeRefunds(correlationId);
    return { charge: withRefunds(charge, refunds), refunds };
  }

  async #getInstallment(globalId: string): Promise<Loaded> {
    const body = await this.#request(
      'consultar parcela',
      'GET',
      `/api/v1/installments/${encodeURIComponent(globalId)}`,
    );
    let installment = readInstallment(body, this.live);
    if (!installment) throw new GatewayError('unknown', 'Woovi: parcela fora do formato.');
    if (!installment.key && installment.mandateId) {
      // A parcela não trouxe o `correlationID`: a chave é a do mandato.
      const mandate = await this.getMandate(installment.mandateId);
      installment = { ...installment, key: mandate.key };
    }
    if (!pixPaid(installment) || !installment.endToEndId)
      return { charge: installment, refunds: [] };
    const refunds = await this.#transactionRefunds(installment.endToEndId);
    return { charge: withRefunds(installment, refunds), refunds };
  }

  /** A cobrança e as devoluções já pedidas para ela (só consultadas quando está paga). */
  #load(id: string): Promise<Loaded> {
    const ref = parsePixRef(id);
    return ref.type === 'charge' ? this.#getPixCharge(ref.id) : this.#getInstallment(ref.id);
  }

  async getCharge(id: string): Promise<PixCharge> {
    return (await this.#load(id)).charge;
  }

  async listCharges(options: ChargeListOptions = {}): Promise<ChargePage> {
    const skip = options.after ? Number(options.after) : 0;
    if (!Number.isSafeInteger(skip) || skip < 0) {
      throw new GatewayError('invalid_input', 'Cursor da listagem inválido.');
    }
    const query = new URLSearchParams({ skip: String(skip), limit: String(WOOVI_PAGE_SIZE) });
    // `since` é dia de Brasília: começa às 00h de Brasília (03h UTC).
    if (options.since) query.set('start', `${options.since}T03:00:00.000Z`);
    const body = asRecord(
      await this.#request('listar cobranças', 'GET', `/api/v1/charge?${query}`),
    );
    // Fora do formato, falha fechado: lista vazia faria a conciliação dar por não enviada uma
    // cobrança que saiu.
    if (!Array.isArray(body?.charges)) {
      throw new GatewayError('unknown', 'Listagem da Woovi fora do formato.');
    }
    const charges = body.charges
      .map((item) => readPixCharge(item, this.live))
      .filter((c): c is PixCharge => c !== null);
    const pageInfo = asRecord(body.pageInfo);
    const hasMore = pageInfo?.hasNextPage === true && body.charges.length > 0;
    return {
      charges,
      next: hasMore ? String(skip + body.charges.length) : null,
      // Sem `pageInfo` não há prova de fim: a busca fica incompleta (o lado seguro).
      last: pageInfo?.hasNextPage === false,
    };
  }

  async deleteCharge(id: string): Promise<void> {
    const ref = parsePixRef(id);
    if (ref.type !== 'charge') {
      throw new GatewayError('invalid_input', 'Só o QR avulso pode ser apagado.');
    }
    await this.#request(
      'apagar cobrança',
      'DELETE',
      `/api/v1/charge/${encodeURIComponent(ref.id)}`,
      {
        allow404: true,
      },
    );
  }

  // --------------------------------------------------------------------------------------------
  // Reembolso
  // --------------------------------------------------------------------------------------------

  async refundCharge(id: string, reason?: string): Promise<RefundReceipt> {
    const { charge, refunds } = await this.#load(id);
    // Reembolso total: um por cobrança, com `correlationID` fixo. Já pedido (ex.: tempo esgotado
    // antes) mas ainda fora do total: devolve o mesmo recibo, sem pedir de novo.
    const correlationId = `${refundBase(charge)}:refund`;
    const same = refunds.find((r) => r.correlationId === correlationId);
    if (same) return { ref: same.ref, status: same.status };
    if (charge.status === 'refunded') {
      throw new GatewayError('rejected', ALREADY_REFUNDED_MESSAGE, { status: 400 });
    }
    if (!pixPaid(charge)) throw new GatewayError('rejected', NOT_PAID_MESSAGE, { status: 400 });
    return this.#refund(charge, {
      amountCents: charge.amountCents - charge.refundedCents,
      correlationId,
      ...(reason ? { reason } : {}),
    });
  }

  async refundPix(request: PixRefundRequest): Promise<RefundReceipt> {
    const correlationId = correlationIdFor(request.key);
    const { charge, refunds } = await this.#load(request.chargeId);
    // Mesma chave: o reembolso já foi pedido. Devolve o mesmo recibo (idempotência).
    const same = refunds.find((r) => r.correlationId === correlationId);
    if (same) return { ref: same.ref, status: same.status };
    if (!pixPaid(charge)) {
      throw new GatewayError(
        'rejected',
        charge.status === 'refunded' ? ALREADY_REFUNDED_MESSAGE : NOT_PAID_MESSAGE,
        { status: 400 },
      );
    }
    checkRefundAmount(request.amountCents, charge.amountCents - refundedCents(refunds));
    return this.#refund(charge, {
      amountCents: request.amountCents,
      correlationId,
      ...(request.reason ? { reason: request.reason } : {}),
    });
  }

  async #refund(
    charge: PixCharge,
    refund: { amountCents: number; correlationId: string; reason?: string },
  ): Promise<RefundReceipt> {
    const ref = parsePixRef(charge.id);
    const comment = sanitizeText(refund.reason ?? 'Reembolso Zapet').slice(0, 140);
    let body: unknown;
    if (ref.type === 'charge') {
      body = await this.#request(
        'reembolsar cobrança',
        'POST',
        `/api/v1/charge/${encodeURIComponent(ref.id)}/refund`,
        { body: { correlationID: refund.correlationId, value: refund.amountCents, comment } },
      );
    } else {
      if (!charge.endToEndId) {
        throw new GatewayError('rejected', 'Parcela paga sem endToEndId.', { status: 400 });
      }
      // Reembolso de parcela do Pix Automático: o caminho que já funciona no Garimpo (D-123).
      body = await this.#request('reembolsar parcela', 'POST', '/api/v1/refund', {
        body: {
          transactionEndToEndId: charge.endToEndId,
          correlationID: refund.correlationId,
          value: refund.amountCents,
          comment,
        },
      });
    }
    const read = readRefund(body);
    // Assíncrono: a confirmação chega por webhook (`PIX_TRANSACTION_REFUND_SENT_CONFIRMED`).
    return read
      ? { ref: read.ref, status: read.status }
      : { ref: refund.correlationId, status: 'IN_PROCESSING' };
  }

  // --------------------------------------------------------------------------------------------
  // Pix Automático
  // --------------------------------------------------------------------------------------------

  #mandatePath(id: string): string {
    // Aceita a chave do Zapet no lugar do `globalID` (a Woovi aceita o `correlationID`).
    const woovi = parseChargeKey(id) ? correlationIdFor(id) : id;
    return `/api/v1/subscriptions/${encodeURIComponent(woovi)}`;
  }

  async #findMandate(id: string): Promise<Mandate | null> {
    const body = await this.#request('consultar mandato', 'GET', this.#mandatePath(id), {
      allow404: true,
    });
    if (body === null) return null;
    const mandate = readMandate(body, this.live);
    if (!mandate) throw new GatewayError('unknown', 'Woovi: mandato fora do formato.');
    return mandate;
  }

  async getMandate(id: string): Promise<Mandate> {
    const mandate = await this.#findMandate(id);
    if (!mandate) throw new GatewayError('rejected', 'Mandato não encontrado.', { status: 404 });
    return mandate;
  }

  async createMandate(request: MandateRequest): Promise<Mandate> {
    const checked = checkMandateRequest(request, this.#now());
    // Idempotência: a mesma chave devolve o mandato já criado (inclusive depois de um tempo
    // esgotado na criação).
    const existing = await this.#findMandate(checked.correlationId);
    if (existing) {
      if (existing.amountCents !== null && existing.amountCents !== checked.amountCents) {
        throw new GatewayError('invalid_input', 'Chave já usada num mandato de outro valor.');
      }
      return existing;
    }
    let body: unknown;
    try {
      body = await this.#request('criar mandato', 'POST', '/api/v1/subscriptions', {
        body: mandateBody(checked),
      });
    } catch (error) {
      const day = checked.journey === 'PAYMENT_ON_APPROVAL' ? dayAskedByWoovi(error) : null;
      if (day === null) throw error;
      body = await this.#request('criar mandato', 'POST', '/api/v1/subscriptions', {
        body: mandateBody({ ...checked, dayGenerateCharge: day }),
      });
    }
    const mandate = readMandate(body, this.live);
    if (!mandate) throw new GatewayError('unknown', 'Woovi: mandato fora do formato.');
    return mandate;
  }

  async cancelMandate(id: string): Promise<void> {
    const mandate = await this.#findMandate(id);
    if (!mandate || !mandateAlive(mandate.status)) return;
    try {
      await this.#request('cancelar mandato', 'PUT', `${this.#mandatePath(mandate.id)}/cancel`);
    } catch (error) {
      if (!(error instanceof GatewayError) || error.kind !== 'rejected') throw error;
      // Recusa: confere de novo. Já encerrado conta como feito; o só criado (sem autorização)
      // não cobra nada. O autorizado que não cancela ainda cobraria: sobe o erro.
      const after = await this.#findMandate(mandate.id);
      if (!after || !mandateAlive(after.status) || after.status === 'pending') return;
      throw error;
    }
  }

  async listInstallments(mandateId: string): Promise<PixCharge[]> {
    const mandate = await this.getMandate(mandateId);
    const installments: PixCharge[] = [];
    for (let page = 0; page < WOOVI_INSTALLMENT_PAGES; page++) {
      const query = new URLSearchParams({
        skip: String(page * WOOVI_PAGE_SIZE),
        limit: String(WOOVI_PAGE_SIZE),
      });
      const body = await this.#request(
        'listar parcelas',
        'GET',
        `${this.#mandatePath(mandate.id)}/installments?${query}`,
        { allow404: true },
      );
      if (body === null) break;
      const record = asRecord(body);
      const list: unknown[] = Array.isArray(record?.installments)
        ? record.installments
        : Array.isArray(body)
          ? body
          : [];
      for (const item of list) {
        const installment = readInstallment(item, this.live, {
          mandateId: mandate.id,
          key: mandate.key,
        });
        if (installment) installments.push(installment);
      }
      if (asRecord(record?.pageInfo)?.hasNextPage !== true || list.length === 0) break;
    }
    return installments;
  }

  // --------------------------------------------------------------------------------------------
  // Webhooks
  // --------------------------------------------------------------------------------------------

  verifyWebhook(request: WebhookRequest): Promise<WebhookVerification> {
    return verifyWooviWebhook(request, {
      publicKey: this.#webhookPublicKey,
      keyList: this.#webhookKeyList ? { baseUrl: this.#baseUrl, fetch: this.#fetch } : undefined,
      now: this.#now(),
    });
  }

  parseWebhook(rawBody: string): WebhookEvent | null {
    return parseWooviWebhook(rawBody, this.live);
  }
}

/** Base do `correlationID` do reembolso total: o da cobrança, ou o do mandato + a parcela. */
function refundBase(charge: PixCharge): string {
  const ref = parsePixRef(charge.id);
  if (ref.type === 'charge') return ref.id;
  const mandate = charge.key ? correlationIdFor(charge.key) : 'zapet-parcela';
  return `${mandate}:${ref.id.slice(-24)}`;
}

/** Variáveis do Worker que o adapter lê. Os valores vivem só nos secrets da Cloudflare (D-110). */
export interface WooviEnv {
  readonly WOOVI_APP_ID?: string | undefined;
  readonly WOOVI_WEBHOOK_PUBLIC_KEY?: string | undefined;
  /** Opcional; padrão `https://api.woovi.com`. */
  readonly WOOVI_API_URL?: string | undefined;
}

/** Adapter a partir do ambiente. Sem `WOOVI_APP_ID`, lança `not_configured`. */
export function wooviFromEnv(env: WooviEnv): WooviGateway {
  const appId = env.WOOVI_APP_ID?.trim();
  if (!appId) throw new GatewayError('not_configured', 'WOOVI_APP_ID não configurada.');
  return new WooviGateway({
    appId,
    webhookPublicKey: env.WOOVI_WEBHOOK_PUBLIC_KEY,
    baseUrl: env.WOOVI_API_URL,
  });
}
