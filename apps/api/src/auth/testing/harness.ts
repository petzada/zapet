// Só para testes (Node): Postgres local (PGlite, como em packages/db) com as migrations do
// repositório e a sessão na role da aplicação.
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
// Busca de texto da Inbox (F8-02, migration 0022): o Neon tem `pg_trgm`; no PGlite é contrib.
import { pg_trgm } from '@electric-sql/pglite/contrib/pg_trgm';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import { runMigrations } from '@zapet/db';
import { SessionQueue } from './session-queue.js';

const MIGRATIONS_DIR = fileURLToPath(
  new URL('../../../../../packages/db/migrations/', import.meta.url).href,
);

export interface LocalDatabase {
  readonly url: string;
  readonly pg: PGlite;
  stop(): Promise<void>;
}

/** PGlite pelo protocolo de rede, migrado, com a sessão já na role da aplicação. */
export async function startLocalDatabase(): Promise<LocalDatabase> {
  const pg = await PGlite.create({ extensions: { pg_trgm } });
  const server = new PGLiteSocketServer({
    db: pg,
    host: '127.0.0.1',
    port: 0,
    // Uma sessão só no PGlite: as conexões dividem a sessão e as consultas entram em fila.
    maxConnections: 16,
  });
  // A fila da biblioteca deixa lotes do protocolo estendido de conexões diferentes se
  // intercalarem fora de transação (`portal "" does not exist`); ver session-queue.ts.
  // Trocada antes do `start`: cada conexão recebe a fila do servidor ao chegar.
  (server as unknown as { queryQueue: SessionQueue }).queryQueue = new SessionQueue(pg);
  await server.start();
  // O PGlite não autentica; a senha fictícia existe só porque o Hyperdrive local exige uma.
  const url = `postgres://zapet_test:pglite@${server.getServerConn()}/postgres`;
  const files = (await readdir(MIGRATIONS_DIR)).filter((f) => f.endsWith('.sql')).sort();
  const migrations = await Promise.all(
    files.map(async (file) => ({
      id: file.slice(0, -'.sql'.length),
      sql: await readFile(join(MIGRATIONS_DIR, file), 'utf8'),
    })),
  );
  await runMigrations(url, migrations);
  await pg.exec('SET ROLE zapet_app');
  return {
    url,
    pg,
    async stop() {
      await server.stop();
      await pg.close();
    },
  };
}
