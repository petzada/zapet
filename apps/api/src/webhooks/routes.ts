// Rotas de webhooks do painel (F2-10, D-24, D-80), em `/dashboard/webhooks`, pela sessão do
// painel (Better Auth, F2-01). Um endpoint por projeto e modo.
//
// - `GET    /dashboard/webhooks`                    → lista (`?project_id=`, `?mode=`).
// - `POST   /dashboard/webhooks`                    → cria `{ url, mode, project_id? }`; a resposta
//                                                     traz o segredo em `secret`, a única vez.
// - `GET    /dashboard/webhooks/:id`                → um endpoint (`wh_...`).
// - `PATCH  /dashboard/webhooks/:id`                → `{ url?, status? }`; `status: "active"`
//                                                     reativa um endpoint pausado.
// - `POST   /dashboard/webhooks/:id/rotate-secret`  → segredo novo, mostrado uma vez.
// - `DELETE /dashboard/webhooks/:id`                → exclui.
//
// Sem `WEBHOOK_SECRETS_KEY` (secret do Worker), as rotas respondem 404, como `/auth/*` sem os
// secrets do login. Erros em problem+json pelo `onError` do app (D-21).
import { type Context, Hono } from 'hono';
import { type DashboardEnv, dashboardSession } from '../dashboard/session.js';
import { ApiError } from '../errors.js';
import { fromPublicId, toPublicId } from '../ids.js';
import {
  createEndpoint,
  deleteEndpoint,
  getEndpoint,
  listEndpoints,
  rotateEndpointSecret,
  updateEndpoint,
  type WebhookEndpoint,
} from './store.js';

/** Mínimo de caracteres do `WEBHOOK_SECRETS_KEY` (o mesmo do Better Auth). */
export const MIN_SECRETS_KEY_LENGTH = 32;

export function webhooksRoutes(): Hono<DashboardEnv> {
  const app = new Hono<DashboardEnv>();

  app.use(async (c, next) => {
    if (!secretsKeyOf(c)) {
      throw new ApiError('not_found', {
        detail: `A rota ${c.req.method} ${c.req.path} não existe.`,
        hint: 'Confira o método e o caminho na referência da API: https://docs.zapet.com.br',
      });
    }
    await next();
  });
  app.use(dashboardSession({ originHint: 'Configure os webhooks pelo painel.' }));

  app.get('/', async (c) => {
    const endpoints = await listEndpoints(c.get('db'), c.get('tenantId'), {
      projectId: c.req.query('project_id') ?? null,
      mode: c.req.query('mode') ?? null,
    });
    return send(c, { data: endpoints.map(endpointBody), has_more: false });
  });

  app.post('/', async (c) => {
    const body = await readJson(c.req.raw);
    const created = await createEndpoint(c.get('db'), c.get('tenantId'), secretsKey(c), {
      projectId: body.project_id,
      mode: body.mode,
      url: body.url,
    });
    return send(c, { ...endpointBody(created.endpoint), secret: created.secret }, 201);
  });

  app.get('/:id', async (c) => {
    const endpoint = await getEndpoint(c.get('db'), c.get('tenantId'), endpointIdParam(c));
    return send(c, endpointBody(endpoint));
  });

  app.patch('/:id', async (c) => {
    const body = await readJson(c.req.raw);
    const endpoint = await updateEndpoint(c.get('db'), c.get('tenantId'), endpointIdParam(c), {
      url: body.url,
      status: body.status,
    });
    return send(c, endpointBody(endpoint));
  });

  app.post('/:id/rotate-secret', async (c) => {
    const rotated = await rotateEndpointSecret(
      c.get('db'),
      c.get('tenantId'),
      secretsKey(c),
      endpointIdParam(c),
    );
    return send(c, { ...endpointBody(rotated.endpoint), secret: rotated.secret });
  });

  app.delete('/:id', async (c) => {
    await deleteEndpoint(c.get('db'), c.get('tenantId'), endpointIdParam(c));
    c.header('Cache-Control', 'no-store');
    return c.body(null, 204);
  });

  return app;
}

/**
 * Corpo de um endpoint: o segredo nunca, só o começo dele (`secret_prefix`). Campos em inglês e
 * snake_case (D-17), datas em ISO 8601 UTC.
 */
export function endpointBody(endpoint: WebhookEndpoint) {
  return {
    id: toPublicId('wh', endpoint.id),
    project_id: toPublicId('proj', endpoint.projectId),
    mode: endpoint.mode,
    url: endpoint.url,
    status: endpoint.status,
    pause_reason: endpoint.pauseReason,
    secret_prefix: endpoint.secretPrefix,
    paused_at: endpoint.pausedAt?.toISOString() ?? null,
    last_success_at: endpoint.lastSuccessAt?.toISOString() ?? null,
    last_failure_at: endpoint.lastFailureAt?.toISOString() ?? null,
    created_at: endpoint.createdAt.toISOString(),
    updated_at: endpoint.updatedAt.toISOString(),
  };
}

function secretsKeyOf(c: Context<DashboardEnv>): string | null {
  const key = c.env?.WEBHOOK_SECRETS_KEY?.trim();
  return key && key.length >= MIN_SECRETS_KEY_LENGTH ? key : null;
}

function secretsKey(c: Context<DashboardEnv>): string {
  const key = secretsKeyOf(c);
  if (!key) throw new Error('webhooks: WEBHOOK_SECRETS_KEY ausente');
  return key;
}

/** Id do path: só `wh_...` (D-18). Malformado vira um uuid impossível e o store responde 404. */
function endpointIdParam(c: Context<DashboardEnv>): string {
  return fromPublicId('wh', c.req.param('id')) ?? '';
}

function send(c: Context<DashboardEnv>, body: unknown, status: 200 | 201 = 200): Response {
  // O segredo sai em claro na criação e na troca: nenhum cache intermediário pode guardá-lo.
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
