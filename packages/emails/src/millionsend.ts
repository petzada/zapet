// Adapter do MillionSend (D-96), HTTP direto por `fetch` (roda no Worker; o SDK oficial diz
// "Node 18+"). Referência: fornecedores/millionsend.md.
//
// - `POST /emails` com `Authorization: Bearer ms_…` e `Content-Type: application/json`.
// - `Idempotency-Key`: mesma chave e mesmo conteúdo devolvem a resposta original; outro conteúdo, 409.
// - Resposta 200: `{ id }` (às vezes com `warning` do limite de domínio novo: o e-mail sai depois).
// - Erros no formato do Resend: `{ statusCode, name, message }`. 429 sempre traz `Retry-After`.
// - `template` não existe no transacional: o HTML sai pronto daqui.
//
// Nunca registrar corpo de pedido nem de resposta: o pedido tem o e-mail do cliente e, no link
// mágico, uma credencial. Os erros carregam só status e o `name` do fornecedor.

import type { EmailEnv } from './config.js';
import {
  checkOutgoing,
  EmailError,
  type EmailErrorKind,
  type EmailSender,
  type OutgoingEmail,
  type SentEmail,
} from './sender.js';

export const MILLIONSEND_BASE_URL = 'https://api.millionsend.com';
/** Sem resposta neste tempo: resultado desconhecido (`unavailable`). */
export const MILLIONSEND_TIMEOUT_MS = 15_000;

export interface MillionSendOptions {
  readonly apiKey: string;
  readonly baseUrl?: string | undefined;
  readonly fetch?: typeof fetch;
  readonly timeoutMs?: number;
}

/** Tipo do erro a partir do status HTTP (e do `name` do corpo). */
export function kindFor(status: number, name: string | null): EmailErrorKind {
  if (status === 422 && name === 'all_recipients_suppressed') return 'suppressed';
  if (status === 401 || status === 403) return 'unauthorized';
  if (status === 409) return 'conflict';
  if (status === 429) return 'rate_limited';
  if (status === 408 || status >= 500) return 'unavailable';
  return 'invalid';
}

/** Só o `name` do erro (ex.: `validation_error`): curto e sem dado pessoal. */
export function errorName(raw: string): string | null {
  try {
    const body = JSON.parse(raw) as unknown;
    if (body && typeof body === 'object') {
      const record = body as Record<string, unknown>;
      const name = record.name ?? record.code;
      if (typeof name === 'string' && /^[a-z0-9_.-]{1,64}$/i.test(name)) return name;
      // `all_recipients_suppressed` às vezes vem só na mensagem.
      if (typeof record.message === 'string' && /all_recipients_suppressed/.test(record.message)) {
        return 'all_recipients_suppressed';
      }
    }
  } catch {
    // Corpo que não é JSON (proxy, página de erro): fica sem nome.
  }
  return null;
}

/** Segundos do `Retry-After` (número ou data HTTP). */
export function retryAfter(response: Response): number | undefined {
  const raw = response.headers.get('retry-after');
  if (!raw) return undefined;
  const seconds = Number(raw);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.ceil(seconds);
  const at = Date.parse(raw);
  return Number.isNaN(at) ? undefined : Math.max(0, Math.ceil((at - Date.now()) / 1000));
}

export class MillionSendSender implements EmailSender {
  readonly #apiKey: string;
  readonly #baseUrl: string;
  readonly #fetch: typeof fetch;
  readonly #timeoutMs: number;

  constructor(options: MillionSendOptions) {
    const key = options.apiKey.trim();
    if (!key) throw new EmailError('not_configured', 'MILLIONSEND_API_KEY ausente');
    this.#apiKey = key;
    this.#baseUrl = (options.baseUrl?.trim() || MILLIONSEND_BASE_URL).replace(/\/+$/, '');
    this.#fetch = options.fetch ?? ((input, init) => fetch(input, init));
    this.#timeoutMs = options.timeoutMs ?? MILLIONSEND_TIMEOUT_MS;
  }

  async send(email: OutgoingEmail): Promise<SentEmail> {
    checkOutgoing(email);
    const body: Record<string, unknown> = {
      from: email.from,
      to: email.to.trim(),
      subject: email.subject,
      html: email.html,
      text: email.text,
    };
    if (email.replyTo) body.reply_to = email.replyTo;
    if (email.tags?.length) body.tags = email.tags;

    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.#apiKey}`,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    };
    if (email.idempotencyKey) headers['Idempotency-Key'] = email.idempotencyKey;

    let response: Response;
    try {
      response = await this.#fetch(`${this.#baseUrl}/emails`, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(this.#timeoutMs),
      });
    } catch (cause) {
      const timeout = cause instanceof Error && cause.name === 'TimeoutError';
      throw new EmailError(
        'unavailable',
        timeout ? 'MillionSend: tempo esgotado' : 'MillionSend: falha de rede',
        { cause },
      );
    }

    const raw = await response.text().catch(() => '');
    if (!response.ok) {
      const name = errorName(raw);
      const after = retryAfter(response);
      throw new EmailError(
        kindFor(response.status, name),
        `MillionSend: HTTP ${response.status}${name ? ` ${name}` : ''}`,
        { status: response.status, ...(after === undefined ? {} : { retryAfterSeconds: after }) },
      );
    }

    let id: unknown;
    try {
      id = (JSON.parse(raw) as { id?: unknown }).id;
    } catch {
      id = undefined;
    }
    if (typeof id !== 'string' || !id) {
      // Respondeu 2xx sem id: o envio pode ter saído. Quem repetir usa a mesma chave.
      throw new EmailError('unavailable', 'MillionSend: resposta sem id', {
        status: response.status,
      });
    }
    return { id };
  }
}

/** Adapter a partir do ambiente, ou `null` sem `MILLIONSEND_API_KEY` (falha fechada em quem chama). */
export function millionSendFromEnv(
  env: EmailEnv,
  options: { fetch?: typeof fetch } = {},
): MillionSendSender | null {
  const apiKey = env.MILLIONSEND_API_KEY?.trim();
  if (!apiKey) return null;
  return new MillionSendSender({
    apiKey,
    baseUrl: env.MILLIONSEND_API_URL,
    ...(options.fetch ? { fetch: options.fetch } : {}),
  });
}
