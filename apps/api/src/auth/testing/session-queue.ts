// Só para testes (Node): fila da sessão única do PGlite quando várias conexões dividem o socket.
//
// O PGlite tem uma sessão só. O `PGLiteSocketServer` (0.3.3) põe as mensagens de todas as
// conexões numa fila e só reserva a sessão para uma conexão quando ela está DENTRO de uma
// transação. Fora disso, as mensagens do protocolo estendido de duas conexões se intercalam
// (Parse/Bind da conexão A, Bind da conexão B, Execute da A...): o portal sem nome é um só na
// sessão, então o Bind ou o Sync de uma derruba o da outra e o Execute volta com
// `34000 portal "" does not exist`. No Postgres de verdade (Hyperdrive) cada conexão tem a sua
// sessão e isso não acontece; nos testes, duas requisições ao mesmo tempo viravam um 500 aleatório.
//
// Esta fila faz o mesmo que a da biblioteca e reserva a sessão também durante um lote do protocolo
// estendido: da primeira mensagem (Parse, Bind, Describe, Execute, Close, Flush) até o Sync.
import type { PGlite } from '@electric-sql/pglite';

interface Pending {
  readonly handlerId: number;
  readonly message: Uint8Array;
  readonly onData: (data: Uint8Array) => void;
  readonly resolve: (bytes: number) => void;
  readonly reject: (error: unknown) => void;
}

/** Mensagens do protocolo estendido que abrem (ou continuam) um lote que só o Sync fecha. */
const BATCH_MESSAGES = new Set(['P', 'B', 'D', 'E', 'C', 'H'].map((c) => c.charCodeAt(0)));

/** Mesma interface que o `PGLiteSocketHandler` usa da fila da biblioteca. */
export class SessionQueue {
  readonly #pg: PGlite;
  #queue: Pending[] = [];
  #processing = false;
  /** Conexão que mandou a última mensagem (dona da sessão enquanto houver lote ou transação). */
  #owner: number | null = null;
  /** A dona está no meio de um lote do protocolo estendido (ainda sem Sync). */
  #batchOpen = false;

  constructor(pg: PGlite) {
    this.#pg = pg;
  }

  enqueue(handlerId: number, message: Uint8Array, onData: (data: Uint8Array) => void) {
    return new Promise<number>((resolve, reject) => {
      this.#queue.push({ handlerId, message, onData, resolve, reject });
      void this.#process();
    });
  }

  getQueueLength(): number {
    return this.#queue.length;
  }

  clearQueueForHandler(handlerId: number): void {
    this.#queue = this.#queue.filter((item) => {
      if (item.handlerId !== handlerId) return true;
      item.reject(new Error('Handler disconnected'));
      return false;
    });
  }

  /** A conexão caiu segurando a sessão: desfaz a transação dela e libera a fila. */
  async clearTransactionIfNeeded(handlerId: number): Promise<void> {
    if (this.#owner !== handlerId) return;
    if (this.#pg.isInTransaction()) await this.#pg.exec('ROLLBACK');
    this.#owner = null;
    this.#batchOpen = false;
    await this.#process();
  }

  async #process(): Promise<void> {
    if (this.#processing) return;
    this.#processing = true;
    try {
      while (this.#queue.length > 0) {
        const reserved = this.#owner !== null && (this.#batchOpen || this.#pg.isInTransaction());
        // Sessão reservada: só a dona anda; sem mensagem dela na fila, espera a próxima chegar.
        const index = reserved ? this.#queue.findIndex((i) => i.handlerId === this.#owner) : 0;
        if (index === -1) return;
        const [item] = this.#queue.splice(index, 1);
        if (!item) return;
        let bytes = 0;
        let failure: { error: unknown } | null = null;
        try {
          await this.#pg.runExclusive(() =>
            this.#pg.execProtocolRawStream(item.message, {
              onRawData: (data) => {
                bytes += data.length;
                item.onData(data);
              },
            }),
          );
        } catch (error) {
          failure = { error };
        }
        this.#owner = item.handlerId;
        this.#batchOpen = BATCH_MESSAGES.has(item.message[0] ?? 0);
        if (failure) item.reject(failure.error);
        else item.resolve(bytes);
      }
    } finally {
      this.#processing = false;
    }
  }
}
