import { createHash, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { measureTenantLatency } from './bench.js';
import { createDb, type Db, isRoleSafe, type TxTiming } from './client.js';
import { runMigrations } from './migrate.js';
import { loadMigrations } from './migrations-fs.js';
import { startTestDatabase, type TestDatabase } from './testing/pglite.js';

const TABLES = [
  'tenants',
  'users',
  'projects',
  'api_keys',
  'instances',
  'mcp_authorizations',
  'terms_acceptances',
  'subscriptions',
  'extra_purchases',
  'webhook_endpoints',
  'webhook_deliveries',
  'funnel_events',
  'chats',
  'provider_messages',
  'instance_connections',
  'inbox_messages',
  'connect_links',
  'media',
  'agents',
  'abuse_signals',
  'abuse_pauses',
  'agent_conversations',
  'agent_runs',
  'agent_clients_served',
  'agent_usage_monthly',
  'agent_knowledge_documents',
  'agent_knowledge_chunks',
  'agent_integrations',
  'agent_leads',
  'team_invites',
  'connect_brands',
  'connect_subdomains',
] as const;

interface Seed {
  tenantId: string;
  projectId: string;
  instanceId: string;
  apiKey: string;
  /** Token em claro do link de conexão (F3-05); no banco só fica o hash. */
  connectToken: string;
}

const hash = (key: string) => createHash('sha256').update(key).digest('hex');

async function seedTenant(db: Db, name: string): Promise<Seed> {
  const tenantId = randomUUID();
  const apiKey = `zp_test_${randomUUID().replaceAll('-', '')}`;
  return db.withTenant(tenantId, async (tx) => {
    await tx.query('INSERT INTO tenants (id, name) VALUES ($1, $2)', [tenantId, name]);
    const [user] = await tx.query<{ id: string }>(
      'INSERT INTO users (tenant_id, email, role) VALUES ($1, $2, $3) RETURNING id',
      [tenantId, `dono@${name}.test`, 'owner'],
    );
    await tx.query(
      `INSERT INTO terms_acceptances (tenant_id, user_id, terms_version, accepted_at, context)
       VALUES ($1, $2, $3, now(), 'signup')`,
      [tenantId, user?.id, '2026-12-10'],
    );
    const [project] = await tx.query<{ id: string }>(
      'INSERT INTO projects (tenant_id, name, is_default) VALUES ($1, $2, true) RETURNING id',
      [tenantId, 'Padrão'],
    );
    const projectId = String(project?.id);
    await tx.query(
      'INSERT INTO api_keys (tenant_id, project_id, mode, prefix, key_hash) VALUES ($1, $2, $3, $4, $5)',
      [tenantId, projectId, 'test', apiKey.slice(0, 12), hash(apiKey)],
    );
    const [instance] = await tx.query<{ id: string }>(
      'INSERT INTO instances (tenant_id, project_id, mode, name) VALUES ($1, $2, $3, $4) RETURNING id',
      [tenantId, projectId, 'test', 'Loja'],
    );
    // Estado da tradução de eventos do fornecedor (F3-03, migration 0006).
    const chatId = `chat_${name.padEnd(22, '0').slice(0, 22)}`;
    await tx.query(
      `INSERT INTO chats (tenant_id, instance_id, id, type, phone, address)
       VALUES ($1, $2, $3, 'user', '+5511900001111', '5511900001111@s.whatsapp.net')`,
      [tenantId, instance?.id, chatId],
    );
    await tx.query(
      `INSERT INTO provider_messages
         (tenant_id, instance_id, provider_message_id, message_id, chat_id, from_me, source, state)
       VALUES ($1, $2, 'EXEMPLO1', $3, $4, false, 'phone', 'received')`,
      [tenantId, instance?.id, `msg_${name.padEnd(22, '0').slice(0, 22)}`, chatId],
    );
    // Inbox (F3-06, migration 0011): tabela particionada, entra pela tabela-mãe.
    await tx.query(
      `INSERT INTO inbox_messages
         (tenant_id, instance_id, id, chat_id, from_me, source, type, created_at)
       VALUES ($1, $2, $3, $4, false, 'phone', 'text', now())`,
      [tenantId, instance?.id, `msg_${name.padEnd(22, '0').slice(0, 22)}`, chatId],
    );
    await tx.query(
      'INSERT INTO instance_connections (tenant_id, instance_id, connected) VALUES ($1, $2, false)',
      [tenantId, instance?.id],
    );
    await tx.query('INSERT INTO subscriptions (tenant_id, plan, quantity) VALUES ($1, $2, 1)', [
      tenantId,
      'api',
    ]);
    await tx.query(
      `INSERT INTO extra_purchases (tenant_id, method, amount_cents, charge_key, expires_at)
       VALUES ($1, 'card', 3700, $2, now() + interval '1 hour')`,
      [tenantId, `zapet:extra:${name}:1`],
    );
    const [endpoint] = await tx.query<{ id: string }>(
      `INSERT INTO webhook_endpoints
         (tenant_id, project_id, mode, url, secret_ciphertext, secret_prefix)
       VALUES ($1, $2, 'test', 'https://exemplo.com/hook', 'v1:iv:cifrado', 'whsec_abcd')
       RETURNING id`,
      [tenantId, projectId],
    );
    await tx.query(
      `INSERT INTO webhook_deliveries
         (tenant_id, endpoint_id, event_id, event_type, event_created_at, payload)
       VALUES ($1, $2, $3, 'message.received', now(), '{}')`,
      [tenantId, endpoint?.id, `evt_${name}1`],
    );
    // Link de conexão (F3-05, migration 0013).
    const connectToken = randomUUID().replaceAll('-', '');
    await tx.query(
      `INSERT INTO connect_links (tenant_id, instance_id, token_hash, expires_at)
       VALUES ($1, $2, $3, now() + interval '24 hours')`,
      [tenantId, instance?.id, hash(connectToken)],
    );
    // Autorização do MCP (F5-03, migration 0018).
    await tx.query(
      `INSERT INTO mcp_authorizations (tenant_id, project_id, user_id, mode, client_id, authorized_at)
       VALUES ($1, $2, $3, 'test', 'cliente-mcp', now())`,
      [tenantId, projectId, user?.id],
    );
    // Mídia hospedada (F3-07, migration 0015).
    await tx.query(
      `INSERT INTO media (id, tenant_id, project_id, mode, direction, kind, r2_key, expires_at)
       VALUES ($1, $2, $3, 'test', 'upload', 'image', $4, now() + interval '24 hours')`,
      [randomUUID(), tenantId, projectId, `uploads/${tenantId}/${name}`],
    );
    // Agente de IA (F8-03, migration 0019).
    const [agent] = await tx.query<{ id: string }>(
      `INSERT INTO agents (tenant_id, project_id, mode, instance_id, name, template)
       VALUES ($1, $2, 'test', $3, 'Atendimento', 'support') RETURNING id`,
      [tenantId, projectId, instance?.id],
    );
    // Kill-switch (F6-05, migration 0017): sinal e pausa automática.
    await tx.query(
      `INSERT INTO abuse_signals (tenant_id, kind, dedupe_key, instance_id, occurred_at)
       VALUES ($1, 'logged_out', $2, $3, now())`,
      [tenantId, `evt_${name}1`, instance?.id],
    );
    await tx.query(
      `INSERT INTO abuse_pauses (tenant_id, signal, observed, threshold, window_seconds)
       VALUES ($1, 'logged_out', 3, 3, 604800)`,
      [tenantId],
    );
    // Execução do agente (F8-04, migration 0024): conversa, execução, cliente atendido e uso.
    const agentChatId = `chat_${'A'.repeat(21)}${name.slice(0, 1)}`;
    await tx.query(
      `INSERT INTO agent_conversations (tenant_id, instance_id, chat_id) VALUES ($1, $2, $3)`,
      [tenantId, instance?.id, agentChatId],
    );
    await tx.query(
      `INSERT INTO agent_runs (tenant_id, instance_id, chat_id, kind, trigger_key)
       VALUES ($1, $2, $3, 'reply', $4)`,
      [tenantId, instance?.id, agentChatId, `msg_${'B'.repeat(22)}`],
    );
    await tx.query(
      `INSERT INTO agent_clients_served (tenant_id, month, instance_id, chat_id)
       VALUES ($1, '2026-12-01', $2, $3)`,
      [tenantId, instance?.id, agentChatId],
    );
    await tx.query(
      `INSERT INTO agent_usage_monthly (tenant_id, month, clients_served) VALUES ($1, '2026-12-01', 1)`,
      [tenantId],
    );
    // Ferramentas do agente (F8-05, migration 0025): base, integração e lead.
    const [doc] = await tx.query<{ id: string }>(
      `INSERT INTO agent_knowledge_documents (tenant_id, agent_id, title, source, characters)
       VALUES ($1, $2, 'Preços', 'text', 20) RETURNING id`,
      [tenantId, agent?.id],
    );
    await tx.query(
      `INSERT INTO agent_knowledge_chunks (tenant_id, agent_id, document_id, position, content, search)
       VALUES ($1, $2, $3, 0, 'Banho custa R$ 80.', to_tsvector('simple', 'Banho custa 80'))`,
      [tenantId, agent?.id, doc?.id],
    );
    await tx.query(
      `INSERT INTO agent_integrations (tenant_id, agent_id, kind, config)
       VALUES ($1, $2, 'labels', '{"labels":["quente"]}')`,
      [tenantId, agent?.id],
    );
    await tx.query(
      `INSERT INTO agent_leads (tenant_id, instance_id, chat_id, agent_id, name)
       VALUES ($1, $2, $3, $4, 'Maria')`,
      [tenantId, instance?.id, agentChatId, agent?.id],
    );
    // Extras de agência (F7-02): convite de time e marca do link.
    await tx.query(
      `INSERT INTO team_invites (tenant_id, email, role, token_hash, invited_by, expires_at)
       VALUES ($1, $2, 'member', $3, $4, now() + interval '2 days')`,
      [tenantId, `convidado@${name}.test`, hash(`convite-${tenantId}`), user?.id],
    );
    await tx.query(
      "INSERT INTO connect_brands (tenant_id, display_name, accent_color) VALUES ($1, $2, '#0e7c66')",
      [tenantId, name],
    );
    // Subdomínio da agência (F7-02b, migration 0028).
    await tx.query('INSERT INTO connect_subdomains (slug, tenant_id) VALUES ($1, $2)', [
      `agencia-${name}`,
      tenantId,
    ]);
    return { tenantId, projectId, instanceId: String(instance?.id), apiKey, connectToken };
  });
}

describe('RLS por tenant_id (D-56, D-121)', () => {
  let pg: TestDatabase;
  let db: Db;
  let a: Seed;
  let b: Seed;
  const timings: TxTiming[] = [];

  beforeAll(async () => {
    pg = await startTestDatabase();
    // A migration roda com a role dona (no PGlite, o superuser); a aplicação, com `zapet_app`.
    await runMigrations(pg.url, await loadMigrations());
    await pg.useAppRole();
    db = createDb({ connectionString: pg.url, max: 1, onTransaction: (t) => timings.push(t) });
    a = await seedTenant(db, 'a');
    b = await seedTenant(db, 'b');
  });

  afterAll(async () => {
    await db?.end();
    await pg?.stop();
  });

  it('a aplicação conecta com role que não é dona das tabelas nem ignora a RLS', async () => {
    const report = await db.inspectRole();
    expect(report).toEqual({
      role: 'zapet_app',
      superuser: false,
      bypassRls: false,
      ownedTables: [],
    });
    expect(isRoleSafe(report)).toBe(true);
  });

  it('toda tabela de tenant tem RLS ligada', async () => {
    const { rows } = await pg.pg.query<{ relname: string; relrowsecurity: boolean }>(
      `SELECT c.relname, c.relrowsecurity FROM pg_class c
         JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p') AND NOT c.relispartition
          AND (c.relname = 'tenants' OR EXISTS (
            SELECT 1 FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attname = 'tenant_id'))
        ORDER BY 1`,
    );
    expect(rows.map((r) => r.relname).sort()).toEqual([...TABLES].sort());
    expect(rows.every((r) => r.relrowsecurity)).toBe(true);
  });

  it('tenant B não lê tenant A, nem sem filtro na consulta', async () => {
    for (const table of TABLES) {
      const column = table === 'tenants' ? 'id' : 'tenant_id';
      const rows = await db.withTenant(b.tenantId, (tx) =>
        tx.query<{ owner: string }>(`SELECT ${column} AS owner FROM ${table}`),
      );
      expect(rows.length, table).toBeGreaterThan(0);
      expect(
        rows.every((r) => r.owner === b.tenantId),
        table,
      ).toBe(true);
    }
    const leak = await db.withTenant(b.tenantId, (tx) =>
      tx.query('SELECT id FROM instances WHERE id = $1', [a.instanceId]),
    );
    expect(leak).toEqual([]);
  });

  it('tenant B não escreve no tenant A', async () => {
    await expect(
      db.withTenant(b.tenantId, (tx) =>
        tx.query('INSERT INTO projects (tenant_id, name) VALUES ($1, $2)', [a.tenantId, 'intruso']),
      ),
    ).rejects.toThrow(/row-level security/);

    const changed = await db.withTenant(b.tenantId, async (tx) => [
      ...(await tx.query('UPDATE instances SET name = $1 WHERE id = $2 RETURNING id', [
        'x',
        a.instanceId,
      ])),
      ...(await tx.query('DELETE FROM projects WHERE id = $1 RETURNING id', [a.projectId])),
      ...(await tx.query('UPDATE tenants SET status = $1 WHERE id = $2 RETURNING id', [
        'suspended',
        a.tenantId,
      ])),
    ]);
    expect(changed).toEqual([]);

    // Instância do B apontando para projeto do A: barrada pela FK composta / RLS.
    await expect(
      db.withTenant(b.tenantId, (tx) =>
        tx.query(
          'INSERT INTO instances (tenant_id, project_id, mode, name) VALUES ($1, $2, $3, $4)',
          [b.tenantId, a.projectId, 'test', 'cruzada'],
        ),
      ),
    ).rejects.toThrow();
  });

  it('sem tenant na transação não aparece nenhuma linha (falha fechada)', async () => {
    for (const table of TABLES) {
      const { rows } = await pg.pg.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${table}`);
      expect(rows[0]?.n, table).toBe(0);
    }
  });

  it('o SET LOCAL não vaza para fora da transação', async () => {
    await db.withTenant(a.tenantId, (tx) => tx.query('SELECT 1'));
    const { rows } = await pg.pg.query<{ v: string | null }>(
      "SELECT current_setting('app.tenant_id', true) AS v",
    );
    expect(rows[0]?.v ?? '').toBe('');
  });

  it('erro dentro da transação desfaz tudo', async () => {
    await expect(
      db.withTenant(a.tenantId, async (tx) => {
        await tx.query('INSERT INTO projects (tenant_id, name) VALUES ($1, $2)', [
          a.tenantId,
          'p2',
        ]);
        throw new Error('falha no meio');
      }),
    ).rejects.toThrow('falha no meio');
    const rows = await db.withTenant(a.tenantId, (tx) =>
      tx.query('SELECT id FROM projects WHERE tenant_id = $1 AND name = $2', [a.tenantId, 'p2']),
    );
    expect(rows).toEqual([]);
  });

  it('rejeita tenantId que não é uuid', async () => {
    await expect(db.withTenant("x' OR true --", async () => 1)).rejects.toThrow(/tenantId/);
  });

  it('instância e key não mudam de projeto (D-105)', async () => {
    await expect(
      db.withTenant(a.tenantId, async (tx) => {
        const [p] = await tx.query<{ id: string }>(
          'INSERT INTO projects (tenant_id, name) VALUES ($1, $2) RETURNING id',
          [a.tenantId, 'outro'],
        );
        await tx.query('UPDATE instances SET project_id = $1 WHERE id = $2', [p?.id, a.instanceId]);
      }),
    ).rejects.toThrow(/immutable/);
  });

  it('só um projeto padrão por conta (D-80)', async () => {
    await expect(
      db.withTenant(a.tenantId, (tx) =>
        tx.query('INSERT INTO projects (tenant_id, name, is_default) VALUES ($1, $2, true)', [
          a.tenantId,
          'outro padrão',
        ]),
      ),
    ).rejects.toThrow(/projects_one_default_per_tenant/);
  });

  it('resolve a API key pelo hash antes de saber o tenant', async () => {
    expect(await db.resolveApiKey(hash(a.apiKey))).toEqual({
      apiKeyId: expect.any(String),
      tenantId: a.tenantId,
      projectId: a.projectId,
      mode: 'test',
      tenantStatus: 'active',
    });
    expect(await db.resolveApiKey(hash('zp_test_inexistente'))).toBeNull();
    expect(await db.resolveApiKey('nao-e-hash')).toBeNull();

    await db.withTenant(b.tenantId, (tx) =>
      tx.query('UPDATE api_keys SET revoked_at = now() WHERE tenant_id = $1', [b.tenantId]),
    );
    expect(await db.resolveApiKey(hash(b.apiKey))).toBeNull();
  });

  it('resolve o link de conexão pelo hash do token antes de saber o tenant (F3-05)', async () => {
    expect(await db.resolveConnectLink(hash(a.connectToken))).toEqual({
      linkId: expect.any(String),
      tenantId: a.tenantId,
      tenantStatus: 'active',
    });
    expect(await db.resolveConnectLink(hash('inexistente'))).toBeNull();
    expect(await db.resolveConnectLink('nao-e-hash')).toBeNull();
    // Cancelado continua resolvendo: a página precisa dizer "este link não vale mais".
    await db.withTenant(b.tenantId, (tx) =>
      tx.query('UPDATE connect_links SET revoked_at = now() WHERE tenant_id = $1', [b.tenantId]),
    );
    expect((await db.resolveConnectLink(hash(b.connectToken)))?.tenantId).toBe(b.tenantId);
    // O tenant B não lê o link do A pela tabela.
    const leak = await db.withTenant(b.tenantId, (tx) =>
      tx.query('SELECT id FROM connect_links WHERE token_hash = $1', [hash(a.connectToken)]),
    );
    expect(leak).toEqual([]);
  });

  it('subdomínio da agência: único no Zapet, com quarentena de 30 dias depois de largado', async () => {
    const holder = (slug: string) =>
      db.withTenant(b.tenantId, (tx) =>
        tx.query<{ mine: boolean; is_current: boolean }>(
          'SELECT mine, is_current FROM app.connect_subdomain_holder($1)',
          [slug],
        ),
      );
    // B vê só que o endereço do A está ocupado: nem a linha nem o id da outra conta.
    expect(await holder('agencia-a')).toEqual([{ mine: false, is_current: true }]);
    expect(await holder('ninguem')).toEqual([]);
    await expect(
      db.withTenant(b.tenantId, (tx) =>
        tx.query('INSERT INTO connect_subdomains (slug, tenant_id) VALUES ($1, $2)', [
          'agencia-a',
          b.tenantId,
        ]),
      ),
    ).rejects.toThrow();
    for (const slug of ['ab', '-abc', 'abc-', 'a--b', 'ABC', 'a.b.c', 'x'.repeat(31)]) {
      await expect(
        db.withTenant(b.tenantId, (tx) =>
          tx.query('INSERT INTO connect_subdomains (slug, tenant_id) VALUES ($1, $2)', [
            slug,
            b.tenantId,
          ]),
        ),
        slug,
      ).rejects.toThrow();
    }

    // A larga o endereço: em quarentena, continua do A e o expurgo não apaga.
    await db.withTenant(a.tenantId, (tx) =>
      tx.query(
        `UPDATE connect_subdomains SET created_at = now() - interval '40 days',
                released_at = now() - interval '1 day' WHERE tenant_id = $1`,
        [a.tenantId],
      ),
    );
    expect(await holder('agencia-a')).toEqual([{ mine: false, is_current: false }]);
    await db.withTenant(b.tenantId, (tx) =>
      tx.query('SELECT app.purge_connect_subdomain($1)', ['agencia-a']),
    );
    expect(await holder('agencia-a')).toHaveLength(1);

    // Passados 30 dias: livre, o expurgo apaga e B pode usar.
    await db.withTenant(a.tenantId, (tx) =>
      tx.query(
        `UPDATE connect_subdomains SET released_at = now() - interval '31 days'
          WHERE tenant_id = $1`,
        [a.tenantId],
      ),
    );
    expect(await holder('agencia-a')).toEqual([]);
    await db.withTenant(b.tenantId, async (tx) => {
      await tx.query('SELECT app.purge_connect_subdomain($1)', ['agencia-a']);
      // Um atual por conta: o anterior do B vai para a quarentena.
      await tx.query(
        'UPDATE connect_subdomains SET released_at = now() WHERE tenant_id = $1 AND released_at IS NULL',
        [b.tenantId],
      );
      await tx.query('INSERT INTO connect_subdomains (slug, tenant_id) VALUES ($1, $2)', [
        'agencia-a',
        b.tenantId,
      ]);
    });
    expect(await holder('agencia-a')).toEqual([{ mine: true, is_current: true }]);
    expect(await holder('agencia-b')).toEqual([{ mine: true, is_current: false }]);
  });

  it('a role da aplicação não lê schema_migrations nem cria tabela', async () => {
    await expect(pg.pg.query('SELECT * FROM schema_migrations')).rejects.toThrow(/permission/);
    await expect(pg.pg.query('CREATE TABLE public.y (id int)')).rejects.toThrow(/permission/);
  });

  it('mede a latência de cada transação de tenant', async () => {
    expect(timings.length).toBeGreaterThan(0);
    expect(timings.every((t) => t.durationMs >= 0)).toBe(true);
    expect(timings.some((t) => !t.ok)).toBe(true);

    const report = await measureTenantLatency(db, a.tenantId, 20);
    expect(report.baseline.samples).toBe(20);
    expect(report.tenantTransaction.samples).toBe(20);
    expect(report.tenantTransaction.p50Ms).toBeGreaterThan(0);
  });
});

describe('subdomínio da agência com a conta apagada (F7-02b)', () => {
  let pg: TestDatabase;

  beforeAll(async () => {
    pg = await startTestDatabase();
    // Sem `useAppRole`: apagar a conta é operação da role dona, fora da aplicação.
    await runMigrations(pg.url, await loadMigrations());
  });

  afterAll(async () => {
    await pg?.stop();
  });

  it('o endereço atual entra na quarentena de 30 dias em vez de ficar livre na hora', async () => {
    const { rows: tenants } = await pg.pg.query<{ id: string }>(
      "INSERT INTO tenants (name) VALUES ('a'), ('b') RETURNING id",
    );
    const [a, b] = tenants.map((row) => row.id);
    await pg.pg.query(
      `INSERT INTO connect_subdomains (slug, tenant_id, released_at) VALUES
         ('agencia-a', $1, NULL), ('agencia-a-velha', $1, now())`,
      [a],
    );
    await pg.pg.query('DELETE FROM tenants WHERE id = $1', [a]);

    const { rows } = await pg.pg.query<{ slug: string; tenant_id: string | null; held: boolean }>(
      `SELECT slug, tenant_id, released_at > now() - interval '1 minute' AS held
         FROM connect_subdomains ORDER BY slug`,
    );
    expect(rows).toEqual([
      { slug: 'agencia-a', tenant_id: null, held: true },
      { slug: 'agencia-a-velha', tenant_id: null, held: true },
    ]);

    // Para a outra conta, ocupado (e não é dela); o expurgo ainda não apaga.
    await pg.pg.query("SELECT set_config('app.tenant_id', $1, false)", [b]);
    const holder = await pg.pg.query(
      'SELECT mine, is_current FROM app.connect_subdomain_holder($1)',
      ['agencia-a'],
    );
    expect(holder.rows).toEqual([{ mine: false, is_current: false }]);
    await pg.pg.query('SELECT app.purge_connect_subdomain($1)', ['agencia-a']);
    expect(
      (await pg.pg.query("SELECT 1 FROM connect_subdomains WHERE slug = 'agencia-a'")).rows,
    ).toHaveLength(1);

    // Passados 30 dias, o expurgo libera.
    await pg.pg.query(
      `UPDATE connect_subdomains SET created_at = now() - interval '40 days',
              released_at = now() - interval '31 days' WHERE slug = 'agencia-a'`,
    );
    await pg.pg.query('SELECT app.purge_connect_subdomain($1)', ['agencia-a']);
    expect(
      (await pg.pg.query("SELECT 1 FROM connect_subdomains WHERE slug = 'agencia-a'")).rows,
    ).toHaveLength(0);
  });
});
