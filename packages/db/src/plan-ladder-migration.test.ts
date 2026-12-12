import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb, type Db } from './client.js';
import { runMigrations } from './migrate.js';
import { loadMigrations } from './migrations-fs.js';
import { loadPlan } from './plans.js';
import { startTestDatabase, type TestDatabase } from './testing/pglite.js';

// Migração da 0014 (D-133): os três planos antigos de API viram `api` com a mesma quantidade.
// Os nomes antigos saem do CHECK da própria 0003, na ordem da tabela de antes (1, 3 e 10
// números), para não ficarem escritos fora das migrações antigas.
const LADDER = '0014_plan_ladder';

describe('migração dos planos antigos para a escada nova (0014)', () => {
  let pg: TestDatabase;
  let db: Db;
  let legacy: string[];
  const tenants: Record<string, string> = {};

  async function insertLegacy(plan: string, extras: number): Promise<string> {
    const tenantId = randomUUID();
    await pg.pg.query('INSERT INTO tenants (id, name) VALUES ($1, $2)', [tenantId, plan]);
    await pg.pg.query('INSERT INTO subscriptions (tenant_id, plan, extras) VALUES ($1, $2, $3)', [
      tenantId,
      plan,
      extras,
    ]);
    return tenantId;
  }

  beforeAll(async () => {
    pg = await startTestDatabase();
    const all = await loadMigrations();
    const before = all.filter((m) => m.id < LADDER);
    const plans = all.find((m) => m.id === '0003_plans')?.sql ?? '';
    const check = /plan IN \(([^)]*)\)/.exec(plans)?.[1] ?? '';
    legacy = [...check.matchAll(/'([a-z]+)'/g)]
      .map((m) => m[1] as string)
      .filter((p) => p !== 'agency');

    await runMigrations(pg.url, before);
    for (const [i, plan] of legacy.entries()) tenants[plan] = await insertLegacy(plan, i);
    const agencyId = randomUUID();
    await pg.pg.query('INSERT INTO tenants (id, name) VALUES ($1, $2)', [agencyId, 'agência']);
    await pg.pg.query(
      `INSERT INTO subscriptions (tenant_id, plan, agency_included, agency_monthly_cents)
       VALUES ($1, 'agency', 60, 132000)`,
      [agencyId],
    );
    tenants.agency = agencyId;
    const emptyId = randomUUID();
    await pg.pg.query('INSERT INTO tenants (id, name) VALUES ($1, $2)', [emptyId, 'sem plano']);
    tenants.empty = emptyId;

    await runMigrations(pg.url, all);
    await pg.useAppRole();
    db = createDb({ connectionString: pg.url, max: 1 });
  });

  afterAll(async () => {
    await db?.end();
    await pg?.stop();
  });

  it('a 0003 tinha três planos de autoatendimento', () => {
    expect(legacy).toHaveLength(3);
  });

  it('os de 1, 3 e 10 números viram API com a mesma quantidade, mantendo os extras', async () => {
    const quantities = [1, 3, 10];
    for (const [i, plan] of legacy.entries()) {
      const snap = await loadPlan(db, tenants[plan] as string);
      expect(snap?.state, plan).toEqual({
        plan: 'api',
        agency: null,
        quantity: quantities[i],
        extras: i,
        extrasLimit: 5,
        retentionDays: 7,
      });
    }
  });

  it('o Agência fica como estava, sem quantidade', async () => {
    const snap = await loadPlan(db, tenants.agency as string);
    expect(snap?.state).toMatchObject({
      plan: 'agency',
      agency: { included: 60, monthlyCents: 132000 },
      quantity: null,
      retentionDays: 7,
    });
  });

  it('depois da 0014, plano antigo não entra mais; o novo entra', async () => {
    const id = tenants.empty as string;
    const insert = (plan: string) =>
      db.withTenant(id, (tx) =>
        tx.query('INSERT INTO subscriptions (tenant_id, plan) VALUES ($1, $2)', [id, plan]),
      );
    for (const plan of legacy) await expect(insert(plan)).rejects.toThrow(/check constraint/);
    await insert('agents_1');
    expect((await loadPlan(db, id))?.state.plan).toBe('agents_1');
  });
});
