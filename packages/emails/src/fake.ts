// Envio falso para o CI e os testes (D-109): guarda as mensagens em memória, respeita a chave de
// idempotência como o MillionSend e deixa programar falhas.

import {
  checkOutgoing,
  EmailError,
  type EmailSender,
  type OutgoingEmail,
  type SentEmail,
} from './sender.js';

export interface FakeSentEmail extends OutgoingEmail {
  readonly id: string;
}

export class FakeEmailSender implements EmailSender {
  /** Mensagens aceitas, na ordem. */
  readonly outbox: FakeSentEmail[] = [];
  /** Endereços na lista de supressão (bounce ou reclamação). */
  readonly suppressed = new Set<string>();
  readonly #byKey = new Map<string, { id: string; fingerprint: string }>();
  readonly #failures: EmailError[] = [];
  #next = 1;

  /** A próxima chamada a `send` falha com este erro (uma vez cada, em ordem). */
  failNext(error: EmailError): void {
    this.#failures.push(error);
  }

  /** Última mensagem para este endereço. */
  last(to: string): FakeSentEmail | undefined {
    return this.outbox.findLast((m) => m.to === to);
  }

  async send(email: OutgoingEmail): Promise<SentEmail> {
    checkOutgoing(email);
    const failure = this.#failures.shift();
    if (failure) throw failure;
    if (this.suppressed.has(email.to.trim().toLowerCase())) {
      throw new EmailError('suppressed', 'fake: destinatário suprimido', { status: 422 });
    }
    const fingerprint = JSON.stringify([
      email.from,
      email.to,
      email.subject,
      email.html,
      email.text,
    ]);
    if (email.idempotencyKey) {
      const seen = this.#byKey.get(email.idempotencyKey);
      if (seen) {
        if (seen.fingerprint !== fingerprint) {
          throw new EmailError('conflict', 'fake: chave de idempotência com outro conteúdo', {
            status: 409,
          });
        }
        return { id: seen.id };
      }
    }
    const id = `fake_${this.#next++}`;
    if (email.idempotencyKey) this.#byKey.set(email.idempotencyKey, { id, fingerprint });
    this.outbox.push({ ...email, id });
    return { id };
  }
}
