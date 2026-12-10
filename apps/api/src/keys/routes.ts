// Rotas de API keys do painel (F2-03, D-57, D-80), em `/dashboard/keys`, fora da API pública
// `/v1`: quem cria e revoga keys é a sessão do painel (Better Auth, F2-01), nunca outra key.
//
// - `GET  /dashboard/keys`             → lista com prefixo visível (`?project_id=`, `?mode=`).
// - `POST /dashboard/keys`             → cria `{ mode, project_id?, name? }`; a resposta traz a
//                                        key em claro em `key`, a única vez que ela aparece.
// - `GET  /dashboard/keys/:id`         → uma key (`:id` é o id público `key_...`, D-18).
// - `POST /dashboard/keys/:id/revoke`  → revoga na hora (idempotente).
//
// Erros em problem+json pelo `onError` do app (D-21), com `code` do catálogo.
import { createDb, type Db, loadAccount } from '@zapet/db';
import { type Context, Hono } from 'hono';
import postgres from 'postgres';
import { createAuth } from '../auth/better-auth.js';
import { authConfigFromEnv } from '../auth/config.js';
import { unconfiguredMailer } from '../auth/mailer.js';
import type { Env } from '../env.js';
import { ApiError } from '../errors.js';
import { fromPublicId, toPublicId } from '../ids.js';
import { type ApiKey, createApiKey, getApiKey, listApiKeys, revokeApiKey } from './store.js';

interface KeysVariables {
  requestId: string;
  db: Db;
  tenantId: string;
}

type KeysEnv = { Bindings: Env; Variables: KeysVariables };

/** Conexões por requisição: o pool de verdade é o Hyperdrive. */
const MAX_CONNECTIONS = 2;
const MUTATING = new Set(['POST', 'PATCH', 'PUT', 'DELETE']);

export function keysRoutes(): Hono<KeysEnv> {
  const app = new Hono<KeysEnv>();

  // Sessão do painel → conta (o mesmo portão de `/dashboard/projects`). Sem login configurado,
  // a rota não existe.
  app.use(async (c, next) => {
    const config = authConfigFromEnv(c.env, c.req.url);
    if (!config) throw notFound(c.req.method, c.req.path);

    // Cookie de sessão + método que muda dado: só da origem do painel (barreira contra CSRF).
    if (MUTATING.has(c.req.method)) {
      const origin = c.req.header('Origin');
      if (!origin || !config.trustedOrigins.includes(origin)) {
        throw new ApiError('invalid_request', {
          detail: 'A origem da requisição não é o painel do Zapet.',
          hint: 'Gerencie as API keys pelo painel.',
        });
      }
    }

    const sql = postgres(config.connectionString, {
      max: MAX_CONNECTIONS,
      fetch_types: false,
      onnotice: false,
    }) as unknown as postgres.Sql;
    const db = createDb({ sql });
    try {
      const auth = createAuth({ config, sql, db, mailer: unconfiguredMailer });
      const session = await auth.api.getSession({ headers: c.req.raw.headers });
      if (!session) {
        throw new ApiError('invalid_api_key', {
          detail: 'Sessão ausente ou expirada.',
          hint: 'Entre de novo pelo painel.',
        });
      }
      const account = await loadAccount(db, session.user.id);
      if (!account) {
        throw new ApiError('invalid_api_key', {
          detail: 'Esta sessão ainda não tem conta no Zapet.',
          hint: 'Abra o painel e aceite os termos de uso para criar a conta.',
        });
      }
      c.set('db', db);
      c.set('tenantId', account.tenantId);
      await next();
    } finally {
      const closing = db.end();
      const ctx = executionContext(c);
      if (ctx) ctx.waitUntil(closing);
      else await closing;
    }
  });

  app.get('/', async (c) => {
    const keys = await listApiKeys(c.get('db'), c.get('tenantId'), {
      projectId: c.req.query('project_id') ?? null,
      mode: c.req.query('mode') ?? null,
    });
    return send(c, { data: keys.map(apiKeyBody), has_more: false });
  });

  app.post('/', async (c) => {
    const body = await readJson(c.req.raw);
    const created = await createApiKey(c.get('db'), c.get('tenantId'), {
      projectId: body.project_id,
      mode: body.mode,
      name: body.name,
    });
    // A key em claro sai só aqui. `no-store` impede que um cache intermediário a guarde.
    return send(c, { ...apiKeyBody(created.apiKey), key: created.secret }, 201);
  });

  app.get('/:id', async (c) => {
    const key = await getApiKey(c.get('db'), c.get('tenantId'), keyIdParam(c));
    return send(c, apiKeyBody(key));
  });

  app.post('/:id/revoke', async (c) => {
    const key = await revokeApiKey(c.get('db'), c.get('tenantId'), keyIdParam(c));
    return send(c, apiKeyBody(key));
  });

  return app;
}

/**
 * Id do path: só `key_...` (D-18). Malformado ou de outro recurso vira um uuid impossível, e o
 * store responde `404 not_found` como para uma key de outra conta.
 */
function keyIdParam(c: Context<KeysEnv>): string {
  return fromPublicId('key', c.req.param('id')) ?? '';
}

/**
 * Corpo de uma key na lista: só o prefixo visível, nunca o hash nem a key inteira. Campos em
 * inglês e snake_case (D-17), datas em ISO 8601 UTC.
 */
export function apiKeyBody(key: ApiKey) {
  return {
    id: toPublicId('key', key.id),
    project_id: toPublicId('proj', key.projectId),
    mode: key.mode,
    name: key.name,
    prefix: key.prefix,
    status: key.revokedAt ? ('revoked' as const) : ('active' as const),
    last_used_at: key.lastUsedAt?.toISOString() ?? null,
    revoked_at: key.revokedAt?.toISOString() ?? null,
    created_at: key.createdAt.toISOString(),
  };
}

function send(c: Context<KeysEnv>, body: unknown, status: 200 | 201 = 200): Response {
  c.header('Cache-Control', 'no-store');
  return c.json(body, status);
}

async function readJson(request: Request): Promise<Record<string, unknown>> {
  const body: unknown = await request.json().catch(() => undefined);
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw new ApiError('invalid_request', {
      detail: 'O corpo da requisição precisa ser um objeto JSON.',
      hint: 'Envie `Content-Type: application/json`.',
    });
  }
  return body as Record<string, unknown>;
}

interface WaitUntil {
  waitUntil(promise: Promise<unknown>): void;
}

function executionContext(c: { readonly executionCtx: WaitUntil }): WaitUntil | null {
  try {
    return c.executionCtx;
  } catch {
    return null;
  }
}

function notFound(method: string, path: string): ApiError {
  return new ApiError('not_found', {
    detail: `A rota ${method} ${path} não existe.`,
    hint: 'Confira o método e o caminho na referência da API: https://docs.zapet.com.br',
  });
}
