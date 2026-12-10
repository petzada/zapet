// Middleware Bearer da API pública `/v1` (D-18, D-57, D-76): `Authorization: Bearer zp_..._...`
// vira tenant + projeto + modo para as rotas seguintes.
//
// - Key ausente, malformada, desconhecida ou revogada: `401 invalid_api_key`, com a mesma
//   resposta para todos os casos (não dá para sondar se uma key existe ou foi revogada).
// - A key nunca é logada nem guardada: só o SHA-256 sai do Worker, para o banco, pela função
//   `app.resolve_api_key` (SECURITY DEFINER, roda antes de se saber o tenant).
// - A key dá acesso total ao projeto dela e a nada fora dele (D-76): as rotas filtram por
//   `tenant_id` e `project_id` de `c.get('apiKey')`, e `assertSameProject` fecha o resto.
import { connectionStringFromEnv, createDb, type Db, openSql } from '@zapet/db';
import type { MiddlewareHandler } from 'hono';
import { executionContext } from '../dashboard/session.js';
import type { Env } from '../env.js';
import { ApiError } from '../errors.js';
import { type ApiKeyMode, hashApiKey, parseApiKey } from './token.js';

/** O que a key autenticada libera para a requisição. */
export interface ApiKeyAuth {
  /** Uuid interno da key (`key_...` na API). */
  readonly keyId: string;
  readonly tenantId: string;
  /** Uuid interno do único projeto que a key alcança. */
  readonly projectId: string;
  readonly mode: ApiKeyMode;
  /** Situação da conta. Quem bloqueia o quê na suspensão são as rotas (D-42: teste segue). */
  readonly tenantStatus: 'active' | 'suspended';
}

export interface ApiKeyVariables {
  apiKey: ApiKeyAuth;
  /** Banco da requisição, já aberto; fecha sozinho ao fim dela. */
  db: Db;
}

export type ApiKeyEnv = { Bindings: Env; Variables: ApiKeyVariables };

/** `last_used_at` é gravado no máximo uma vez por minuto por key: leitura não vira escrita. */
export const LAST_USED_RESOLUTION_SECONDS = 60;
/** Keys lembradas por isolate para pular o UPDATE do último uso (o banco segue sendo o juiz). */
const TOUCH_MEMORY_LIMIT = 1000;
/** `keyId` → quando este isolate gravou o último uso dela (ms). */
const recentlyTouched = new Map<string, number>();
/** Conexões por requisição: o pool de verdade é o Hyperdrive. */
const MAX_CONNECTIONS = 2;
const BEARER_RE = /^Bearer[ \t]+(\S+)[ \t]*$/i;

export interface ApiKeyAuthOptions {
  /** Erro ao gravar `last_used_at` (só metadados; nunca a key). Padrão: ignora. */
  readonly onTouchError?: (error: unknown) => void;
}

export function apiKeyAuth(options: ApiKeyAuthOptions = {}): MiddlewareHandler<ApiKeyEnv> {
  return async (c, next) => {
    const key = bearerKey(c.req.header('Authorization'));
    const mode = key ? parseApiKey(key) : null;
    if (!key || !mode) throw invalidApiKey();
    const hash = await hashApiKey(key);

    const db = createDb({ sql: openSql(connectionStringFromEnv(c.env ?? {}), MAX_CONNECTIONS) });
    let authenticated: ApiKeyAuth | null = null;
    try {
      const resolved = await db.resolveApiKey(hash);
      // O modo gravado sempre bate com o prefixo; conferir de novo custa nada.
      if (!resolved || resolved.mode !== mode) throw invalidApiKey();
      authenticated = {
        keyId: resolved.apiKeyId,
        tenantId: resolved.tenantId,
        projectId: resolved.projectId,
        mode: resolved.mode,
        tenantStatus: resolved.tenantStatus,
      };
      c.set('apiKey', authenticated);
      c.set('db', db);
      await next();
    } finally {
      const touched = authenticated;
      const closing = (async () => {
        if (touched && shouldTouch(touched.keyId, Date.now())) {
          await touchLastUsed(db, touched).catch((error: unknown) => options.onTouchError?.(error));
        }
        await db.end();
      })();
      const ctx = executionContext(c);
      if (ctx) ctx.waitUntil(closing);
      else await closing;
    }
  };
}

/**
 * Recurso de outro projeto vira `404 not_found`, como um recurso que não existe: a key de um
 * projeto não alcança outro, nem para saber que ele existe (D-76).
 */
export function assertSameProject(auth: ApiKeyAuth, resourceProjectId: string): void {
  if (resourceProjectId !== auth.projectId) {
    throw new ApiError('not_found', {
      detail: 'O recurso não existe no projeto desta key.',
      hint: 'Cada key alcança só o projeto dela. Use a key do projeto certo.',
    });
  }
}

function bearerKey(header: string | undefined): string | null {
  if (!header) return null;
  const match = BEARER_RE.exec(header);
  return match?.[1] ?? null;
}

/**
 * Caminho quente: dentro do mesmo isolate, a mesma key só tenta gravar o último uso uma vez por
 * janela. Sem isso, toda requisição abriria uma transação a mais no banco (mesmo sem linha
 * alterada). Entre isolates, o `WHERE` do UPDATE continua limitando a uma escrita por minuto.
 */
function shouldTouch(keyId: string, now: number): boolean {
  const last = recentlyTouched.get(keyId);
  if (last !== undefined && now - last < LAST_USED_RESOLUTION_SECONDS * 1000) return false;
  if (recentlyTouched.size >= TOUCH_MEMORY_LIMIT) recentlyTouched.clear();
  recentlyTouched.set(keyId, now);
  return true;
}

async function touchLastUsed(db: Db, auth: ApiKeyAuth): Promise<void> {
  await db.withTenant(auth.tenantId, (tx) =>
    tx.query(
      `UPDATE api_keys SET last_used_at = now()
        WHERE tenant_id = $1 AND id = $2 AND revoked_at IS NULL
          AND (last_used_at IS NULL
               OR last_used_at < now() - make_interval(secs => $3::int))`,
      [auth.tenantId, auth.keyId, LAST_USED_RESOLUTION_SECONDS],
    ),
  );
}

function invalidApiKey(): ApiError {
  return new ApiError('invalid_api_key', {
    detail: 'A key não foi enviada, não existe ou foi revogada.',
    hint: 'Envie `Authorization: Bearer zp_test_...` com uma key ativa do painel, em API keys.',
  });
}
