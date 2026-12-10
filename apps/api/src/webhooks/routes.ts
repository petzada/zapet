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
// Log de entregas (F2-11, D-24, D-93.9), dos últimos 30 dias:
// - `GET    /dashboard/webhooks/:id/deliveries`     → lista (`?limit=`, `?starting_after=dlv_...`,
//                                                     `?status=failed,pending`, `?failures=true`).
// - `GET    /dashboard/webhooks/:id/deliveries/:dlv`→ detalhe: envelope, resposta e tentativas.
// - `POST   /dashboard/webhooks/:id/deliveries/:dlv/redeliver` → reenvia na hora (entrega nova).
// - `POST   /dashboard/webhooks/:id/test`           → "Enviar evento de teste" `{ type? }`, na hora.
// - `GET    /dashboard/webhooks/:id/backlog`        → eventos guardados com o webhook pausado.
// - `POST   /dashboard/webhooks/:id/backlog`        → `{ action, limit? }`: "redeliver_all",
//                                                     "redeliver_latest" (as N mais recentes; o
//                                                     resto é descartado) ou "discard".
//
// Sem `WEBHOOK_SECRETS_KEY` (secret do Worker), as rotas respondem 404, como `/auth/*` sem os
// secrets do login. Erros em problem+json pelo `onError` do app (D-21).
import type {
  WebhookBacklogBody,
  WebhookDeliveryBody,
  WebhookDeliveryDetailBody,
  WebhookEndpointBody,
} from '@zapet/contracts';
import { type Context, Hono } from 'hono';
import { type DashboardEnv, dashboardSession } from '../dashboard/session.js';
import { ApiError } from '../errors.js';
import { fromPublicId, toPublicId } from '../ids.js';
import { consoleLogger, type Logger } from '../log.js';
import { usableSecretsKey } from './crypto.js';
import { deliverWebhook } from './deliver.js';
import {
  type BacklogSummary,
  createRedelivery,
  createTestDelivery,
  type DeliveryDetail,
  type DeliverySummary,
  getBacklog,
  getDelivery,
  listDeliveries,
  resolveBacklog,
} from './log.js';
import type { DeliverMessage, WebhookQueue } from './queue.js';
import {
  createEndpoint,
  deleteEndpoint,
  getEndpoint,
  listEndpoints,
  rotateEndpointSecret,
  updateEndpoint,
  type WebhookEndpoint,
} from './store.js';

export interface WebhooksRoutesOptions {
  /** Log só com metadados (D-73). */
  readonly logger?: Logger;
  /** `fetch` das entregas feitas na hora (teste e reenvio); nos testes, o receptor falso. */
  readonly fetch?: typeof fetch;
}

/** Fila ausente: só as entregas de uma tentativa (teste e reenvio) passam sem ela. */
const NO_QUEUE: WebhookQueue = {
  send: () => Promise.reject(new Error('webhooks: fila WEBHOOK_DELIVERIES ausente')),
  sendBatch: () => Promise.reject(new Error('webhooks: fila WEBHOOK_DELIVERIES ausente')),
};

