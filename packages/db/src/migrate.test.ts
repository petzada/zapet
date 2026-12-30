import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { main as migrateCli } from './cli/migrate.js';
import { padLineComments, runMigrations } from './migrate.js';
import { loadMigrations } from './migrations-fs.js';
import { startTestDatabase, type TestDatabase } from './testing/pglite.js';

describe('migrations', () => {
  let db: TestDatabase;

  beforeEach(async () => {
    db = await startTestDatabase();
  });

  afterEach(async () => {
    await db.stop();
  });

  it('o script do CI aplica as migrations e é idempotente', async () => {
    expect(await migrateCli({ MIGRATION_DATABASE_URL: db.url })).toBe(0);
    expect(await migrateCli({ MIGRATION_DATABASE_URL: db.url })).toBe(0);

    const { rows } = await db.pg.query<{ id: string }>(
      'SELECT id FROM public.schema_migrations ORDER BY id',
    );
    const ids = (await loadMigrations()).map((m) => m.id);
    expect(rows.map((r) => r.id)).toEqual(ids);
    expect(ids).toContain('0001_base');
  });

  it('sem MIGRATION_DATABASE_URL o script falha sem tocar em nada', async () => {
    expect(await migrateCli({})).toBe(2);
  });

  it('na segunda execução nada é reaplicado', async () => {
    const migrations = await loadMigrations();
    const first = await runMigrations(db.url, migrations);
    const second = await runMigrations(db.url, migrations);
    expect(first.applied).toEqual(migrations.map((m) => m.id));
    expect(second.applied).toEqual([]);
    expect(second.skipped).toEqual(migrations.map((m) => m.id));
  });

  it('migration já aplicada e editada interrompe o processo', async () => {
    const migrations = await loadMigrations();
    await runMigrations(db.url, migrations);
    const edited = migrations.map((m) => ({ ...m, sql: `${m.sql}\n-- editada` }));
    await expect(runMigrations(db.url, edited)).rejects.toThrow(/conteúdo alterado/);
  });

  it('migration com erro não deixa nada pela metade', async () => {
    const broken = [
      { id: '0001_quebrada', sql: 'CREATE TABLE x (id int); SELECT * FROM nao_existe;' },
    ];
    await expect(runMigrations(db.url, broken)).rejects.toThrow();
    const { rows } = await db.pg.query("SELECT to_regclass('public.x') AS t");
    expect(rows).toEqual([{ t: null }]);
  });

  it('nenhum comentário deixa letra acentuada nos 7 primeiros bytes de um comando', async () => {
    expect(padLineComments('-- A mídia\nSELECT 1; -- fim')).toBe(
      '--         A mídia\nSELECT 1; -- fim',
    );
    for (const m of await loadMigrations()) {
      for (const line of padLineComments(m.sql).split('\n')) {
        const text = line.trimStart();
        if (text.startsWith('--')) expect(text.slice(0, 8), m.id).toMatch(/^[\x20-\x7e\r]*$/);
      }
    }
  });

  it('rejeita nome de migration fora do padrão', async () => {
    await expect(runMigrations(db.url, [{ id: 'base', sql: 'SELECT 1' }])).rejects.toThrow(
      /nome inválido/,
    );
  });
});
