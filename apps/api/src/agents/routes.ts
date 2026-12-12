// Agentes da API pública (F8-03, D-132, D-135, D-137, D-138), em `/v1/agents`, pela key do projeto.
// Contrato em `@zapet/contracts/openapi.yaml` (`listAgents`, `createAgent`, `getAgent`,
// `updateAgent`, `deleteAgent`).
//
// - `GET    /v1/agents`      → lista do projeto e do modo da key (paginação D-50; `instance_id`).
// - `POST   /v1/agents`      → cria num número, a partir de um modelo; nasce desligado (`draft`).
// - `GET    /v1/agents/:id`  → um agente (`agt_...`).
// - `PATCH  /v1/agents/:id`  → ajusta campos; `enabled` liga ou desliga.
// - `DELETE /v1/agents/:id`  → exclui (as conversas ficam na Inbox).
// - `POST   /v1/agents/:id/start` → gatilho (F8-04, D-138): o agente escreve primeiro; 202 com a
//   execução na fila `zapet-agent-runs`.
//
// Limites do degrau (D-135) no servidor, em `policy.ts`: sem agente no plano, `402
// plan_upgrade_required`; no Agentes 1, um agente por número e sem roteamento. Só a leitura e a
// exclusão funcionam no plano API (os agentes guardados aparecem como `kept`, D-137).
// A execução do agente fica em `runtime/` (F8-04); as ferramentas, em `tools/` (F8-05). Instruções nunca vão para log (são texto do
// cliente).
import { type Context, Hono } from 'hono';
import type { Env } from '../env.js';
import { ApiError } from '../errors.js';
import { type ApiKeyAuthOptions, type ApiKeyEnv, apiKeyAuth } from '../keys/middleware.js';
import { type RateLimitOptions, readRateLimit } from '../ratelimit/http.js';
import { agentRuntimeEnabled } from './runtime/consumer.js';
import { type AgentQueue, agentQueueFromEnv } from './runtime/queue.js';
import { parseStart, startAgentRun } from './runtime/start.js';
import { agentBody, createAgent, deleteAgent, getAgent, listAgents, updateAgent } from './store.js';
import { type AgentToolsOptions, registerAgentToolRoutes } from './tools/routes.js';
import { parseCreate, parseUpdate } from './validate.js';

export interface AgentsRoutesOptions extends ApiKeyAuthOptions, AgentToolsOptions {
  /** Rate limit de leitura (D-49). Padrão: o binding `RATE_LIMIT`; sem ele, não limita. */
  readonly rateLimit?: RateLimitOptions;
  /** Fila do agente (F8-04). Padrão: o binding `AGENT_RUNS`. */
  readonly agentQueue?: AgentQueue | null;
  /** Flag `agents.runtime` por tenant. Padrão: `INTERNAL_TENANT_IDS` do ambiente. */
  readonly agentRuntimeEnabled?: (tenantId: string) => boolean;
}

export function agentsRoutes(options: AgentsRoutesOptions = {}): Hono<ApiKeyEnv> {
  const app = new Hono<ApiKeyEnv>();
  app.use(apiKeyAuth(options));
  const readLimit = readRateLimit(options.rateLimit);
  app.use((c, next) => (c.req.method === 'GET' ? readLimit(c, next) : next()));

  app.get('/', async (c) => {
    const page = await listAgents(c.get('db'), c.get('apiKey'), {
      limit: c.req.query('limit') ?? null,
      startingAfter: c.req.query('starting_after') ?? null,
      endingBefore: c.req.query('ending_before') ?? null,
      since: c.req.query('since') ?? null,
      instanceId: c.req.query('instance_id') ?? null,
    });
    return send(c, { data: page.data.map(agentBody), has_more: page.hasMore });
  });

  app.post('/', async (c) => {
    const input = parseCreate(await readJson(c.req.raw));
    const row = await createAgent(c.get('db'), c.get('apiKey'), input);
    return send(c, agentBody(row), 201);
  });

  app.get('/:id', async (c) => {
    const row = await getAgent(c.get('db'), c.get('apiKey'), c.req.param('id'));
    return send(c, agentBody(row));
  });

  app.patch('/:id', async (c) => {
    const input = parseUpdate(await readJson(c.req.raw));
    const row = await updateAgent(c.get('db'), c.get('apiKey'), c.req.param('id'), input);
    return send(c, agentBody(row));
  });

  app.post('/:id/start', async (c) => {
    const input = parseStart(await readJson(c.req.raw));
    const key = c.get('apiKey');
    const env: Pick<Env, 'AGENT_RUNS' | 'INTERNAL_TENANT_IDS'> = c.env ?? {};
    const run = await startAgentRun(c.get('db'), key, c.req.param('id'), input, {
      queue: options.agentQueue !== undefined ? options.agentQueue : agentQueueFromEnv(env),
      enabled: options.agentRuntimeEnabled
        ? options.agentRuntimeEnabled(key.tenantId)
        : agentRuntimeEnabled(env, key.tenantId),
      idempotencyKey: c.req.header('Idempotency-Key'),
    });
    c.header('Cache-Control', 'no-store');
    return c.json(run, 202);
  });

  // Ferramentas do agente (F8-05): base, integrações e leads.
  registerAgentToolRoutes(app, options);

  app.delete('/:id', async (c) => {
    await deleteAgent(c.get('db'), c.get('apiKey'), c.req.param('id'));
    c.header('Cache-Control', 'no-store');
    return c.body(null, 204);
  });

  return app;
}

function send(c: Context<ApiKeyEnv>, body: unknown, status: 200 | 201 = 200): Response {
  c.header('Cache-Control', 'no-store');
  return c.json(body, status);
}

async function readJson(request: Request): Promise<Record<string, unknown>> {
  const text = await request.text().catch(() => '');
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    body = undefined;
  }
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw new ApiError('invalid_request', {
      detail: 'O corpo da requisição precisa ser um objeto JSON.',
      hint: 'Envie `Content-Type: application/json` com um objeto, ex.: {"instance_id": "inst_...", "template": "support"}.',
    });
  }
  return body as Record<string, unknown>;
}
