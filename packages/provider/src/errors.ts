// Erros do provider. O `code` sai do catálogo fechado de `@zapet/contracts` (PLANO.md §1.2,
// regra 4), então a API transforma um `ProviderError` em problem+json sem tradução extra.
// A mensagem é interna (log e Sentry): nunca leva conteúdo de mensagem (D-40) nem
// payload ou texto do fornecedor (D-02).
import type { ErrorCode } from '@zapet/contracts';

/** Subconjunto do catálogo que um provider pode devolver. */
export type ProviderErrorCode = Extract<
  ErrorCode,
  | 'not_found'
  | 'instance_disconnected'
  | 'invalid_phone'
  | 'validation_failed'
  | 'rate_limited'
  | 'provider_unavailable'
>;

export const PROVIDER_ERROR_CODES: readonly ProviderErrorCode[] = [
  'not_found',
  'instance_disconnected',
  'invalid_phone',
  'validation_failed',
  'rate_limited',
  'provider_unavailable',
];

export interface ProviderErrorOptions {
  /** Segundos até poder tentar de novo (`rate_limited` e `provider_unavailable`). */
  readonly retryAfter?: number;
  readonly cause?: unknown;
}

export class ProviderError extends Error {
  override readonly name = 'ProviderError';
  readonly code: ProviderErrorCode;
  readonly retryAfter: number | undefined;

  constructor(code: ProviderErrorCode, message: string, options: ProviderErrorOptions = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.code = code;
    this.retryAfter = options.retryAfter;
  }
}

export function isProviderError(value: unknown): value is ProviderError {
  return value instanceof ProviderError;
}