export function webhooksRoutes(options: WebhooksRoutesOptions = {}): Hono<DashboardEnv> {
  const app = new Hono<DashboardEnv>();

  app.use(async (c, next) => {
    if (!secretsKeyOf(c)) {
      throw new ApiError('not_found', {
        detail: `A rota ${c.req.method} ${c.req.path} não existe.`,
        hint: 'Confira o método e o caminho na referência da API: https://docs.zapet.dev',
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

  app.get('/:id/deliveries', async (c) => {
    const page = await listDeliveries(c.get('db'), c.get('tenantId'), endpointIdParam(c), {
      limit: c.req.query('limit') ?? null,
      startingAfter: deliveryIdOrRaw(c.req.query('starting_after')),
      status: c.req.query('status') ?? null,
      failures: c.req.query('failures') ?? null,
    });
    return send(c, { data: page.data.map(deliveryBody), has_more: page.hasMore });
  });

  app.get('/:id/deliveries/:deliveryId', async (c) => {
    const delivery = await getDelivery(
      c.get('db'),
      c.get('tenantId'),
      endpointIdParam(c),
      deliveryIdParam(c),
    );
    return send(c, deliveryDetailBody(delivery));
  });

  app.post('/:id/deliveries/:deliveryId/redeliver', async (c) => {
    const endpointId = endpointIdParam(c);
    const message = await createRedelivery(
      c.get('db'),
      c.get('tenantId'),
      endpointId,
      deliveryIdParam(c),
    );
    return deliverNow(c, endpointId, message);
  });

  app.post('/:id/test', async (c) => {
    const body = await readJson(c.req.raw, true);
    const endpointId = endpointIdParam(c);
    const message = await createTestDelivery(c.get('db'), c.get('tenantId'), endpointId, {
      type: body.type,
    });
    return deliverNow(c, endpointId, message);
  });

  app.get('/:id/backlog', async (c) => {
    const backlog = await getBacklog(c.get('db'), c.get('tenantId'), endpointIdParam(c));
    return send(c, backlogBody(backlog));
  });

  app.post('/:id/backlog', async (c) => {
    const body = await readJson(c.req.raw);
    const result = await resolveBacklog(
      c.get('db'),
      c.env?.WEBHOOK_DELIVERIES ?? NO_QUEUE,
      c.get('tenantId'),
      endpointIdParam(c),
      { action: body.action, limit: body.limit },
    );
    return send(c, result);
  });

  /** Uma tentativa na hora (até os 8 s do timeout) e o resultado como detalhe da entrega. */
  async function deliverNow(
    c: Context<DashboardEnv>,
    endpointId: string,
    message: DeliverMessage,
  ): Promise<Response> {
    await deliverWebhook(
      {
        db: c.get('db'),
        queue: c.env?.WEBHOOK_DELIVERIES ?? NO_QUEUE,
        secretsKey: secretsKey(c),
        logger: options.logger ?? consoleLogger,
        ...(options.fetch && { fetch: options.fetch }),
      },
      message,
    );
    const delivery = await getDelivery(
      c.get('db'),
      c.get('tenantId'),
      endpointId,
      message.delivery_id,
    );
    return send(c, deliveryDetailBody(delivery), 201);
  }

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
export function endpointBody(endpoint: WebhookEndpoint): WebhookEndpointBody {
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

/** Uma entrega no log: sem o envelope nem a resposta (só no detalhe). */
export function deliveryBody(delivery: DeliverySummary): WebhookDeliveryBody {
  return {
    id: toPublicId('dlv', delivery.id),
    webhook_id: toPublicId('wh', delivery.endpointId),
    event_id: delivery.eventId,
    event_type: delivery.eventType,
    event_created_at: delivery.eventCreatedAt.toISOString(),
    kind: delivery.kind,
    redelivery_of: delivery.redeliveryOf ? toPublicId('dlv', delivery.redeliveryOf) : null,
    redelivered: delivery.redelivered,
    status: delivery.status,
    attempts: delivery.attempts,
    max_attempts: delivery.maxAttempts,
    next_attempt_at: delivery.nextAttemptAt?.toISOString() ?? null,
    last_attempt_at: delivery.lastAttemptAt?.toISOString() ?? null,
    last_status_code: delivery.lastStatusCode,
    last_latency_ms: delivery.lastLatencyMs,
    last_error: delivery.lastError,
    created_at: delivery.createdAt.toISOString(),
  };
}

export function deliveryDetailBody(delivery: DeliveryDetail): WebhookDeliveryDetailBody {
  return {
    ...deliveryBody(delivery),
    payload: delivery.payload,
    response_body: delivery.responseBody,
    attempt_log: delivery.attemptLog.map((a) => ({
      attempt: a.attempt,
      at: a.at.toISOString(),
      status_code: a.statusCode,
      latency_ms: a.latencyMs,
      error: a.error,
    })),
  };
}

function backlogBody(backlog: BacklogSummary): WebhookBacklogBody {
  return {
    count: backlog.count,
    oldest_at: backlog.oldestAt?.toISOString() ?? null,
    newest_at: backlog.newestAt?.toISOString() ?? null,
    expires_at: backlog.expiresAt?.toISOString() ?? null,
  };
}

function secretsKeyOf(c: Context<DashboardEnv>): string | null {
  return usableSecretsKey(c.env?.WEBHOOK_SECRETS_KEY);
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

/** Id de entrega do path: só `dlv_...`. Malformado vira um uuid impossível e responde 404. */
function deliveryIdParam(c: Context<DashboardEnv>): string {
  return fromPublicId('dlv', c.req.param('deliveryId')) ?? '';
}

/** Cursor `dlv_...` em uuid; malformado segue como veio e o store responde 422. */
function deliveryIdOrRaw(raw: string | undefined): string | null {
  if (raw === undefined || raw.trim() === '') return null;
  return fromPublicId('dlv', raw.trim()) ?? raw;
}

function send(c: Context<DashboardEnv>, body: unknown, status: 200 | 201 = 200): Response {
  // O segredo sai em claro na criação e na troca: nenhum cache intermediário pode guardá-lo.
  c.header('Cache-Control', 'no-store');
  return c.json(body, status);
}

async function readJson(request: Request, optional = false): Promise<Record<string, unknown>> {
  if (optional && (await request.clone().text()).trim() === '') return {};
  const body: unknown = await request.json().catch(() => undefined);
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw new ApiError('invalid_request', {
      detail: 'O corpo da requisição precisa ser um objeto JSON.',
      hint: 'Envie `Content-Type: application/json`.',
    });
  }
  return body as Record<string, unknown>;
}
