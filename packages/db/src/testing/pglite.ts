// Postgres de teste: PGlite (Postgres em WASM, em memória) exposto pelo protocolo de rede, para
// que os testes usem o mesmo driver (postgres.js) que o Worker usa com o Hyperdrive.
// Fica fora do build (tsconfig.build.json) e não é exportado pelo pacote.
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';

export interface TestDatabase {
  /** URL local, sem senha: o PGlite não autentica. */
  url: string;
  /** Acesso direto à mesma sessão (o PGlite tem uma sessão só, compartilhada com o socket). */
  pg: PGlite;
  /** Passa a sessão para a role da aplicação, que não é dona das tabelas. */
  useAppRole(): Promise<void>;
  stop(): Promise<void>;
}

export async function startTestDatabase(): Promise<TestDatabase> {
  const pg = await PGlite.create();
  const server = new PGLiteSocketServer({ db: pg, host: '127.0.0.1', port: 0 });
  await server.start();
  const url = `postgres://zapet_test@${server.getServerConn()}/postgres`;
  return {
    url,
    pg,
    async useAppRole() {
      await pg.exec('SET ROLE zapet_app');
    },
    async stop() {
      await server.stop();
      await pg.close();
    },
  };
}
