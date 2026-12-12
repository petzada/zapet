// "Pronto quando" da F8-02 (parte do banco, migration 0022): retenção por número (7/30/90) gravada
// na instância a partir do add-on do plano, limpeza em lotes que apaga só o vencido de cada
// instância (texto e mídia) e o índice de trigramas da busca em toda partição. O relógio da
// limpeza é simulado pela função interna (só o dono a executa); a aplicação chama a sem argumento.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb, type Db } from './client.js';
import { runMigrations } from './migrate.js';
import { loadMigrations } from './migrations-fs.js';
import { createSubscription, setRetentionDays } from './plans.js';
import { startTestDatabase, type TestDatabase } from './testing/pglite.js';

const DAY = 24 * 60 * 60 * 1000;
const CHAT = 'chat_Conversa00000000000001';

let counter = 0;
/** `msg_...` válido e único (22 caracteres base62). */
function messageId(): string {
  counter += 1;
  return `msg_Reten${String(counter).padStart(17, '0')}`;
}

describe('retenção por número e busca da Inbox (F8-02, D-140)', () => {
  let pg: TestDatabase;
  let db: Db;
  let instanceCounter = 0;

  /** Consulta como dono das tabelas (fora da RLS) e volta para a role da aplicação. */
  async function asOwner<T>(fn: () => Promise<T>): Promise<T> {
    await pg.pg.exec('RESET ROLE');
    try {
      return await fn();
    } finally {
      await pg.useAppRole();
    }
  }

  async function newTenant(): Promise<{ tenantId: string; projectId: string }> {
    const tenantId = randomUUID();
    return asOwner(async () => {
      await pg.pg.query('INSERT INTO tenants (id, name) VALUES ($1, $2)', [tenantId, 'Ana']);
      const { rows } = await pg.pg.query<{ id: string }>(
        `INSERT INTO projects (tenant_id, name, is_default) VALUES ($1, 'Padrão', true) RETURNING id`,
        [tenantId],
      );
      return { tenantId, projectId: String(rows[0]?.id) };
    });
  }

  async function newInstance(owner: { tenantId: string; projectId: string }): Promise<string> {
    instanceCounter += 1;
    return asOwner(async () => {
      const { rows } = await pg.pg.query<{ id: string }>(
        `INSERT INTO instances (tenant_id, project_id, mode, name, provider_instance_name)
         VALUES ($1, $2, 'live', 'Loja', $3) RETURNING id`,
        [
          owner.tenantId,
          owner.projectId,
          `zp_01JZRETEN${String(instanceCounter).padStart(16, '0')}`,
        ],
      );
      return String(rows[0]?.id);
    });
  }

  async function retentionOf(instanceId: string): Promise<number> {
    return asOwner(async () => {
      const { rows } = await pg.pg.query<{ retention_days: number }>(
        'SELECT retention_days FROM instances WHERE id = $1',
        [instanceId],
      );
      return Number(rows[0]?.retention_days);
    });
  }

  async function insertMessage(tenantId: string, instanceId: string, at: Date): Promise<string> {
    const id = messageId();
    await asOwner(() =>
      pg.pg.query(
        `INSERT INTO inbox_messages
           (tenant_id, instance_id, id, chat_id, from_me, source, type, content, created_at)
         VALUES ($1, $2, $3, $4, false, 'phone', 'text', '{"type":"text","text":"oi"}', $5)`,
        [tenantId, instanceId, id, CHAT, at.toISOString()],
      ),
    );
    return id;
  }

  async function insertMedia(tenantId: string, projectId: string, instanceId: string, at: Date) {
    const id = randomUUID();
    await asOwner(() =>
      pg.pg.query(
        `INSERT INTO media (id, tenant_id, project_id, mode, instance_id, direction, kind, r2_key,
                            created_at, expires_at)
         VALUES ($1, $2, $3, 'live', $4, 'received', 'image', $5, $6, $7)`,
        [
          id,
          tenantId,
          projectId,
          instanceId,
          `inbound-media/${id}`,
          at.toISOString(),
          new Date(at.getTime() + 7 * DAY).toISOString(),
        ],
      ),
    );
    return id;
  }

  async function remaining(instanceId: string): Promise<string[]> {
    return asOwner(async () => {
      const { rows } = await pg.pg.query<{ id: string }>(
        'SELECT id FROM inbox_messages WHERE instance_id = $1 ORDER BY id',
        [instanceId],
      );
      return rows.map((r) => r.id);
    });
  }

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

  it('a instância nasce com a retenção do plano e segue o add-on (todos os números do plano)', async () => {
    const solo = await newTenant();
    // Sem assinatura: a base de 7 dias.
    expect(await retentionOf(await newInstance(solo))).toBe(7);

    const owner = await newTenant();
    await createSubscription(db, owner.tenantId, { plan: 'api', quantity: 2, retentionDays: 30 });
    const a = await newInstance(owner);
    const b = await newInstance(owner);
    expect([await retentionOf(a), await retentionOf(b)]).toEqual([30, 30]);

    await setRetentionDays(db, owner.tenantId, 90);
    expect([await retentionOf(a), await retentionOf(b)]).toEqual([90, 90]);
    // Outro tenant não muda.
    expect(await retentionOf(await newInstance(solo))).toBe(7);
  });

  it('a mídia recebida segue a retenção da instância (reduzir vence, aumentar estende)', async () => {
    const owner = await newTenant();
    await createSubscription(db, owner.tenantId, { plan: 'api', quantity: 1, retentionDays: 30 });
    const instance = await newInstance(owner);
    const now = Date.now();
    const old = await insertMedia(
      owner.tenantId,
      owner.projectId,
      instance,
      new Date(now - 10 * DAY),
    );
    const fresh = await insertMedia(owner.tenantId, owner.projectId, instance, new Date(now - DAY));
    const expiresOf = async (id: string) =>
      asOwner(async () => {
        const { rows } = await pg.pg.query<{ expires_at: Date }>(
          'SELECT expires_at FROM media WHERE id = $1',
          [id],
        );
        return new Date(rows[0]?.expires_at ?? 0).getTime();
      });

    // 30 dias: as duas ainda valem (a de 10 dias tinha vencido nos 7 da inserção e não volta).
    await setRetentionDays(db, owner.tenantId, 90);
    expect(await expiresOf(fresh)).toBe(now - DAY + 90 * DAY);
    expect(await expiresOf(old)).toBe(now - 10 * DAY + 7 * DAY);

    // 7 dias: a recente segue os 7 dias da data dela.
    await setRetentionDays(db, owner.tenantId, 7);
    expect(await expiresOf(fresh)).toBe(now - DAY + 7 * DAY);
    const expired = (await db.expiredMedia(1000)).map((m) => m.mediaId);
    expect(expired).toContain(old);
    expect(expired).not.toContain(fresh);
  });

  it('limpeza em lotes: apaga só o que passou do corte de cada instância', async () => {
    const now = new Date();
    const ago = (days: number) => new Date(now.getTime() - days * DAY - 60_000);

    const ownerA = await newTenant();
    await createSubscription(db, ownerA.tenantId, { plan: 'api', quantity: 1 });
    const seven = await newInstance(ownerA);
    const ownerB = await newTenant();
    await createSubscription(db, ownerB.tenantId, { plan: 'api', quantity: 1, retentionDays: 30 });
    const thirty = await newInstance(ownerB);
    const ownerC = await newTenant();
    await createSubscription(db, ownerC.tenantId, { plan: 'api', quantity: 1, retentionDays: 90 });
    const ninety = await newInstance(ownerC);

    const sevenKept = [await insertMessage(ownerA.tenantId, seven, ago(6))];
    await insertMessage(ownerA.tenantId, seven, ago(8));
    await insertMessage(ownerA.tenantId, seven, ago(20));
    const thirtyKept = [
      await insertMessage(ownerB.tenantId, thirty, ago(8)),
      await insertMessage(ownerB.tenantId, thirty, ago(20)),
    ];
    await insertMessage(ownerB.tenantId, thirty, ago(40));
    const ninetyKept = [
      await insertMessage(ownerC.tenantId, ninety, ago(8)),
      await insertMessage(ownerC.tenantId, ninety, ago(40)),
    ];

    // Lote de 1: apaga uma de cada vez; o lote cheio diz que pode haver mais.
    const first = await asOwner(async () => {
      const { rows } = await pg.pg.query<{ n: string }>(
        'SELECT app.inbox_retention_purge_at($1, 1) AS n',
        [now.toISOString()],
      );
      return Number(rows[0]?.n);
    });
    expect(first).toBe(1);
    const rest = await asOwner(async () => {
      const { rows } = await pg.pg.query<{ n: string }>(
        'SELECT app.inbox_retention_purge_at($1, 1000) AS n',
        [now.toISOString()],
      );
      return Number(rows[0]?.n);
    });
    // As outras instâncias dos testes anteriores não têm mensagem: só as 3 vencidas daqui.
    expect(first + rest).toBe(3);

    expect(await remaining(seven)).toEqual(sevenKept.sort());
    expect(await remaining(thirty)).toEqual(thirtyKept.sort());
    expect(await remaining(ninety)).toEqual(ninetyKept.sort());
  });

  it('a aplicação roda a limpeza com o relógio do banco, nunca com um relógio dado', async () => {
    const tenantId = randomUUID();
    await expect(
      db.withTenant(tenantId, (tx) =>
        tx.query("SELECT app.inbox_retention_purge_at(now() + interval '1 year', 10)"),
      ),
    ).rejects.toThrow(/permission denied/);
    await expect(db.purgeInboxRetention(100)).resolves.toBe(0);
  });

  it('o índice de trigramas da busca existe na mãe e em toda partição mensal', async () => {
    const result = await asOwner(async () => {
      const { rows: parts } = await pg.pg.query<{ relname: string }>(
        `SELECT c.relname FROM pg_inherits i JOIN pg_class c ON c.oid = i.inhrelid
          WHERE i.inhparent = 'public.inbox_messages'::regclass`,
      );
      const { rows: indexed } = await pg.pg.query<{ tablename: string }>(
        `SELECT tablename FROM pg_indexes
          WHERE schemaname = 'public' AND indexdef LIKE '%gin_trgm_ops%'
            AND indexdef LIKE '%inbox_search_text%'`,
      );
      return { parts: parts.map((p) => p.relname), indexed: indexed.map((r) => r.tablename) };
    });
    expect(result.indexed).toContain('inbox_messages');
    for (const part of result.parts) expect(result.indexed).toContain(part);

    // A expressão pesquisável: texto e legenda, em minúsculas.
    const text = await asOwner(async () => {
      const { rows } = await pg.pg.query<{ t: string }>(
        `SELECT app.inbox_search_text('{"type":"image","image":{"caption":"Promoção DE Natal"}}') AS t`,
      );
      return rows[0]?.t;
    });
    expect(text).toBe('promoção de natal');
  });
});
