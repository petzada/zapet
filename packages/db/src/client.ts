import postgres from 'postgres';

/** Linha devolvida por uma consulta. */
export type Row = Record<string, unknown>;

/** O que o código de dados recebe dentro de `withTenant`: só consultas parametrizadas. */
export interface TenantTx {
  query<T extends Row = Row>(text: string, params?: readonly unknown[]): Promise<T[]>;
}

/** Medição de uma transação de tenant (D-121). Não leva SQL nem parâmetros: nada de conteúdo. */
export interface TxTiming {
  durationMs: number;
  ok: boolean;
}

export interface ResolvedApiKey {
  apiKeyId: string;
  tenantId: string;
  projectId: string;
  mode: 'live' | 'test';
  tenantStatus: 'active' | 'suspended';
}

/** Instância de produção achada pela referência opaca no fornecedor (`zp_<ulid>`). */
export interface ResolvedProviderInstance {
  instanceId: string;
  tenantId: string;
  projectId: string;
  mode: 'live' | 'test';
}

/** Link de conexão achado pelo hash do token (F3-05), antes de se saber o tenant. */
export interface ResolvedConnectLink {
  linkId: string;
  tenantId: string;
  tenantStatus: 'active' | 'suspended';
}

/** Membro da conta ligado a uma identidade de login (Better Auth, D-57). */
export interface ResolvedAuthUser {
  userId: string;
  tenantId: string;
  role: 'owner' | 'admin' | 'member';
  tenantStatus: 'active' | 'suspended';
}

export interface SignupConsentInput {
  /** E-mail do cadastro por link mágico; `null` no Google (o vínculo é pelo id). */
  email: string | null;
  termsVersion: string;
  /** Validade do aceite pendente, em segundos. */
  ttlSeconds: number;
}

export interface WaitlistJoinInput {
  /** E-mail já validado; é gravado em minúsculas. */
  email: string;
  /** Versão do texto de aceite (LGPD) que a pessoa marcou. */
  consentVersion: string;
}

export interface WaitlistJoinResult {
  /** `true` se a inscrição nasceu agora; `false` se o e-mail já estava na lista. */
  created: boolean;
  /** Quando o e-mail entrou na lista. */
  joinedAt: Date;
}

/** Resultado da manutenção diária do log de entregas dos webhooks (F2-11). */
export interface WebhookMaintenanceResult {
  /** Partições mensais criadas (mês corrente e os 2 seguintes). */
  createdPartitions: number;
  /** Partições mensais derrubadas por terem saído inteiras da janela de 30 dias. */
  droppedPartitions: number;
  /** Entregas apagadas fora das partições derrubadas (passaram dos 30 dias). */
  purgedRows: number;
  /** Entregas do backlog de endpoint pausado que passaram das 72 h (D-93.9). */
  expiredRows: number;
}

/** Resultado da manutenção diária da Inbox (F3-06, D-20). */
export interface InboxMaintenanceResult {
  /** Partições mensais criadas (mês corrente e os 2 seguintes). */
  createdPartitions: number;
  /** Partições mensais derrubadas por terem saído inteiras da janela de 90 dias. */
  droppedPartitions: number;
  /** Mensagens apagadas fora das partições derrubadas (passaram dos 90 dias). */
  purgedMessages: number;
  /** Linhas do dedupe por `key.id` (`provider_messages`) que passaram dos 90 dias. */
  purgedProviderMessages: number;
}

/** Mídia vencida (F3-07), para o expurgo apagar o objeto no R2 e depois a linha. */
export interface ExpiredMedia {
  mediaId: string;
  tenantId: string;
  r2Key: string;
}

