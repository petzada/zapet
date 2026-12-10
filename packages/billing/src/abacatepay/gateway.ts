// Adapter do AbacatePay (cartão, checkout transparente, API v2 por `fetch`). Portado de
// `garimpo/shared/pagamento/abacatepay/cliente.ts` (D-127). Referência: fornecedores/abacatepay.md.
//
// - `POST /customers/create` e `GET /customers/get`: o titular fica no gateway; o Zapet guarda o
//   `cust_...`.
// - `POST /transparents/create` com `method: CARD`: com `token` (`ctok_`, cliente presente, 3DS)
//   ou `cardToken` (sem cliente presente). O AbacatePay ignora `description` e `externalId` no
//   cartão: a chave do Zapet vai em `metadata.zapet_cobranca` (D-126).
// - `GET /transparents/get`: a cobrança completa, com `cardToken`.
// - `GET /transparents/list?method=CARD`: conciliação. Cursor `after`, até 100 por página, da
//   mais nova para a mais antiga, filtro `startDate` (Brasília). Não filtra por `metadata`.
// - `POST /transparents/refund`: reembolso total.
//
// A chave (`abc_dev_...` ou `abc_prod_...`) define o ambiente. Nunca registrar o corpo das
// respostas: trazem CPF, e-mail e o `cardToken`.
import { GatewayError, kindForStatus } from '../errors.js';
import { keyFromMetadata, metadataFor } from '../key.js';
import { normalizePayer, sanitizeText } from '../payer.js';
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
} from '../types.js';
import { parseAbacatePayWebhook, verifyAbacatePayWebhook } from './webhook.js';

export const ABACATEPAY_BASE_URL = 'https://api.abacatepay.com/v2';
/** Script da tokenização no navegador (checkout transparente). */
export const ABACATEPAY_JS_URL = 'https://abacatepay.com/abacatepay.js';
/** Sem resposta neste tempo: resultado desconhecido (não é recusa). */
export const ABACATEPAY_TIMEOUT_MS = 25_000;
/** Itens por página na listagem (o máximo da API). */
export const ABACATEPAY_PAGE_SIZE = 100;
/** Mínimo de uma cobrança no cartão (R$ 1,00). */
export const MIN_CHARGE_CENTS = 100;

/** Status do AbacatePay -> status do Zapet. Desconhecido vira `pending` (nunca dá acesso). */
const STATUS: Record<string, ChargeStatus> = {
  PENDING: 'pending',
  APPROVED: 'approved',
  PAID: 'paid',
  FAILED: 'failed',
  EXPIRED: 'failed',
  CANCELLED: 'failed',
  REFUNDED: 'refunded',
  UNDER_DISPUTE: 'disputed',
};

interface RawCharge {
  id: string;
  amount: number;
  status: string;
  devMode?: boolean | null;
  cardToken?: string | null;
  brand?: string | null;
  lastFour?: string | null;
  installmentCount?: number | null;
  metadata?: unknown;
  createdAt?: string | null;
}

interface RawCustomer {
  id: string;
  name?: string | null;
  email?: string | null;
  taxId?: string | null;
  cellphone?: string | null;
}

interface Envelope<T> {
  data: T | null;
  success?: boolean;
  error: string | null;
  pagination?: { hasMore?: boolean; next?: string | null } | null;
}

/** `createdAt` em ms, só com fuso explícito (sem fuso, o Worker leria como UTC e erraria 3 h). */
export function parseCreatedAt(value: string | null | undefined): number | null {
  if (!value || !/([zZ]|[+-]\d\d:?\d\d)$/.test(value)) return null;
  const instant = Date.parse(value);
  return Number.isFinite(instant) ? instant : null;
}

export function toCharge(raw: RawCharge): Charge {
  return {
    id: raw.id,
    method: 'card',
    amountCents: raw.amount,
    status: STATUS[raw.status] ?? 'pending',
    key: keyFromMetadata(raw.metadata),
    cardToken: raw.cardToken ?? null,
    brand: raw.brand ?? null,
    lastFour: raw.lastFour ?? null,
    installments: raw.installmentCount ?? 1,
    createdAt: parseCreatedAt(raw.createdAt),
    live: raw.devMode !== true,
  };
}

function toCustomer(raw: RawCustomer): Customer {
  return {
    ref: raw.id,
    name: raw.name ?? '',
    email: raw.email ?? '',
    taxId: raw.taxId ?? '',
    cellphone: raw.cellphone ?? '',
  };
}

