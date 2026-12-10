// Interface de envio (D-96): o resto do Zapet fala com `EmailSender`, nunca com o fornecedor.
// Adapters: `MillionSendSender` (produção) e `FakeEmailSender` (CI e testes, D-109).
// Como a API do MillionSend é compatível com a do Resend, o plano B é o mesmo adapter com outra
// base e outra chave.

export interface OutgoingEmail {
  readonly from: string;
  readonly to: string;
  readonly subject: string;
  readonly html: string;
  readonly text: string;
  readonly replyTo?: string;
  /** Mesma chave e mesmo conteúdo: o fornecedor não manda de novo. */
  readonly idempotencyKey?: string;
  /** Marcações para achar o envio no painel do fornecedor (sem dado pessoal). */
  readonly tags?: readonly { readonly name: string; readonly value: string }[];
}

export interface SentEmail {
  /** Id do envio no fornecedor. */
  readonly id: string;
}

export interface EmailSender {
  send(email: OutgoingEmail): Promise<SentEmail>;
}

/**
 * - `invalid`: o pedido foi recusado (422, 400, 415) ou barrado aqui. Repetir não adianta.
 * - `suppressed`: todos os destinatários estão na lista de supressão (bounce ou reclamação).
 * - `unauthorized`: chave errada, revogada ou sem permissão para o domínio (401, 403).
 * - `conflict`: mesma chave de idempotência com outro conteúdo (409).
 * - `rate_limited`: limite de taxa ou de quota (429); `retryAfterSeconds` diz quando repetir.
 * - `unavailable`: 5xx, rede ou tempo esgotado. Pode ter saído: repita com a mesma chave.
 * - `not_configured`: falta chave ou remetente. Falha fechada.
 */
export type EmailErrorKind =
  | 'invalid'
  | 'suppressed'
  | 'unauthorized'
  | 'conflict'
  | 'rate_limited'
  | 'unavailable'
  | 'not_configured';

export class EmailError extends Error {
  override readonly name = 'EmailError';
  readonly kind: EmailErrorKind;
  readonly status: number | null;
  readonly retryAfterSeconds: number | null;

  constructor(
    kind: EmailErrorKind,
    message: string,
    options: { status?: number; retryAfterSeconds?: number; cause?: unknown } = {},
  ) {
    super(
      message.slice(0, 300),
      options.cause === undefined ? undefined : { cause: options.cause },
    );
    this.kind = kind;
    this.status = options.status ?? null;
    this.retryAfterSeconds = options.retryAfterSeconds ?? null;
  }
}

export function isEmailError(value: unknown): value is EmailError {
  return value instanceof EmailError;
}

/** Vale repetir (com a mesma chave de idempotência)? */
export function isRetryable(error: unknown): boolean {
  return isEmailError(error) && (error.kind === 'unavailable' || error.kind === 'rate_limited');
}

const ADDRESS = /^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/;

/** Um destinatário só, endereço simples. */
export function isEmailAddress(value: string): boolean {
  return ADDRESS.test(value.trim());
}

/** Limites da API (fornecedores/millionsend.md §2). Lança `EmailError('invalid')`. */
export function checkOutgoing(email: OutgoingEmail): void {
  if (!isEmailAddress(email.to)) throw new EmailError('invalid', 'destinatário inválido');
  const subject = email.subject.trim();
  if (subject.length < 1 || subject.length > 998) {
    throw new EmailError('invalid', 'assunto precisa ter de 1 a 998 caracteres');
  }
  if (/[\r\n]/.test(email.subject)) throw new EmailError('invalid', 'assunto com quebra de linha');
  if (!email.html && !email.text) throw new EmailError('invalid', 'e-mail sem corpo');
  for (const tag of email.tags ?? []) {
    if (!/^[A-Za-z0-9_-]{1,256}$/.test(tag.name) || !/^[A-Za-z0-9_-]{1,256}$/.test(tag.value)) {
      throw new EmailError('invalid', 'tag só aceita letras, números, _ e -');
    }
    if (tag.name.startsWith('millionsend_')) {
      throw new EmailError('invalid', 'tag com prefixo reservado');
    }
  }
}