export interface Db {
  /**
   * Abre uma transação curta, faz `SET LOCAL app.tenant_id` e roda `fn` nela (D-56, D-121).
   * A RLS só deixa passar linhas do tenant; o filtro por `tenant_id` na consulta continua
   * obrigatório (PLANO.md §1.2, regra 3).
   */
  withTenant<T>(tenantId: string, fn: (tx: TenantTx) => Promise<T>): Promise<T>;
  /** Busca uma API key pelo hash (SHA-256 em hex), antes de se saber o tenant. */
  resolveApiKey(keyHash: string): Promise<ResolvedApiKey | null>;
  /** Conta de uma identidade de login, antes de se saber o tenant. `null` se ainda não tem. */
  resolveAuthUser(authUserId: string): Promise<ResolvedAuthUser | null>;
  /**
   * Instância pela referência no fornecedor, antes de se saber o tenant (o webhook só traz a
   * referência). Devolve o tenant para abrir a transação certa; `null` se não existe.
   */
  resolveProviderInstance(providerInstanceName: string): Promise<ResolvedProviderInstance | null>;
  /**
   * Link de conexão pelo SHA-256 (hex) do token, antes de se saber o tenant (F3-05). Devolve
   * também link vencido ou cancelado; quem chama decide. `null` se o hash não existe.
   */
  resolveConnectLink(tokenHash: string): Promise<ResolvedConnectLink | null>;
  /** Grava o aceite dos termos dado no cadastro, antes de existir conta. Devolve o id. */
  recordSignupConsent(input: SignupConsentInput): Promise<string>;
  /** Entra na lista de espera, com dedupe pelo e-mail (F1-03). Não há tenant aqui. */
  joinWaitlist(input: WaitlistJoinInput): Promise<WaitlistJoinResult>;
  /**
   * Manutenção do log de entregas dos webhooks (F2-11, D-93.9, D-93.17): cria as partições
   * mensais, aplica a retenção de 30 dias e expira o backlog com mais de 72 h. Para todos os
   * tenants, pela função `SECURITY DEFINER` do banco; rodar uma vez por dia (Cron).
   */
  maintainWebhookDeliveries(): Promise<WebhookMaintenanceResult>;
  /**
   * Manutenção da Inbox (F3-06, D-20): cria as partições mensais de `inbox_messages`, derruba as
   * que saíram inteiras dos 90 dias e apaga o resto que passou deles. Para todos os tenants,
   * pela função `SECURITY DEFINER` do banco; rodar uma vez por dia (Cron).
   */
  maintainInbox(): Promise<InboxMaintenanceResult>;
  /**
   * Um lote da limpeza da Inbox pela retenção de cada instância (F8-02, D-140): apaga até
   * `limit` (1 a 10.000) mensagens que passaram do corte da própria instância (7 ou 30 dias; o
   * teto de 90 é das partições, em `maintainInbox`). Devolve quantas apagou; quem chama repete
   * enquanto vier o lote cheio. Para todos os tenants, pela função `SECURITY DEFINER` do banco.
   */
  purgeInboxRetention(limit: number): Promise<number>;
  /**
   * Mídia hospedada que passou do prazo (F3-07, D-23, D-140), dos tenants todos, as que venceram
   * primeiro, até `limit` (1 a 1000). Não apaga: quem chama apaga o objeto no R2 e depois a linha
   * dentro de `withTenant`. Pela função `SECURITY DEFINER` do banco (Cron diário).
   */
  expiredMedia(limit: number): Promise<ExpiredMedia[]>;
  /** `SELECT 1` fora de transação: linha de base para medir o custo da transação de tenant. */
  ping(): Promise<void>;
  /** Confere se a role conectada é segura para a RLS valer (D-121). */
  inspectRole(): Promise<RoleReport>;
  /** Fecha as conexões. No Worker, chamar no `ctx.waitUntil` ao fim da requisição. */
  end(): Promise<void>;
}

export interface RoleReport {
  role: string;
  superuser: boolean;
  bypassRls: boolean;
  /** Tabelas de `public` e `app` de que a role conectada é dona (deve ser vazio). */
  ownedTables: string[];
}

/** A RLS só protege se a role não for superuser, não tiver BYPASSRLS nem for dona das tabelas. */
export function isRoleSafe(report: RoleReport): boolean {
  return !report.superuser && !report.bypassRls && report.ownedTables.length === 0;
}

export interface DbOptions {
  /** Conexão nova. Ignorada quando `sql` vem pronto. */
  connectionString?: string;
  /**
   * Cliente postgres.js já aberto, para dividir a conexão com outra biblioteca na mesma
   * requisição (ex.: o Better Auth via Kysely). O `end()` do `Db` fecha esse cliente também.
   */
  sql?: postgres.Sql;
  /** Conexões no pool. Com Hyperdrive, o pool de verdade fica no Hyperdrive. */
  max?: number;
  /** Recebe a duração de cada transação de tenant (medição de latência da D-121). */
  onTransaction?: (timing: TxTiming) => void;
}

