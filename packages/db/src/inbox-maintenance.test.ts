// "Pronto quando" da F3-06 (parte do banco): retenção de 90 dias da Inbox por DROP PARTITION
// (migration 0011). O relógio é simulado pela função interna (só o dono a executa); a aplicação
// chama a versão sem argumento.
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
  return `inbox_messages_${d.getUTCFullYear()}_${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

let counter = 0;
/** `msg_...` válido e único (22 caracteres base62). */
function messageId(): string {
  counter += 1;
  return `msg_Teste${String(counter).padStart(17, '0')}`;
}

const CHAT = 'chat_Conversa00000000000001';

describe('manutenção da Inbox (F3-06, D-20)', () => {
  let pg: TestDatabase;
  let db: Db;
  const tenantId = randomUUID();
  let instanceId: string;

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
        WHERE i.inhparent = 'public.inbox_messages'::regclass ORDER BY 1`,
    );
    return rows.map((r) => r.relname);
  }

  async function insertMessage(at: Date): Promise<string> {
    const id = messageId();
    await pg.pg.query(
      `INSERT INTO inbox_messages
         (tenant_id, instance_id, id, chat_id, from_me, source, type, content, created_at)
       VALUES ($1, $2, $3, $4, false, 'phone', 'text', '{"type":"text","text":"oi"}', $5)`,
      [tenantId, instanceId, id, CHAT, at.toISOString()],
    );
    return id;
  }

  async function insertProviderMessage(at: Date): Promise<string> {
    const id = messageId();
    await pg.pg.query(
      `INSERT INTO provider_messages
         (tenant_id, instance_id, provider_message_id, message_id, chat_id, from_me, source,
          state, created_at)
       VALUES ($1, $2, $3, $4, $5, false, 'phone', 'received', $6)`,
      [tenantId, instanceId, `KEY${id}`, id, CHAT, at.toISOString()],
    );
    return id;
  }

  beforeAll(async () => {
    pg = await startTestDatabase();
    await runMigrations(pg.url, await loadMigrations());
    await pg.pg.query('INSERT INTO tenants (id, name) VALUES ($1, $2)', [tenantId, 'Ana']);
    const { rows: projects } = await pg.pg.query<{ id: string }>(
      `INSERT INTO projects (tenant_id, name, is_default) VALUES ($1, 'Padrão', true) RETURNING id`,
      [tenantId],
    );
    const { rows: instances } = await pg.pg.query<{ id: string }>(
      `INSERT INTO instances (tenant_id, project_id, mode, name, provider_instance_name)
       VALUES ($1, $2, 'live', 'Loja', 'zp_01JZINBOX0000000000000001') RETURNING id`,
      [tenantId, projects[0]?.id],
    );
    instanceId = String(instances[0]?.id);
    await pg.useAppRole();
    db = createDb({ connectionString: pg.url, max: 1 });
  });

  afterAll(async () => {
    await db?.end();
    await pg?.stop();
  });

  it('a migration já cria as partições do mês corrente e dos 2 seguintes', async () => {
    expect(await partitions()).toEqual(
      ['inbox_messages_default', partitionName(0), partitionName(1), partitionName(2)].sort(),
    );
  });

  it('expurgo dos 90 dias por DROP PARTITION: derruba a partição inteira e apaga só o resto', async () => {
    // Daqui a 6 meses, no dia 15: o corte dos 90 dias cai no meio do 3º mês anterior.
    const now = monthDay(6, 15);
    const cutoff = new Date(now.getTime() - 90 * 24 * 60 * 60 * 1000);
    const result = await asOwner(async () => {
      const dropped = [
        await insertMessage(monthDay(0, 10)), // partições que já existem e saem inteiras
        await insertMessage(monthDay(1, 20)),
        await insertMessage(monthDay(2, 5)),
      ];
      // Partição padrão, mês do corte: antes dele sai por DELETE; depois, fica.
      const purged = await insertMessage(new Date(cutoff.getTime() - 60_000));
      const kept = await insertMessage(new Date(cutoff.getTime() + 60_000));
      const recent = await insertMessage(monthDay(6, 2)); // vai para a partição nova do mês
      const oldKey = await insertProviderMessage(monthDay(0, 3));
      const newKey = await insertProviderMessage(monthDay(6, 1));
      const { rows } = await pg.pg.query<{
        created_partitions: number;
        dropped_partitions: number;
        purged_messages: string | number;
        purged_provider_messages: string | number;
      }>('SELECT * FROM app.inbox_maintenance_at($1)', [now.toISOString()]);
      const { rows: left } = await pg.pg.query<{ id: string; part: string }>(
        `SELECT id, tableoid::regclass::text AS part FROM inbox_messages ORDER BY created_at`,
      );
      const { rows: keys } = await pg.pg.query<{ message_id: string }>(
        'SELECT message_id FROM provider_messages ORDER BY created_at',
      );
      return { row: rows[0], left, keys, dropped, purged, kept, recent, oldKey, newKey };
    });

    // Partições criadas: o mês corrente simulado e os 2 seguintes. Derrubadas: as 3 da migration
    // (todos os meses que terminaram antes do corte).
    expect(result.row).toMatchObject({ created_partitions: 3, dropped_partitions: 3 });
    expect(Number(result.row?.purged_messages)).toBe(1);
    expect(Number(result.row?.purged_provider_messages)).toBe(1);
    expect(await partitions()).toEqual(
      ['inbox_messages_default', partitionName(6), partitionName(7), partitionName(8)].sort(),
    );
    expect(result.left).toEqual([
      { id: result.kept, part: 'inbox_messages_default' },
      { id: result.recent, part: partitionName(6) },
    ]);
    const leftIds = result.left.map((r) => r.id);
    for (const id of [...result.dropped, result.purged]) expect(leftIds).not.toContain(id);
    expect(result.keys.map((k) => k.message_id)).toEqual([result.newKey]);

    // Repetir no mesmo dia não faz nada.
    const again = await asOwner(async () => {
      const { rows } = await pg.pg.query<Record<string, unknown>>(
        'SELECT * FROM app.inbox_maintenance_at($1)',
        [now.toISOString()],
      );
      return rows[0];
    });
    expect(again).toMatchObject({ created_partitions: 0, dropped_partitions: 0 });
    expect(Number(again?.purged_messages)).toBe(0);
    expect(Number(again?.purged_provider_messages)).toBe(0);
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
      tx.query('SELECT id FROM inbox_messages WHERE tenant_id = $1', [tenantId]),
    );
    expect(visible).toHaveLength(2);
    // O tenant B não vê a Inbox do tenant A (regra 3).
    const other = await db.withTenant(randomUUID(), (tx) =>
      tx.query('SELECT id FROM inbox_messages'),
    );
    expect(other).toEqual([]);
  });

  it('a aplicação roda a manutenção com o relógio do banco, nunca com um relógio dado', async () => {
    await expect(
      db.withTenant(tenantId, (tx) => tx.query('SELECT * FROM app.inbox_maintenance_at(now())')),
    ).rejects.toThrow(/permission denied/);
    const result = await db.maintainInbox();
    // As partições do mês corrente e dos 2 seguintes, derrubadas no teste anterior, voltam.
    expect(result.createdPartitions).toBe(3);
    expect(result).toMatchObject({ droppedPartitions: 0 });
    expect(await partitions()).toContain(partitionName(0));
  });
});
