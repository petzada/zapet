// Rotas de instâncias da API pública (F2-05), em `/v1/instances`, pela key do projeto
// (`Authorization: Bearer zp_test_...`, D-18). Contrato em `@zapet/contracts/openapi.yaml`.
//
// - `GET    /v1/instances`      → lista do projeto e do modo da key (paginação D-50).
// - `POST   /v1/instances`      → cria `{ name? }`; de teste, nasce conectada (D-26), até 5.
// - `GET    /v1/instances/:id`  → uma instância (`:id` é o id público `inst_...`).
// - `PATCH  /v1/instances/:id`  → renomeia `{ name }`.
// - `DELETE /v1/instances/:id`  → exclui (a de teste some na hora).
//
// Id de outro projeto ou de outra conta: `404 not_found`. Id de outro modo: `409
// instance_mode_mismatch` (D-93.5). Erros em problem+json pelo `onError` do app (D-21).
import { type Context, Hono } from 'hono';
import { ApiError } from '../errors.js';
import { fromPublicId, toPublicId } from '../ids.js';
import { type ApiKeyAuthOptions, type ApiKeyEnv, apiKeyAuth } from '../keys/middleware.js';
import {
  createInstance,
  deleteInstance,
  fakeSandbox,
  getInstance,
  type Instance,
  listInstances,
  renameInstance,
  type SandboxProviderFactory,
} from './store.js';

export interface InstancesRoutesOptions extends ApiKeyAuthOptions {
  /** Provider do sandbox para as instâncias de teste. Padrão: `FakeProvider` com `autoConnect`. */
  readonly sandbox?: SandboxProviderFactory;
}

export function instancesRoutes(options: InstancesRoutesOptions = {}): Hono<ApiKeyEnv> {
  const app = new Hono<ApiKeyEnv>();
  const sandbox = options.sandbox ?? fakeSandbox;

  app.use(apiKeyAuth(options));

  app.get('/', async (c) => {
    const page = await listInstances(c.get('db'), c.get('apiKey'), {
      limit: c.req.query('limit') ?? null,
      startingAfter: c.req.query('starting_after') ?? null,
      endingBefore: c.req.query('ending_before') ?? null,
      since: c.req.query('since') ?? null,
    });
    return send(c, { data: page.data.map(instanceBody), has_more: page.hasMore });
  });

  app.post('/', async (c) => {
    const body = await readJson(c.req.raw, true);
    const instance = await createInstance(c.get('db'), c.get('apiKey'), body.name, sandbox);
    return send(c, instanceBody(instance), 201);
  });

  app.get('/:id', async (c) => {
    const instance = await getInstance(c.get('db'), c.get('apiKey'), instanceIdParam(c));
    return send(c, instanceBody(instance));
  });

  app.patch('/:id', async (c) => {
    const body = await readJson(c.req.raw, false);
    const instance = await renameInstance(
      c.get('db'),
      c.get('apiKey'),
      instanceIdParam(c),
      body.name,
    );
    return send(c, instanceBody(instance));
  });

  app.delete('/:id', async (c) => {
    await deleteInstance(c.get('db'), c.get('apiKey'), instanceIdParam(c));
    c.header('Cache-Control', 'no-store');
    return c.body(null, 204);
  });

  return app;
}

/**
 * Id do path: só `inst_...` (D-18). Malformado ou de outro recurso vira um uuid impossível, e o
 * store responde `404 not_found` como para uma instância de outro projeto.
 */
function instanceIdParam(c: Context<ApiKeyEnv>): string {
  return fromPublicId('inst', c.req.param('id')) ?? '';
}

/** Corpo de uma instância (schema `Instance`): snake_case (D-17), datas em ISO 8601 UTC. */
export function instanceBody(instance: Instance) {
  return {
    id: toPublicId('inst', instance.id),
    project_id: toPublicId('proj', instance.projectId),
    name: instance.name,
    mode: instance.mode,
    status: instance.status,
    connected_phone: instance.connectedPhone,
    created_at: instance.createdAt.toISOString(),
    updated_at: instance.updatedAt.toISOString(),
  };
}

function send(c: Context<ApiKeyEnv>, body: unknown, status: 200 | 201 = 200): Response {
  c.header('Cache-Control', 'no-store');
  return c.json(body, status);
}

/** Corpo JSON como objeto. Com `optional`, corpo vazio vale `{}` (o POST não exige corpo). */
async function readJson(request: Request, optional: boolean): Promise<Record<string, unknown>> {
  const text = await request.text().catch(() => '');
  if (optional && text.trim() === '') return {};
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    body = undefined;
  }
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw new ApiError('invalid_request', {
      detail: 'O corpo da requisição precisa ser um objeto JSON.',
      hint: 'Envie `Content-Type: application/json` com um objeto, ex.: {"name": "Loja"}.',
    });
  }
  return body as Record<string, unknown>;
}
