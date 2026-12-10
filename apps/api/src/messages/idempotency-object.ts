// Durable Object da idempotência do envio (F2-08, D-47, SPEC §Durable Objects): um por tenant,
// endereçado por `idempotencyObjectName`. Storage SQLite com índice no vencimento, para o alarme
// apagar as vagas vencidas sem varrer tudo.
//
// Classe sem herdar de `DurableObject` (API por `fetch`), como o sandbox: o módulo carrega
// também no Node, e os testes cobrem o mesmo engine.
import {
  handleIdempotencyRequest,
  IdempotencyEngine,
  type IdempotencyEntry,
  type IdempotencyStorage,
} from './idempotency-store.js';

export class IdempotencyStore {
  readonly #engine: IdempotencyEngine;

  constructor(ctx: DurableObjectState, _env: unknown) {
    this.#engine = new IdempotencyEngine(sqlStorage(ctx.storage));
  }

  fetch(request: Request): Promise<Response> {
    return handleIdempotencyRequest(this.#engine, request);
  }

  alarm(): Promise<void> {
    return this.#engine.alarm();
  }
}

type Row = {
  fp: string;
  state: string;
  token: string;
  started: number;
  until: number;
  status: number | null;
  body: string | null;
};

function sqlStorage(storage: DurableObjectStorage): IdempotencyStorage {
  const sql = storage.sql;
  sql.exec(
    `CREATE TABLE IF NOT EXISTS entries (
       slot TEXT PRIMARY KEY,
       fp TEXT NOT NULL,
       state TEXT NOT NULL,
       token TEXT NOT NULL,
       started INTEGER NOT NULL,
       until INTEGER NOT NULL,
       status INTEGER,
       body TEXT
     )`,
  );
  sql.exec('CREATE INDEX IF NOT EXISTS entries_until ON entries (until)');
  return {
    get(slot) {
      const row = sql
        .exec<Row>(
          'SELECT fp, state, token, started, until, status, body FROM entries WHERE slot = ?',
          slot,
        )
        .toArray()[0];
      if (!row) return undefined;
      return { ...row, state: row.state === 'done' ? 'done' : 'pending' } as IdempotencyEntry;
    },
    put(slot, entry) {
      sql.exec(
        `INSERT OR REPLACE INTO entries (slot, fp, state, token, started, until, status, body)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        slot,
        entry.fp,
        entry.state,
        entry.token,
        entry.started,
        entry.until,
        entry.status,
        entry.body,
      );
    },
    delete(slot) {
      sql.exec('DELETE FROM entries WHERE slot = ?', slot);
    },
    purge(now) {
      sql.exec('DELETE FROM entries WHERE until <= ?', now);
      return Number(sql.exec<{ n: number }>('SELECT COUNT(*) AS n FROM entries').one().n);
    },
    getAlarm: () => storage.getAlarm(),
    setAlarm: (time) => storage.setAlarm(time),
  };
}
