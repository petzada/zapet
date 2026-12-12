import { randomUUID } from 'node:crypto';
import { unitCents } from '@zapet/pricing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb, type Db } from './client.js';
import { runMigrations } from './migrate.js';
import { loadMigrations } from './migrations-fs.js';
import {
  cancelExtraPurchase,
  checkNewInstance,
  confirmExtraPurchase,
  createSubscription,
  loadPlan,
  type RequestExtraInput,
  requestExtraPurchase,
  setExtrasLimit,
  setRetentionDays,
} from './plans.js';
import { startTestDatabase, type TestDatabase } from './testing/pglite.js';

interface Tenant {
  tenantId: string;
  projectId: string;
}

const HOUR = 3_600_000;

const extra = (over: Partial<RequestExtraInput> = {}): RequestExtraInput => ({
  method: 'card',
  amountCents: unitCents('api'),
  chargeKey: `zapet:extra:t:${randomUUID()}`,
  expiresAt: new Date(Date.now() + HOUR),
  ...over,
});

describe('planos, franquia, extras e retenção no banco (D-133, D-134, D-140, D-86)', () => {
  let pg: TestDatabase;
  let db: Db;

  async function tenant(): Promise<Tenant> {
    const tenantId = randomUUID();
    return db.withTenant(tenantId, async (tx) => {
      await tx.query('INSERT INTO tenants (id, name) VALUES ($1, $2)', [tenantId, 'conta']);
      const [p] = await tx.query<{ id: string }>(
        'INSERT INTO projects (tenant_id, name, is_default) VALUES ($1, $2, true) RETURNING id',
        [tenantId, 'Padrão'],
      );
      return { tenantId, projectId: String(p?.id) };
    });
  }

  async function addInstance(t: Tenant, mode: 'live' | 'test' = 'live'): Promise<void> {
    await db.withTenant(t.tenantId, (tx) =>
      tx.query(
        'INSERT INTO instances (tenant_id, project_id, mode, name) VALUES ($1, $2, $3, $4)',
        [t.tenantId, t.projectId, mode, 'loja'],
      ),
    );
  }

  /** Compra e confirma um extra; devolve o total de extras. */
  async function buyExtra(t: Tenant): Promise<number> {
    const req = await requestExtraPurchase(db, t.tenantId, extra());
    if (req.status !== 'pending') throw new Error(`esperava pending, veio ${req.status}`);
    const conf = await confirmExtraPurchase(db, t.tenantId, req.purchase.id);
    if (conf.status !== 'paid') throw new Error(`esperava paid, veio ${conf.status}`);
    return conf.extras;
  }

  const decide = (t: Tenant) => db.withTenant(t.tenantId, (tx) => checkNewInstance(tx, t.tenantId));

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

  it('assinatura nasce com o teto de 5 extras sem análise', async () => {
    const t = await tenant();
    const state = await createSubscription(db, t.tenantId, { plan: 'agents_3' });
    expect(state).toEqual({
      plan: 'agents_3',
      agency: null,
      quantity: null,
      extras: 0,
      extrasLimit: 5,
      retentionDays: 7,
    });
    expect(await loadPlan(db, t.tenantId)).toEqual({
      state,
      usage: { liveInstances: 0, pendingExtras: 0 },
    });
  });

  it('o padrão do banco é o mesmo teto do código', async () => {
    const { rows } = await pg.pg.query<{ d: string }>(
      `SELECT column_default AS d FROM information_schema.columns
        WHERE table_name = 'subscriptions' AND column_name = 'extras_limit'`,
    );
    expect(rows[0]?.d).toBe('5');
  });

  it('sem assinatura, nada é decidido', async () => {
    const t = await tenant();
    expect(await decide(t)).toBeNull();
    expect(await loadPlan(db, t.tenantId)).toBeNull();
    expect(await requestExtraPurchase(db, t.tenantId, extra())).toEqual({
      status: 'no_subscription',
    });
  });

  it('franquia: Agentes 3 cria 3 reais; a 4ª exige extra pelo unitário; teste não conta', async () => {
    const t = await tenant();
    await createSubscription(db, t.tenantId, { plan: 'agents_3' });
    for (let i = 0; i < 3; i++) {
      expect((await decide(t))?.kind).toBe('included');
      await addInstance(t);
    }
    await addInstance(t, 'test');
    await addInstance(t, 'test');
    expect(await decide(t)).toEqual({
      kind: 'extra_required',
      allowance: 3,
      extraCents: unitCents('agents_3'),
      planName: 'Agentes 3',
    });
    expect((await loadPlan(db, t.tenantId))?.usage.liveInstances).toBe(3);
  });

  it('dentro da franquia, a compra de extra é recusada como desnecessária', async () => {
    const t = await tenant();
    await createSubscription(db, t.tenantId, { plan: 'api', quantity: 1 });
    const r = await requestExtraPurchase(db, t.tenantId, extra());
    expect(r.status).toBe('not_needed');
  });

  it('extra pago antes de liberar: pendente não abre vaga, pago abre', async () => {
    const t = await tenant();
    await createSubscription(db, t.tenantId, { plan: 'api', quantity: 1 });
    await addInstance(t);

    const req = await requestExtraPurchase(
      db,
      t.tenantId,
      extra({ method: 'pix', amountCents: 1850 }),
    );
    if (req.status !== 'pending') throw new Error(req.status);
    expect(req.purchase).toMatchObject({ status: 'pending', method: 'pix', amountCents: 1850 });
    expect((await decide(t))?.kind).toBe('extra_required');

    const conf = await confirmExtraPurchase(db, t.tenantId, req.purchase.id);
    expect(conf).toMatchObject({ status: 'paid', extras: 1 });
    expect(await decide(t)).toEqual({ kind: 'included', allowance: 2 });

    // Webhook e conciliação chegando os dois: o extra não conta duas vezes.
    expect((await confirmExtraPurchase(db, t.tenantId, req.purchase.id)).status).toBe(
      'already_paid',
    );
    expect((await loadPlan(db, t.tenantId))?.state.extras).toBe(1);
  });

  it('teto: 5 extras comprados e o 6º é barrado', async () => {
    const t = await tenant();
    await createSubscription(db, t.tenantId, { plan: 'api', quantity: 1 });
    await addInstance(t);
    for (let i = 1; i <= 5; i++) {
      expect(await buyExtra(t)).toBe(i);
      await addInstance(t);
    }
    const r = await requestExtraPurchase(db, t.tenantId, extra());
    expect(r).toEqual({
      status: 'extras_limit_reached',
      decision: { kind: 'extras_limit_reached', allowance: 6, limit: 5 },
    });
    expect((await decide(t))?.kind).toBe('extras_limit_reached');
  });

  it('teto conta as pendentes; cancelada ou vencida libera o lugar', async () => {
    const t = await tenant();
    await createSubscription(db, t.tenantId, { plan: 'api', quantity: 1 });
    await addInstance(t);
    await buyExtra(t);
    await addInstance(t);
    await buyExtra(t);
    await addInstance(t);

    const pend = [];
    for (let i = 0; i < 3; i++) {
      const r = await requestExtraPurchase(db, t.tenantId, extra());
      expect(r.status).toBe('pending');
      if (r.status === 'pending') pend.push(r.purchase);
    }
    expect((await requestExtraPurchase(db, t.tenantId, extra())).status).toBe(
      'extras_limit_reached',
    );

    expect(await cancelExtraPurchase(db, t.tenantId, String(pend[0]?.id))).toBe(true);
    expect(await cancelExtraPurchase(db, t.tenantId, String(pend[0]?.id))).toBe(false);
    expect((await confirmExtraPurchase(db, t.tenantId, String(pend[0]?.id))).status).toBe(
      'canceled',
    );
    const venc = await requestExtraPurchase(
      db,
      t.tenantId,
      extra({ expiresAt: new Date(Date.now() + 1_500) }),
    );
    expect(venc.status).toBe('pending');
    expect((await requestExtraPurchase(db, t.tenantId, extra())).status).toBe(
      'extras_limit_reached',
    );
    await new Promise((r) => setTimeout(r, 1_600));
    expect((await loadPlan(db, t.tenantId))?.usage.pendingExtras).toBe(2);
    expect((await requestExtraPurchase(db, t.tenantId, extra())).status).toBe('pending');
  });

  it('teto aumentado após análise libera mais extras', async () => {
    const t = await tenant();
    await createSubscription(db, t.tenantId, { plan: 'api', quantity: 1 });
    await addInstance(t);
    for (let i = 0; i < 5; i++) {
      await buyExtra(t);
      await addInstance(t);
    }
    expect((await requestExtraPurchase(db, t.tenantId, extra())).status).toBe(
      'extras_limit_reached',
    );
    await setExtrasLimit(db, t.tenantId, 8);
    expect(await buyExtra(t)).toBe(6);
  });

  // O PGlite tem uma sessão só (e o pool aqui é `max: 1`): os pedidos chegam juntos mas o banco os
  // atende em fila. Isto prova a contagem do teto com pendentes, não a trava `FOR UPDATE` entre
  // duas conexões de verdade: essa depende do Postgres de produção e não tem teste automático aqui.
  it('pedidos em sequência rápida não passam do teto', async () => {
    const t = await tenant();
    await createSubscription(db, t.tenantId, { plan: 'api', quantity: 1 });
    await addInstance(t);
    const results = await Promise.all(
      Array.from({ length: 8 }, () => requestExtraPurchase(db, t.tenantId, extra())),
    );
    expect(results.filter((r) => r.status === 'pending')).toHaveLength(5);
    expect(results.filter((r) => r.status === 'extras_limit_reached')).toHaveLength(3);
  });

  it('downgrade com extras acima do teto: valem, mas não deixam comprar outro (D-45)', async () => {
    const t = await tenant();
    await createSubscription(db, t.tenantId, { plan: 'api', quantity: 1, extras: 9 });
    for (let i = 0; i < 10; i++) await addInstance(t);
    expect((await requestExtraPurchase(db, t.tenantId, extra())).status).toBe(
      'extras_limit_reached',
    );
  });

  it('Agência: contrato obrigatório e acima dele vai para vendas', async () => {
    const t = await tenant();
    await expect(createSubscription(db, t.tenantId, { plan: 'agency' })).rejects.toThrow();
    const state = await createSubscription(db, t.tenantId, {
      plan: 'agency',
      agency: { included: 1, monthlyCents: 2200 },
    });
    expect(state.agency).toEqual({ included: 1, monthlyCents: 2200 });
    await addInstance(t);
    expect((await requestExtraPurchase(db, t.tenantId, extra())).status).toBe('contact_sales');
  });

  it('API: a franquia é a quantidade contratada; o banco exige quantidade só no API', async () => {
    const t = await tenant();
    await expect(createSubscription(db, t.tenantId, { plan: 'api' })).rejects.toThrow();
    const state = await createSubscription(db, t.tenantId, { plan: 'api', quantity: 4 });
    expect(state).toMatchObject({ plan: 'api', quantity: 4 });
    for (let i = 0; i < 4; i++) await addInstance(t);
    expect(await decide(t)).toEqual({
      kind: 'extra_required',
      allowance: 4,
      extraCents: unitCents('api'),
      planName: 'API',
    });
    const other = await tenant();
    await expect(
      db.withTenant(other.tenantId, (tx) =>
        tx.query(
          `INSERT INTO subscriptions (tenant_id, plan, quantity) VALUES ($1, 'agents_1', 1)`,
          [other.tenantId],
        ),
      ),
    ).rejects.toThrow();
  });

  it('add-on de retenção: 7 de base, 30 ou 90 para todos os números (D-140)', async () => {
    const t = await tenant();
    expect(await setRetentionDays(db, t.tenantId, 30)).toBeNull();
    await createSubscription(db, t.tenantId, { plan: 'agents_1' });
    expect((await loadPlan(db, t.tenantId))?.state.retentionDays).toBe(7);
    expect(await setRetentionDays(db, t.tenantId, 90)).toMatchObject({ retentionDays: 90 });
    expect((await loadPlan(db, t.tenantId))?.state.retentionDays).toBe(90);
    await expect(setRetentionDays(db, t.tenantId, 60 as never)).rejects.toThrow(RangeError);
    await expect(
      db.withTenant(t.tenantId, (tx) =>
        tx.query('UPDATE subscriptions SET retention_days = 60 WHERE tenant_id = $1', [t.tenantId]),
      ),
    ).rejects.toThrow();
  });

  it('o banco recusa chave fora do formato e valor abaixo de R$ 1,00', async () => {
    const t = await tenant();
    await createSubscription(db, t.tenantId, { plan: 'api', quantity: 1 });
    await addInstance(t);
    await expect(
      requestExtraPurchase(db, t.tenantId, extra({ chargeKey: 'zapet:monthly:x:1' })),
    ).rejects.toThrow();
    await expect(
      requestExtraPurchase(db, t.tenantId, extra({ amountCents: 99 })),
    ).rejects.toThrow();
  });

  describe('tenant B não vê tenant A', () => {
    let a: Tenant;
    let b: Tenant;
    let purchaseA: string;

    beforeAll(async () => {
      a = await tenant();
      b = await tenant();
      await createSubscription(db, a.tenantId, { plan: 'api', quantity: 1 });
      await createSubscription(db, b.tenantId, { plan: 'agents_3' });
      await addInstance(a);
      const r = await requestExtraPurchase(db, a.tenantId, extra());
      if (r.status !== 'pending') throw new Error(r.status);
      purchaseA = r.purchase.id;
    });

    it('nem sem filtro na consulta', async () => {
      for (const table of ['subscriptions', 'extra_purchases']) {
        const rows = await db.withTenant(b.tenantId, (tx) =>
          tx.query<{ tenant_id: string }>(`SELECT tenant_id FROM ${table}`),
        );
        expect(
          rows.every((r) => r.tenant_id === b.tenantId),
          table,
        ).toBe(true);
      }
      // Lendo pelo id do A, de dentro do B.
      expect(await loadPlan(db, b.tenantId)).toMatchObject({ state: { plan: 'agents_3' } });
      const leak = await db.withTenant(b.tenantId, (tx) =>
        tx.query('SELECT id FROM extra_purchases WHERE id = $1', [purchaseA]),
      );
      expect(leak).toEqual([]);
    });

    it('B não confirma, não cancela nem altera o plano do A', async () => {
      expect(await confirmExtraPurchase(db, b.tenantId, purchaseA)).toEqual({
        status: 'not_found',
      });
      expect(await cancelExtraPurchase(db, b.tenantId, purchaseA)).toBe(false);
      const changed = await db.withTenant(b.tenantId, (tx) =>
        tx.query('UPDATE subscriptions SET extras = 99 WHERE tenant_id = $1 RETURNING tenant_id', [
          a.tenantId,
        ]),
      );
      expect(changed).toEqual([]);
      await expect(
        db.withTenant(b.tenantId, (tx) =>
          tx.query(
            `INSERT INTO extra_purchases (tenant_id, method, amount_cents, charge_key, expires_at)
             VALUES ($1, 'card', 3700, $2, now() + interval '1 hour')`,
            [a.tenantId, `zapet:extra:x:${randomUUID()}`],
          ),
        ),
      ).rejects.toThrow(/row-level security/);
      expect(await loadPlan(db, a.tenantId)).toMatchObject({
        state: { plan: 'api', quantity: 1, extras: 0 },
        usage: { pendingExtras: 1 },
      });
    });

    it('a aplicação não apaga compra de extra', async () => {
      await expect(
        db.withTenant(a.tenantId, (tx) =>
          tx.query('DELETE FROM extra_purchases WHERE id = $1', [purchaseA]),
        ),
      ).rejects.toThrow(/permission/);
    });
  });
});
