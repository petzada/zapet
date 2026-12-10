import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb, type Db } from './client.js';
import { runMigrations } from './migrate.js';
import { loadMigrations } from './migrations-fs.js';
import { startTestDatabase, type TestDatabase } from './testing/pglite.js';

const VERSION = '2026-12-10';

describe('lista de espera (F1-03)', () => {
  let pg: TestDatabase;
  let db: Db;

  beforeAll(async () => {
    pg = await startTestDatabase();
    await runMigrations(pg.url, await loadMigrations());
    await pg.useAppRole();
    db = createDb({ connectionString: pg.url, max: 1 });
  });

  afterAll(async () => {
    await db?.end();
    await pg?.stop();
  });

  it('grava o e-mail em minúsculas com a versão e a data do aceite', async () => {
    const before = Date.now();
    const result = await db.joinWaitlist({ email: 'Ana@Exemplo.Test', consentVersion: VERSION });
    expect(result.created).toBe(true);
    expect(result.joinedAt.getTime()).toBeGreaterThanOrEqual(before - 1000);

    await pg.pg.exec('RESET ROLE');
    const { rows } = await pg.pg.query<{
      email: string;
      consent_version: string;
      consent_accepted_at: Date;
    }>('SELECT email, consent_version, consent_accepted_at FROM public.waitlist_entries');
    await pg.useAppRole();
    expect(rows).toEqual([
      {
        email: 'ana@exemplo.test',
        consent_version: VERSION,
        consent_accepted_at: expect.any(Date),
      },
    ]);
  });

  it('e-mail repetido não cria segunda inscrição e devolve a data da primeira', async () => {
    const first = await db.joinWaitlist({ email: 'bia@exemplo.test', consentVersion: VERSION });
    const again = await db.joinWaitlist({ email: 'BIA@exemplo.test', consentVersion: 'outra' });
    expect(again).toEqual({ created: false, joinedAt: first.joinedAt });

    await pg.pg.exec('RESET ROLE');
    const { rows } = await pg.pg.query<{ n: number; consent_version: string }>(
      `SELECT count(*)::int AS n, max(consent_version) AS consent_version
         FROM public.waitlist_entries WHERE email = 'bia@exemplo.test'`,
    );
    await pg.useAppRole();
    expect(rows).toEqual([{ n: 1, consent_version: VERSION }]);
  });

  it('a aplicação não lê nem escreve a tabela direto: só pela função', async () => {
    await expect(pg.pg.query('SELECT email FROM public.waitlist_entries')).rejects.toThrow(
      /permission denied/,
    );
    await expect(
      pg.pg.query(
        "INSERT INTO public.waitlist_entries (email, consent_version) VALUES ('x@y.test', 'v')",
      ),
    ).rejects.toThrow(/permission denied/);
  });
});