export interface AbacatePayOptions {
  /** `ABACATEPAY_API_KEY` (`abc_dev_...` ou `abc_prod_...`, API v2). */
  readonly apiKey: string;
  /** `ABACATEPAY_WEBHOOK_SECRET`. Sem ele, todo webhook é recusado (falha fechada). */
  readonly webhookSecret?: string | undefined;
  readonly baseUrl?: string;
  readonly fetch?: typeof fetch;
  readonly timeoutMs?: number;
}

export class AbacatePayGateway implements BillingGateway {
  readonly id = 'abacatepay' as const;
  readonly #apiKey: string;
  readonly #webhookSecret: string | undefined;
  readonly #baseUrl: string;
  readonly #fetch: typeof fetch;
  readonly #timeoutMs: number;

  constructor(options: AbacatePayOptions) {
    const apiKey = options.apiKey.trim();
    if (!apiKey) throw new GatewayError('not_configured', 'Chave do AbacatePay ausente.');
    this.#apiKey = apiKey;
    this.#webhookSecret = options.webhookSecret;
    this.#baseUrl = options.baseUrl ?? ABACATEPAY_BASE_URL;
    this.#fetch = options.fetch ?? ((...args) => fetch(...args));
    this.#timeoutMs = options.timeoutMs ?? ABACATEPAY_TIMEOUT_MS;
  }

  /** Chave de teste do AbacatePay (`abc_dev_`): cobranças simuladas. */
  get testMode(): boolean {
    return this.#apiKey.startsWith('abc_dev_');
  }

  async #request<T>(
    method: 'GET' | 'POST',
    path: string,
    options: { query?: Record<string, string>; body?: unknown } = {},
  ): Promise<Envelope<T> & { data: T }> {
    const url = new URL(`${this.#baseUrl}${path}`);
    for (const [k, v] of Object.entries(options.query ?? {})) url.searchParams.set(k, v);
    let response: Response;
    try {
      response = await this.#fetch(url, {
        method,
        headers: {
          Authorization: `Bearer ${this.#apiKey}`,
          Accept: 'application/json',
          ...(options.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        },
        ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
        signal: AbortSignal.timeout(this.#timeoutMs),
      });
    } catch (error) {
      // Tempo esgotado ou rede: a cobrança pode ter saído.
      throw new GatewayError('unknown', 'AbacatePay sem resposta.', { cause: error });
    }
    let envelope: Envelope<T> | null = null;
    try {
      envelope = (await response.json()) as Envelope<T>;
    } catch {
      envelope = null;
    }
    if (!response.ok) {
      // A mensagem de erro do AbacatePay não traz dado do titular (ex.: "Card token not found").
      const message = envelope?.error ?? `AbacatePay respondeu ${response.status}.`;
      throw new GatewayError(kindForStatus(response.status), message, { status: response.status });
    }
    if (!envelope || envelope.error || envelope.data == null) {
      // 2xx fora do formato: não dá para afirmar que nada aconteceu.
      throw new GatewayError(
        'unknown',
        envelope?.error ?? 'Resposta do AbacatePay fora do formato.',
        {
          status: response.status,
        },
      );
    }
    return envelope as Envelope<T> & { data: T };
  }

  async saveCustomer(payer: Payer): Promise<Customer> {
    const p = normalizePayer(payer);
    const { data } = await this.#request<RawCustomer>('POST', '/customers/create', {
      body: { email: p.email, name: p.name, taxId: p.taxId, cellphone: p.cellphone },
    });
    return toCustomer(data);
  }

  async getCustomer(ref: string): Promise<Customer> {
    const { data } = await this.#request<RawCustomer>('GET', '/customers/get', {
      query: { id: ref },
    });
    return toCustomer(data);
  }

  async chargeCard(request: ChargeRequest): Promise<Charge> {
    const metadata = metadataFor(request.key);
    if (!Number.isInteger(request.amountCents) || request.amountCents < MIN_CHARGE_CENTS) {
      throw new GatewayError('invalid_input', 'Valor abaixo de R$ 1,00 ou não inteiro.');
    }
    const installments = request.installments ?? 1;
    if (!Number.isInteger(installments) || installments < 1 || installments > 12) {
      throw new GatewayError('invalid_input', 'Parcelas fora de 1 a 12.');
    }
    const source = request.source;
    const token = 'token' in source ? source.token.trim() : '';
    const cardToken = 'cardToken' in source ? source.cardToken.trim() : '';
    if (Boolean(token) === Boolean(cardToken)) {
      throw new GatewayError('invalid_input', 'Informe token ou cardToken (exatamente um).');
    }
    const payer = normalizePayer(request.payer);
    const { data } = await this.#request<RawCharge>('POST', '/transparents/create', {
      body: {
        method: 'CARD',
        data: {
          amount: request.amountCents,
          ...(installments > 1 ? { installmentCount: installments } : {}),
          ...(token ? { token } : { cardToken }),
          customer: payer,
          metadata,
        },
      },
    });
    return toCharge(data);
  }

  async getCharge(id: string): Promise<Charge> {
    const { data } = await this.#request<RawCharge>('GET', '/transparents/get', { query: { id } });
    return toCharge(data);
  }

  async listCharges(options: ChargeListOptions = {}): Promise<ChargePage> {
    const envelope = await this.#request<RawCharge[]>('GET', '/transparents/list', {
      query: {
        method: 'CARD',
        limit: String(ABACATEPAY_PAGE_SIZE),
        ...(options.after ? { after: options.after } : {}),
        ...(options.since ? { startDate: options.since } : {}),
      },
    });
    // Fora do formato, falha fechado: lista vazia faria a conciliação dar por não enviada uma
    // cobrança que saiu.
    if (!Array.isArray(envelope.data)) {
      throw new GatewayError('unknown', 'Listagem do AbacatePay fora do formato.');
    }
    const pagination = envelope.pagination;
    return {
      charges: envelope.data.map(toCharge),
      next: pagination?.hasMore && pagination.next ? pagination.next : null,
      // Sem `pagination` não há prova de fim: a busca fica incompleta (o lado seguro).
      last: pagination?.hasMore === false,
    };
  }

  async refundCharge(id: string, reason?: string): Promise<RefundReceipt> {
    const { data } = await this.#request<{ id: string; status: string }>(
      'POST',
      '/transparents/refund',
      { body: { id, ...(reason ? { reason: sanitizeText(reason).slice(0, 500) } : {}) } },
    );
    return { ref: data.id, status: data.status };
  }

  verifyWebhook(request: WebhookRequest): Promise<WebhookVerification> {
    return verifyAbacatePayWebhook(request, this.#webhookSecret);
  }

  parseWebhook(rawBody: string): WebhookEvent | null {
    return parseAbacatePayWebhook(rawBody);
  }
}

