// Erros do gateway. A mensagem é interna (log e Sentry) e nunca carrega dado do titular nem
// corpo de resposta: as mensagens do AbacatePay são curtas e genéricas ("Card token not found").

/**
 * - `rejected`: o gateway respondeu com recusa (4xx exceto 408 e 429). Nada foi feito.
 * - `invalid_input`: o pedido foi barrado aqui, antes de sair. Nada foi feito.
 * - `unknown`: sem resposta conclusiva (tempo esgotado, rede, 408, 429, 5xx, envelope fora do
 *   formato). A cobrança pode ter saído: concilie antes de repetir.
 * - `not_configured`: falta chave ou segredo. Falha fechada.
 */
export type GatewayErrorKind = 'rejected' | 'invalid_input' | 'unknown' | 'not_configured';

export interface GatewayErrorOptions {
  readonly status?: number;
  readonly cause?: unknown;
}

export class GatewayError extends Error {
  override readonly name = 'GatewayError';
  readonly kind: GatewayErrorKind;
  /** Status HTTP da resposta, quando houve resposta. */
  readonly status: number | null;

  constructor(kind: GatewayErrorKind, message: string, options: GatewayErrorOptions = {}) {
    super(
      message.slice(0, 300),
      options.cause === undefined ? undefined : { cause: options.cause },
    );
    this.kind = kind;
    this.status = options.status ?? null;
  }
}

export function isGatewayError(value: unknown): value is GatewayError {
  return value instanceof GatewayError;
}

/** Certeza de que nada foi cobrado nem alterado no gateway. */
export function isDefinitive(error: unknown): boolean {
  return isGatewayError(error) && (error.kind === 'rejected' || error.kind === 'invalid_input');
}

/** Classifica um status HTTP de erro: recusa definitiva ou resultado desconhecido. */
export function kindForStatus(status: number): GatewayErrorKind {
  return status >= 400 && status < 500 && status !== 408 && status !== 429 ? 'rejected' : 'unknown';
}

/** O gateway diz que a cobrança já foi devolvida: para o Zapet, o reembolso está feito. */
export function isAlreadyRefunded(error: unknown): boolean {
  return isGatewayError(error) && /j[aá] foi reembolsad|already refunded/i.test(error.message);
}

/** Venda no cartão já liquidada: só volta por Pix do saldo, feito pelo fundador (D-115). */
export function isSettled(error: unknown): boolean {
  return isGatewayError(error) && error.kind === 'rejected' && /liquida/i.test(error.message);
}
