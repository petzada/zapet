// Erros do SDK. Toda resposta de erro da API é problem+json (D-21, D-93.3); aqui ela vira
// `ZapetApiError` com os mesmos campos, para o `code` guiar o tratamento no seu código.
import type { ErrorCode, Problem } from './generated/openapi.js';

/** Base de todo erro lançado pelo SDK. */
export class ZapetError extends Error {
  override name = 'ZapetError';
}

/** A API respondeu com erro (4xx/5xx). Os campos vêm do problem+json. */
export class ZapetApiError extends ZapetError {
  override name = 'ZapetApiError';
  /** Status HTTP da resposta. */
  readonly status: number;
  /**
   * `code` do catálogo (D-93.3). `null` só quando a resposta não veio em problem+json
   * (ex.: um proxy no caminho respondeu HTML).
   */
  readonly code: ErrorCode | null;
  readonly title: string | null;
  readonly detail: string | null;
  /** Próximo passo concreto para resolver, em português. */
  readonly hint: string | null;
  /** Id da requisição, para buscar no suporte. */
  readonly requestId: string | null;
  /** Segundos até poder repetir (429 e 503). */
  readonly retryAfter: number | null;
  /** Corpo problem+json completo, como veio da API. */
  readonly problem: Problem | null;
  /** `Idempotency-Key` usada, quando houve: repita com ela para não duplicar. */
  readonly idempotencyKey: string | null;
  readonly headers: Headers;

  constructor(init: {
    status: number;
    problem: Problem | null;
    headers: Headers;
    retryAfter: number | null;
    idempotencyKey: string | null;
  }) {
    const { problem } = init;
    const summary = problem
      ? `${problem.title}: ${problem.detail}${problem.hint ? ` (${problem.hint})` : ''}`
      : `A API respondeu ${init.status} sem problem+json.`;
    super(summary);
    this.status = init.status;
    this.problem = problem;
    this.code = problem?.code ?? null;
    this.title = problem?.title ?? null;
    this.detail = problem?.detail ?? null;
    this.hint = problem?.hint ?? null;
    this.requestId = problem?.request_id ?? null;
    this.retryAfter = init.retryAfter;
    this.idempotencyKey = init.idempotencyKey;
    this.headers = init.headers;
  }
}

/**
 * A requisição não teve resposta (rede caiu ou passou do tempo). O estado é desconhecido
 * (D-93.4): repita com a mesma `idempotencyKey` para não enviar duas vezes.
 */
export class ZapetConnectionError extends ZapetError {
  override name = 'ZapetConnectionError';
  readonly timedOut: boolean;
  readonly idempotencyKey: string | null;

  constructor(
    message: string,
    init: { cause: unknown; timedOut: boolean; idempotencyKey: string | null },
  ) {
    super(message, { cause: init.cause });
    this.timedOut = init.timedOut;
    this.idempotencyKey = init.idempotencyKey;
  }
}

/** Motivo da recusa de um webhook em `zapet.webhooks.verify`. */
export type WebhookVerificationReason =
  | 'missing_secret'
  | 'missing_signature'
  | 'invalid_signature'
  | 'timestamp_out_of_tolerance'
  | 'invalid_payload';

/** O webhook não passou na verificação: responda 400 e não confie no corpo. */
export class ZapetWebhookVerificationError extends ZapetError {
  override name = 'ZapetWebhookVerificationError';
  readonly reason: WebhookVerificationReason;

  constructor(reason: WebhookVerificationReason, message: string) {
    super(message);
    this.reason = reason;
  }
}