/** Variáveis do Worker que o adapter lê. Os valores vivem só nos secrets da Cloudflare (D-110). */
export interface AbacatePayEnv {
  readonly ABACATEPAY_API_KEY?: string | undefined;
  readonly ABACATEPAY_WEBHOOK_SECRET?: string | undefined;
}

/** Adapter a partir do ambiente. Sem `ABACATEPAY_API_KEY`, lança `not_configured`. */
export function abacatePayFromEnv(env: AbacatePayEnv): AbacatePayGateway {
  const apiKey = env.ABACATEPAY_API_KEY?.trim();
  if (!apiKey) throw new GatewayError('not_configured', 'ABACATEPAY_API_KEY não configurada.');
  return new AbacatePayGateway({ apiKey, webhookSecret: env.ABACATEPAY_WEBHOOK_SECRET });
}

export interface TokenizationConfig {
  readonly scriptUrl: string;
  /** Chave pública `pk_...` do `abacatepay.js` (não é segredo). */
  readonly publicKey: string;
  /** Igual ao valor da cobrança que vai usar o `ctok_` (o AbacatePay confere). */
  readonly amountCents: number;
}

/**
 * Configuração do `abacatepay.js` para o checkout (F4-03). O `ctok_` vale 60 s e uma vez só, e
 * o `amount` da tokenização precisa ser igual ao da cobrança: no início do trial, R$ 1,00.
 */
export function tokenizationConfig(publicKey: string, amountCents: number): TokenizationConfig {
  if (!publicKey.startsWith('pk_')) {
    throw new GatewayError('not_configured', 'Chave pública do abacatepay.js inválida.');
  }
  if (!Number.isInteger(amountCents) || amountCents < MIN_CHARGE_CENTS) {
    throw new GatewayError('invalid_input', 'Valor da tokenização abaixo de R$ 1,00.');
  }
  return { scriptUrl: ABACATEPAY_JS_URL, publicKey, amountCents };
}
