// O harness aguenta conexões simultâneas na sessão única do PGlite (ver session-queue.ts). Um
// atraso aleatório no PGlite embaralha a chegada das mensagens como num CI lento: com a fila da
// biblioteca, os lotes do protocolo estendido se intercalam e voltam `portal "" does not exist`.
import { openSql } from '@zapet/db';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { type LocalDatabase, startLocalDatabase } from './harness.js';

let local: LocalDatabase;

beforeAll(async () => {
  local = await startLocalDatabase();
}, 60_000);

afterAll(async () => {
  await local?.stop();
});

it('conexões simultâneas fora de transação não misturam as consultas', async () => {
  const pg = local.pg as unknown as { execProtocolRawStream: (...args: never[]) => Promise<void> };
  const original = pg.execProtocolRawStream.bind(local.pg);
  pg.execProtocolRawStream = async (...args: never[]) => {
    await new Promise((resolve) => setTimeout(resolve, Math.random() * 2));
    return original(...args);
  };
  const clients = [openSql(local.url, 1), openSql(local.url, 1), openSql(local.url, 1)];
  try {
    await Promise.all(clients.map((sql) => sql`SELECT 1`));
    for (let round = 0; round < 25; round++) {
      const results = await Promise.all(
        clients.map(async (sql, n) => {
          const [row] = await sql.unsafe('SELECT $1::int AS v', [round * 10 + n]);
          return Number(row?.v);
        }),
      );
      expect(results).toEqual(clients.map((_, n) => round * 10 + n));
    }
  } finally {
    pg.execProtocolRawStream = original;
    await Promise.all(clients.map((sql) => sql.end()));
  }
}, 60_000);
