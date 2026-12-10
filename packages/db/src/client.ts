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

export interface Db {
  /**
   * Abre uma transação curta, faz `SET LOCAL app.tenant_id` e roda `fn` nela (D-56, D-121).
   * A RLS só deixa passar linhas do tenant; o filtro por `tenant_id` na consulta continua
   * obrigatório (PLANO.md §1.2, regra 3).
   */
  withTenant<T>(tenantId: string, fn: (tx: TenantTx) => Promise<T>): Promise<T>;
  /** Busca uma API key pelo hash (SHA-256 em hex), antes de se saber o tenant. */
  resolveApiKey(keyHash: string): Promise<ResolvedApiKey | null>;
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
  connectionString: string;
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

export function createDb(options: DbOptions): Db {
  const sql = postgres(options.connectionString, {
    max: options.max ?? 5,
    // Evita a consulta extra de tipos a cada conexão nova (recomendado com Hyperdrive).
    fetch_types: false,
    onnotice: false,
  });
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
