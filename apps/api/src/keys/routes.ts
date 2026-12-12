// Rotas de API keys do painel (F2-03, D-57, D-80), em `/dashboard/keys`, fora da API pública
// `/v1`: quem cria e revoga keys é a sessão do painel (Better Auth, F2-01), nunca outra key.
//
// - `GET  /dashboard/keys`             → lista com prefixo visível (`?project_id=`, `?mode=`).
// - `POST /dashboard/keys`             → cria `{ mode, project_id?, name? }`; a resposta traz a
//                                        key em claro em `key`, a única vez que ela aparece.
// - `GET  /dashboard/keys/:id`         → uma key (`:id` é o id público `key_...`, D-18).
// - `POST /dashboard/keys/:id/revoke`  → revoga na hora (idempotente).
//
// Erros em problem+json pelo `onError` do app (D-21), com `code` do catálogo. Formato das
// respostas em `@zapet/contracts` (`ApiKeyBody`, regra 1 do PLANO §1.2).
import type { ApiKeyBody, ApiKeyCreatedBody, ApiKeyListBody } from '@zapet/contracts';
import { type Context, Hono } from 'hono';
import { type DashboardEnv, dashboardSession } from '../dashboard/session.js';
import { ApiError } from '../errors.js';
import { fromPublicId, toPublicId } from '../ids.js';
import { type ApiKey, createApiKey, getApiKey, listApiKeys, revokeApiKey } from './store.js';

type KeysEnv = DashboardEnv;

export function keysRoutes(): Hono<KeysEnv> {
  const app = new Hono<KeysEnv>();

  // Sessão do painel → conta (o mesmo portão de `/dashboard/projects`).
  app.use(dashboardSession({ originHint: 'Gerencie as API keys pelo painel.' }));

  app.get('/', async (c) => {
    const keys = await listApiKeys(c.get('db'), c.get('tenantId'), {
      projectId: c.req.query('project_id') ?? null,
      mode: c.req.query('mode') ?? null,
    });
    return send(c, { data: keys.map(apiKeyBody), has_more: false } satisfies ApiKeyListBody);
  });

  app.post('/', async (c) => {
    const body = await readJson(c.req.raw);
    const created = await createApiKey(c.get('db'), c.get('tenantId'), {
      projectId: body.project_id,
      mode: body.mode,
      name: body.name,
      createdBy: c.get('userId'),
    });
    // A key em claro sai só aqui. `no-store` impede que um cache intermediário a guarde.
    const response: ApiKeyCreatedBody = { ...apiKeyBody(created.apiKey), key: created.secret };
    return send(c, response, 201);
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
export function apiKeyBody(key: ApiKey): ApiKeyBody {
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
