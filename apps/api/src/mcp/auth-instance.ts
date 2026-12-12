// Better Auth e banco da requisição para o MCP (D-122.7): criados por requisição e fechados no
// fim dela (nada de conexão aberta no escopo do módulo do Worker), como em `../auth/routes.ts`.
import { createDb, type Db } from '@zapet/db';
import postgres from 'postgres';
import { type Auth, createAuth } from '../auth/better-auth.js';
import { type AuthConfig, authConfigFromEnv } from '../auth/config.js';
import { unconfiguredMailer } from '../auth/mailer.js';
import type { Env } from '../env.js';

/** Conexões por requisição: o pool de verdade é o Hyperdrive. */
const MAX_CONNECTIONS = 2;

export interface AuthInstance {
  readonly config: AuthConfig;
  readonly sql: postgres.Sql;
  readonly db: Db;
  readonly auth: Auth;
}

/** Abre o Better Auth da requisição. `null` sem a configuração do login (a rota vira 404). */
export function openAuthInstance(env: Env | undefined, requestUrl: string): AuthInstance | null {
  const config = authConfigFromEnv(env, requestUrl);
  if (!config) return null;
  const sql = postgres(config.connectionString, {
    max: MAX_CONNECTIONS,
    fetch_types: false,
    onnotice: false,
    // `bigint` (int8) como número: o limite de tentativas do Better Auth guarda milissegundos.
    types: {
      bigint: { to: 20, from: [20], parse: (v: string) => Number(v), serialize: String },
    },
  }) as unknown as postgres.Sql;
  const db = createDb({ sql });
  const auth = createAuth({ config, sql, db, mailer: unconfiguredMailer });
  return { config, sql, db, auth };
}
