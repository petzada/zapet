// Manutenção do log de entregas dos webhooks (F2-11, migration 0010): partições mensais,
// retenção de 30 dias por DROP da partição inteira e expiração do backlog de 72 h. O relógio é
// simulado pela função interna (só o dono a executa); a aplicação chama a versão sem argumento.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb, type Db } from './client.js';
import { runMigrations } from './migrate.js';
import { loadMigrations } from './migrations-fs.js';
import { startTestDatabase, type TestDatabase } from './testing/pglite.js';

/** Começo do mês (UTC) a `offset` meses do mês corrente, mais `day - 1` dias. */
function monthDay(offset: number, day = 1): Date {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + offset, day));
}

function partitionName(offset: number): string {
  const d = monthDay(offset);
  return `webhook_deliveries_${d.getUTCFullYear()}_${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

describe('manutenção do log de entregas (F2-11)', () => {
  let pg: TestDatabase;
  let db: Db;
  const tenantId = randomUUID();
  let endpointId: string;

  /** Consulta como dono das tabelas (fora da RLS) e volta para a role da aplicação. */
  async function asOwner<T>(fn: () => Promise<T>): Promise<T> {
    await pg.pg.exec('RESET ROLE');
    try {
      return await fn();
    } finally {
      await pg.useAppRole();
    }
  }

  async function partitions(): Promise<string[]> {
    const { rows } = await pg.pg.query<{ relname: string }>(
      `SELECT c.relname FROM pg_inherits i JOIN pg_class c ON c.oid = i.inhrelid
        WHERE i.inhparent = 'public.webhook_deliveries'::regclass ORDER BY 1`,
    );
    return rows.map((r) => r.relname);
  }

  async function insert(eventAt: Date, status = 'succeeded'): Promise<string> {
    const eventId = `evt_${randomUUID().replaceAll('-', '')}`;
    await pg.pg.query(
      `INSERT INTO webhook_deliveries
         (tenant_id, endpoint_id, event_id, event_type, event_created_at, payload, status)
       VALUES ($1, $2, $3, 'message.received', $4, '{}'::json, $5)`,
      [tenantId, endpointId, eventId, eventAt.toISOString(), status],
    );
    return eventId;
  }

  beforeAll(async () => {
    pg = await startTestDatabase();
    await runMigrations(pg.url, await loadMigrations());
    await pg.pg.query('INSERT INTO tenants (id, name) VALUES ($1, $2)', [tenantId, 'Ana']);
    const { rows: projects } = await pg.pg.query<{ id: string }>(
      `INSERT INTO projects (tenant_id, name, is_default) VALUES ($1, 'Padrão', true) RETURNING id`,
      [tenantId],
    );
    const { rows: endpoints } = await pg.pg.query<{ id: string }>(
      `INSERT INTO webhook_endpoints
         (tenant_id, project_id, mode, url, secret_ciphertext, secret_prefix)
       VALUES ($1, $2, 'test', 'https://exemplo.com.br/h', 'v1:x:y', 'whsec_abcd')
       RETURNING id`,
      [tenantId, projects[0]?.id],
    );
    endpointId = String(endpoints[0]?.id);
    await pg.useAppRole();
    db = createDb({ connectionString: pg.url, max: 1 });
  });

  afterAll(async () => {
    await db?.end();
    await pg?.stop();
  });

  it('a migration já cria as partições do mês corrente e dos 2 seguintes', async () => {
    expect(await partitions()).toEqual(
      ['webhook_deliveries_default', partitionName(0), partitionName(1), partitionName(2)].sort(),
    );
  });

  it('cria as partições novas, derruba as velhas, apaga o que passou dos 30 dias e expira o backlog', async () => {
    // Daqui a 6 meses, no dia 15: o corte dos 30 dias cai no meio do mês anterior.
    const now = monthDay(6, 15);
    const result = await asOwner(async () => {
      await insert(monthDay(0, 15)); // partição do mês corrente: some com ela
      const purged = await insert(monthDay(3, 10)); // partição padrão, fora dos 30 dias
      const kept = await insert(monthDay(5, 25)); // partição padrão, dentro dos 30 dias
      const held = await insert(monthDay(6, 1), 'paused'); // vai para a partição nova; expira
      const { rows } = await pg.pg.query<{
        created_partitions: number;
        dropped_partitions: number;
        purged_rows: string | number;
        expired_rows: string | number;
      }>('SELECT * FROM app.webhook_deliveries_maintenance_at($1)', [now.toISOString()]);
      const { rows: left } = await pg.pg.query<{ event_id: string; status: string; part: string }>(
        `SELECT event_id, status, tableoid::regclass::text AS part FROM webhook_deliveries
          ORDER BY event_created_at`,
      );
      return { row: rows[0], left, purged, kept, held };
    });

    expect(result.row).toMatchObject({ created_partitions: 3, dropped_partitions: 3 });
    expect(Number(result.row?.purged_rows)).toBe(1);
    expect(Number(result.row?.expired_rows)).toBe(1);
    expect(await partitions()).toEqual(
      ['webhook_deliveries_default', partitionName(6), partitionName(7), partitionName(8)].sort(),
    );
    expect(result.left).toEqual([
      { event_id: result.kept, status: 'succeeded', part: 'webhook_deliveries_default' },
      { event_id: result.held, status: 'expired', part: partitionName(6) },
    ]);
    expect(result.left.map((r) => r.event_id)).not.toContain(result.purged);

    // Repetir no mesmo dia não faz nada.
    const again = await asOwner(async () => {
      const { rows } = await pg.pg.query<Record<string, unknown>>(
        'SELECT * FROM app.webhook_deliveries_maintenance_at($1)',
        [now.toISOString()],
      );
      return rows[0];
    });
    expect(again).toMatchObject({ created_partitions: 0, dropped_partitions: 0 });
    expect(Number(again?.purged_rows)).toBe(0);
    expect(Number(again?.expired_rows)).toBe(0);
  });

  it('partição nova só se alcança pela tabela-mãe, com a RLS do tenant', async () => {
    await expect(
      db.withTenant(tenantId, (tx) => tx.query(`SELECT id FROM ${partitionName(6)}`)),
    ).rejects.toThrow(/permission denied/);
    const { rows } = await pg.pg.query<{ relrowsecurity: boolean }>(
      'SELECT relrowsecurity FROM pg_class WHERE relname = $1',
      [partitionName(6)],
    );
    expect(rows[0]?.relrowsecurity).toBe(true);
    const visible = await db.withTenant(tenantId, (tx) =>
      tx.query('SELECT id FROM webhook_deliveries WHERE tenant_id = $1', [tenantId]),
    );
    expect(visible).toHaveLength(2);
    const other = await db.withTenant(randomUUID(), (tx) =>
      tx.query('SELECT id FROM webhook_deliveries'),
    );
    expect(other).toEqual([]);
  });

  it('a aplicação roda a manutenção com o relógio do banco, nunca com um relógio dado', async () => {
    await expect(
      db.withTenant(tenantId, (tx) =>
        tx.query('SELECT * FROM app.webhook_deliveries_maintenance_at(now())'),
      ),
    ).rejects.toThrow(/permission denied/);
    const result = await db.maintainWebhookDeliveries();
    // As partições do mês corrente e dos 2 seguintes, derrubadas no teste anterior, voltam.
    expect(result.createdPartitions).toBe(3);
    expect(result).toMatchObject({ droppedPartitions: 0, purgedRows: 0, expiredRows: 0 });
    expect(await partitions()).toContain(partitionName(0));
  });
});