/** Bindings e variáveis de onde sai a conexão. Nenhum valor real mora no código (D-110). */
export interface DbEnv {
  /** Binding do Hyperdrive no wrangler (`hyperdrive: [{ binding: "HYPERDRIVE", id: ... }]`). */
  HYPERDRIVE?: { connectionString: string };
  /** Alternativa fora do Worker (testes locais, scripts). */
  DATABASE_URL?: string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const KEY_HASH = /^[0-9a-f]{64}$/;
/** Mesmo formato do `CHECK` de `instances.provider_instance_name` (migration 0001). */
const PROVIDER_INSTANCE_NAME = /^zp_[A-Za-z0-9._-]{1,37}$/;

export function isUuid(value: string): boolean {
  return UUID.test(value);
}

/** Hyperdrive primeiro; `DATABASE_URL` só quando não há binding. */
export function connectionStringFromEnv(env: DbEnv): string {
  const fromHyperdrive = env.HYPERDRIVE?.connectionString;
  if (fromHyperdrive) return fromHyperdrive;
  if (env.DATABASE_URL) return env.DATABASE_URL;
  throw new Error('db: sem conexão configurada (binding HYPERDRIVE ou DATABASE_URL)');
}

export function createDbFromEnv(env: DbEnv, options: Omit<DbOptions, 'connectionString'> = {}): Db {
  return createDb({ ...options, connectionString: connectionStringFromEnv(env) });
}

function requireConnectionString(options: DbOptions): string {
  if (!options.connectionString) throw new Error('db: sem connectionString nem sql');
  return options.connectionString;
}

/** Cliente postgres.js com a configuração do Zapet (a mesma de `createDb`). */
export function openSql(
  connectionString: string,
  max = 5,
  extra: Omit<postgres.Options<Record<string, postgres.PostgresType>>, 'max'> = {},
): postgres.Sql {
  return postgres(connectionString, {
    // Evita a consulta extra de tipos a cada conexão nova (recomendado com Hyperdrive).
    fetch_types: false,
    onnotice: false,
    ...extra,
    max,
  }) as unknown as postgres.Sql;
}

export function createDb(options: DbOptions): Db {
  const sql = options.sql ?? openSql(requireConnectionString(options), options.max);
  const onTransaction = options.onTransaction;

  return {
    async withTenant<T>(tenantId: string, fn: (tx: TenantTx) => Promise<T>): Promise<T> {
      if (!isUuid(tenantId)) throw new Error('db: tenantId inválido');
      const started = performance.now();
      let ok = false;
      try {
        const result = await sql.begin(async (tx) => {
          // set_config(..., true) é o `SET LOCAL` parametrizável: vale só até o fim da transação.
          await tx.unsafe("SELECT set_config('app.tenant_id', $1, true)", [tenantId]);
          return fn({
            query: async <R extends Row = Row>(text: string, params: readonly unknown[] = []) =>
              (await tx.unsafe(text, [...params] as never[])) as unknown as R[],
          });
        });
        ok = true;
        return result as T;
      } finally {
        onTransaction?.({ durationMs: performance.now() - started, ok });
      }
    },

    async resolveApiKey(keyHash: string): Promise<ResolvedApiKey | null> {
      if (!KEY_HASH.test(keyHash)) return null;
      const rows = await sql.unsafe(
        'SELECT api_key_id, tenant_id, project_id, mode, tenant_status FROM app.resolve_api_key($1)',
        [keyHash],
      );
      const row = rows[0];
      if (!row) return null;
      return {
        apiKeyId: row.api_key_id as string,
        tenantId: row.tenant_id as string,
        projectId: row.project_id as string,
        mode: row.mode as ResolvedApiKey['mode'],
        tenantStatus: row.tenant_status as ResolvedApiKey['tenantStatus'],
      };
    },

    async resolveAuthUser(authUserId: string): Promise<ResolvedAuthUser | null> {
      if (!isUuid(authUserId)) return null;
      const rows = await sql.unsafe(
        'SELECT user_id, tenant_id, role, tenant_status FROM app.resolve_auth_user($1)',
        [authUserId],
      );
      const row = rows[0];
      if (!row) return null;
      return {
        userId: row.user_id as string,
        tenantId: row.tenant_id as string,
        role: row.role as ResolvedAuthUser['role'],
        tenantStatus: row.tenant_status as ResolvedAuthUser['tenantStatus'],
      };
    },

    async resolveProviderInstance(name: string): Promise<ResolvedProviderInstance | null> {
      if (!PROVIDER_INSTANCE_NAME.test(name)) return null;
      const rows = await sql.unsafe(
        'SELECT instance_id, tenant_id, project_id, mode FROM app.resolve_provider_instance($1)',
        [name],
      );
      const row = rows[0];
      if (!row) return null;
      return {
        instanceId: row.instance_id as string,
        tenantId: row.tenant_id as string,
        projectId: row.project_id as string,
        mode: row.mode as ResolvedProviderInstance['mode'],
      };
    },

    async resolveConnectLink(tokenHash: string): Promise<ResolvedConnectLink | null> {
      if (!KEY_HASH.test(tokenHash)) return null;
      const rows = await sql.unsafe(
        'SELECT link_id, tenant_id, tenant_status FROM app.resolve_connect_link($1)',
        [tokenHash],
      );
      const row = rows[0];
      if (!row) return null;
      return {
        linkId: row.link_id as string,
        tenantId: row.tenant_id as string,
        tenantStatus: row.tenant_status as ResolvedConnectLink['tenantStatus'],
      };
    },

    async recordSignupConsent(input: SignupConsentInput): Promise<string> {
      const [row] = await sql.unsafe('SELECT app.record_signup_consent($1, $2, $3) AS id', [
        input.email,
        input.termsVersion,
        Math.trunc(input.ttlSeconds),
      ]);
      return String(row?.id);
    },

    async joinWaitlist(input: WaitlistJoinInput): Promise<WaitlistJoinResult> {
      // Duas inscrições simultâneas do mesmo e-mail: a que perde o `ON CONFLICT` pode não
      // enxergar a outra no mesmo comando. A 2ª tentativa já enxerga.
      for (let attempt = 0; attempt < 2; attempt++) {
        const [row] = await sql.unsafe('SELECT joined_at, created FROM app.join_waitlist($1, $2)', [
          input.email,
          input.consentVersion,
        ]);
        if (row) {
          return { created: row.created === true, joinedAt: new Date(row.joined_at as string) };
        }
      }
      throw new Error('db: join_waitlist sem resultado');
    },

    async maintainWebhookDeliveries(): Promise<WebhookMaintenanceResult> {
      const [row] = await sql.unsafe(
        `SELECT created_partitions, dropped_partitions, purged_rows, expired_rows
           FROM app.maintain_webhook_deliveries()`,
      );
      return {
        createdPartitions: Number(row?.created_partitions ?? 0),
        droppedPartitions: Number(row?.dropped_partitions ?? 0),
        purgedRows: Number(row?.purged_rows ?? 0),
        expiredRows: Number(row?.expired_rows ?? 0),
      };
    },

    async maintainInbox(): Promise<InboxMaintenanceResult> {
      const [row] = await sql.unsafe(
        `SELECT created_partitions, dropped_partitions, purged_messages, purged_provider_messages
           FROM app.maintain_inbox()`,
      );
      return {
        createdPartitions: Number(row?.created_partitions ?? 0),
        droppedPartitions: Number(row?.dropped_partitions ?? 0),
        purgedMessages: Number(row?.purged_messages ?? 0),
        purgedProviderMessages: Number(row?.purged_provider_messages ?? 0),
      };
    },

    async purgeInboxRetention(limit: number): Promise<number> {
      const [row] = await sql.unsafe('SELECT app.purge_inbox_retention($1) AS purged', [
        Math.trunc(limit),
      ]);
      return Number(row?.purged ?? 0);
    },

    async expiredMedia(limit: number): Promise<ExpiredMedia[]> {
      const rows = await sql.unsafe(
        'SELECT media_id, tenant_id, r2_key FROM app.expired_media($1)',
        [Math.trunc(limit)],
      );
      return rows.map((row) => ({
        mediaId: String(row.media_id),
        tenantId: String(row.tenant_id),
        r2Key: String(row.r2_key),
      }));
    },

    async ping(): Promise<void> {
      await sql.unsafe('SELECT 1');
    },

    async inspectRole(): Promise<RoleReport> {
      const [role] = await sql.unsafe(
        `SELECT current_user AS role, r.rolsuper AS superuser, r.rolbypassrls AS bypass_rls
           FROM pg_catalog.pg_roles r WHERE r.rolname = current_user`,
      );
      const owned = await sql.unsafe(
        `SELECT schemaname || '.' || tablename AS name FROM pg_catalog.pg_tables
          WHERE schemaname IN ('public', 'app')
            AND pg_catalog.pg_has_role(current_user, tableowner, 'USAGE')
          ORDER BY 1`,
      );
      return {
        role: String(role?.role),
        superuser: role?.superuser === true,
        bypassRls: role?.bypass_rls === true,
        ownedTables: owned.map((r) => String(r.name)),
      };
    },

    async end(): Promise<void> {
      await sql.end({ timeout: 5 });
    },
  };
}
