// Rotas do Início do painel (F2-15, D-03, D-32), em `/dashboard/inicio/:project_id`, pela sessão
// do painel (Better Auth, F2-01), nunca por API key. Contrato em `@zapet/contracts`
// (`dashboard.ts`). Toda rota responde o retrato do checklist do projeto, já com a mudança.
//
// - `GET  /dashboard/inicio/:project_id`                   → retrato atual.
// - `POST /dashboard/inicio/:project_id/instances`         → cria a instância de teste (D-26).
// - `PUT  /dashboard/inicio/:project_id/webhook`           → salva a URL do webhook de teste.
// - `POST /dashboard/inicio/:project_id/simulate-inbound`  → "Simular mensagem recebida".
// - `POST /dashboard/inicio/:project_id/live-key`          → passo 5 (F3-22, D-81): cria a key
//                                                            `zp_live_` do projeto; a key em
//                                                            claro vai só nesta resposta.
// - `POST /dashboard/inicio/:project_id/live-webhook`      → passo 5: copia a URL do webhook de
//                                                            teste para o de produção.
//
// O andamento dos passos sai do funil da F2-13 (`funnel_events`): a 1ª mensagem é gravada pelo
// envio (F2-07, `via: api`; o MCP grava `via: mcp` com o agente), e o 1º webhook pela entrega
// (F2-10) quando o app responde 2xx. O passo 5 conclui só com a 1ª chamada real com `zp_live_`
// (o 1º envio por instância de produção grava `live_message`, F2-13): nada na tela o conclui.
// Projeto de outra conta: `404 not_found`, igual a um id que
// não existe. Erros em problem+json pelo `onError` do app (D-21).
import type {
  InicioInstanceBody,
  InicioProductionBody,
  InicioSnapshotBody,
  InicioStepBody,
  InicioStepId,
} from '@zapet/contracts';
import type { Db } from '@zapet/db';
import { type Context, Hono } from 'hono';
import { ApiError } from '../errors.js';
import { fromPublicId, toPublicId } from '../ids.js';
import {
  createInstance,
  fakeSandbox,
  MAX_TEST_INSTANCES_PER_PROJECT,
  type SandboxProviderFactory,
  sandboxPhone,
} from '../instances/store.js';
import { createApiKey } from '../keys/store.js';
import { consoleLogger, type Logger } from '../log.js';
import { inicioProgress, loadFunnel } from '../metrics/funnel.js';
import { recordFunnelOnce } from '../metrics/track.js';
import { getProject } from '../projects/store.js';
import { type SandboxClient, sandboxFromEnv } from '../sandbox/client.js';
import { usableSecretsKey } from '../webhooks/crypto.js';
import { requestSandboxPump, type WebhookQueue, webhookQueueFromEnv } from '../webhooks/queue.js';
import { createEndpoint, listEndpoints, updateEndpoint } from '../webhooks/store.js';
import { type DashboardEnv, dashboardSession, executionContext } from './session.js';

/** Quem "manda" a mensagem simulada: número fictício, fora da faixa das instâncias de teste. */
export const SIMULATED_INBOUND_FROM = '+5511988880001';
export const SIMULATED_INBOUND_NAME = 'Contato de teste';
export const SIMULATED_INBOUND_TEXT = 'Oi! Esta é uma mensagem de teste do sandbox do Zapet.';
/** Nome da key criada pelo passo 5 do Início, como aparece em API keys. */
export const LIVE_KEY_NAME = 'Produção (Início)';

export interface InicioRoutesOptions {
  /** Provider do sandbox na criação da instância. Padrão: o mesmo da API (`fakeSandbox`). */
  readonly instanceSandbox?: SandboxProviderFactory;
  /** Sandbox das instâncias de teste (F2-06). Padrão: o binding `SANDBOX` do Worker. */
  readonly sandbox?: SandboxClient | null;
  /** Fila dos webhooks (F2-10). Padrão: `WEBHOOK_DELIVERIES`, se a entrega estiver configurada. */
  readonly webhookQueue?: WebhookQueue | null;
  readonly logger?: Logger;
}

export function inicioRoutes(options: InicioRoutesOptions = {}): Hono<DashboardEnv> {
  const app = new Hono<DashboardEnv>();
  const logger = options.logger ?? consoleLogger;

  app.use(dashboardSession({ originHint: 'Siga os primeiros passos pelo painel.' }));

  app.get('/:projectId', async (c) => {
    const projectId = await projectParam(c);
    return send(c, await inicioSnapshot(c.get('db'), c.get('tenantId'), projectId));
  });

  app.post('/:projectId/instances', async (c) => {
    const projectId = await projectParam(c);
    const body = await readJson(c.req.raw, true);
    const tenantId = c.get('tenantId');
    const db = c.get('db');
    // A mesma regra da API (até 5 por projeto, nasce conectada), com o projeto da tela no
    // lugar do projeto da key.
    await createInstance(
      db,
      { keyId: '', tenantId, projectId, mode: 'test', tenantStatus: 'active' },
      body.name,
      options.instanceSandbox ?? fakeSandbox,
    );
    // Funil (F2-13): na hora, com o banco da requisição, para o retrato já sair com o passo.
    await recordFunnelOnce(
      db,
      { tenantId, projectId, step: 'test_instance', via: 'panel' },
      logger,
      { method: 'POST', route: '/dashboard/inicio/:project_id/instances' },
    );
    return send(c, await inicioSnapshot(db, tenantId, projectId), 201);
  });

  app.put('/:projectId/webhook', async (c) => {
    const secretsKey = usableSecretsKey(c.env?.WEBHOOK_SECRETS_KEY);
    if (!secretsKey) throw routeNotFound(c.req.method, c.req.path);
    const projectId = await projectParam(c);
    const body = await readJson(c.req.raw, false);
    const tenantId = c.get('tenantId');
    const db = c.get('db');
    const publicProjectId = toPublicId('proj', projectId);
    const [current] = await listEndpoints(db, tenantId, {
      projectId: publicProjectId,
      mode: 'test',
    });
    let secret: string | undefined;
    if (current) {
      await updateEndpoint(db, tenantId, current.id, { url: body.url });
    } else {
      const created = await createEndpoint(db, tenantId, secretsKey, {
        projectId: publicProjectId,
        mode: 'test',
        url: body.url,
      });
      secret = created.secret;
    }
    const snapshot = await inicioSnapshot(db, tenantId, projectId);
    return send(c, secret === undefined ? snapshot : { ...snapshot, webhook_secret: secret });
  });

  app.post('/:projectId/simulate-inbound', async (c) => {
    const projectId = await projectParam(c);
    const tenantId = c.get('tenantId');
    const db = c.get('db');
    const target = await simulationTarget(db, tenantId, projectId);
    const sandbox = options.sandbox === undefined ? sandboxFromEnv(c.env) : options.sandbox;
    if (!sandbox) throw new Error('inicio: binding SANDBOX ausente');
    await sandbox.simulateInbound(
      { tenantId, projectId, instanceId: target, phone: sandboxPhone(target) },
      { from: SIMULATED_INBOUND_FROM, text: SIMULATED_INBOUND_TEXT, name: SIMULATED_INBOUND_NAME },
    );
    // A fila lê o evento do sandbox e entrega no webhook salvo; o 2xx do app grava o passo
    // `first_webhook` (F2-10/F2-13). A tela vê o passo concluir pelo `subscribe`.
    const queue =
      options.webhookQueue === undefined ? webhookQueueFromEnv(c.env) : options.webhookQueue;
    if (queue) {
      const pump = requestSandboxPump(queue, tenantId, target).catch((error: unknown) =>
        logger({
          level: 'warn',
          event: 'inicio_pump_failed',
          request_id: (c.var as { requestId?: string }).requestId ?? 'none',
          method: 'POST',
          route: '/dashboard/inicio/:project_id/simulate-inbound',
          status: 0,
          error_name: error instanceof Error ? error.name : typeof error,
        }),
      );
      const ctx = executionContext(c);
      if (ctx) ctx.waitUntil(pump);
      else await pump;
    }
    return send(c, await inicioSnapshot(db, tenantId, projectId));
  });

  // Passo 5 (D-81): a key de produção nasce aqui mesmo. A key em claro sai só nesta resposta,
  // como em `POST /dashboard/keys`; nunca vai para log nem fica guardada.
  app.post('/:projectId/live-key', async (c) => {
    const projectId = await projectParam(c);
    const tenantId = c.get('tenantId');
    const db = c.get('db');
    const created = await createApiKey(db, tenantId, {
      projectId: toPublicId('proj', projectId),
      mode: 'live',
      name: LIVE_KEY_NAME,
    });
    const snapshot = await inicioSnapshot(db, tenantId, projectId);
    return send(c, { ...snapshot, live_key: created.secret }, 201);
  });

  // Passo 5: "Copiar webhook do teste" com 1 clique. O webhook de produção recebe a mesma URL; se
  // ainda não existe, nasce com segredo próprio, mostrado uma vez.
  app.post('/:projectId/live-webhook', async (c) => {
    const secretsKey = usableSecretsKey(c.env?.WEBHOOK_SECRETS_KEY);
    if (!secretsKey) throw routeNotFound(c.req.method, c.req.path);
    const projectId = await projectParam(c);
    const tenantId = c.get('tenantId');
    const db = c.get('db');
    const publicProjectId = toPublicId('proj', projectId);
    const [test] = await listEndpoints(db, tenantId, { projectId: publicProjectId, mode: 'test' });
    if (!test) {
      throw new ApiError('validation_failed', {
        detail: 'O projeto ainda não tem webhook de teste para copiar.',
        hint: 'Salve o webhook de teste no Início, ou configure o de produção em Webhooks.',
      });
    }
    const [live] = await listEndpoints(db, tenantId, { projectId: publicProjectId, mode: 'live' });
    let secret: string | undefined;
    if (live) {
      if (live.url !== test.url) await updateEndpoint(db, tenantId, live.id, { url: test.url });
    } else {
      const created = await createEndpoint(db, tenantId, secretsKey, {
        projectId: publicProjectId,
        mode: 'live',
        url: test.url,
      });
      secret = created.secret;
    }
    const snapshot = await inicioSnapshot(db, tenantId, projectId);
    return send(c, secret === undefined ? snapshot : { ...snapshot, live_webhook_secret: secret });
  });

  return app;
}

type InstanceRow = { id: string; name: string; status: string };

/** Retrato do checklist de um projeto da conta (o projeto já foi conferido). */
export async function inicioSnapshot(
  db: Db,
  tenantId: string,
  projectId: string,
): Promise<InicioSnapshotBody> {
  // Em sequência: a requisição tem só duas conexões, e uma é da sessão.
  const funnel = await loadFunnel(db, tenantId);
  const rows = await db.withTenant(tenantId, async (tx) => {
    const instances = await tx.query<InstanceRow>(
      `SELECT id, name, status FROM instances
          WHERE tenant_id = $1 AND project_id = $2 AND mode = 'test'
          ORDER BY created_at ASC, id ASC`,
      [tenantId, projectId],
    );
    const webhooks = await tx.query<{ mode: string; url: string }>(
      `SELECT mode, url FROM webhook_endpoints WHERE tenant_id = $1 AND project_id = $2`,
      [tenantId, projectId],
    );
    // Passo 5: a instância de produção que o app passa a usar (a conectada mais nova) e a key
    // `zp_live_` ativa mais nova, só pelo prefixo visível.
    const [liveInstance] = await tx.query<{ id: string }>(
      `SELECT id FROM instances
          WHERE tenant_id = $1 AND project_id = $2 AND mode = 'live'
          ORDER BY (status = 'connected') DESC, created_at DESC, id DESC
          LIMIT 1`,
      [tenantId, projectId],
    );
    const [liveKey] = await tx.query<{ prefix: string }>(
      `SELECT prefix FROM api_keys
          WHERE tenant_id = $1 AND project_id = $2 AND mode = 'live' AND revoked_at IS NULL
          ORDER BY created_at DESC, id DESC
          LIMIT 1`,
      [tenantId, projectId],
    );
    const webhook = webhooks.find((row) => row.mode === 'test');
    const liveWebhook = webhooks.find((row) => row.mode === 'live');
    const production: InicioProductionBody = {
      instance_id: liveInstance ? toPublicId('inst', String(liveInstance.id)) : null,
      key_prefix: liveKey?.prefix ?? null,
      webhook_url: liveWebhook?.url ?? null,
    };
    // Conta de antes do funil (sem o marco `signup`): o projeto mais antigo é do cadastro.
    const [first] = await tx.query<{ created_at: Date | string }>(
      'SELECT min(created_at) AS created_at FROM projects WHERE tenant_id = $1',
      [tenantId],
    );
    return { instances, webhook, first, production };
  });
  const progress = inicioProgress(funnel);
  const steps: Partial<Record<InicioStepId, InicioStepBody>> = progress.steps;
  return {
    project_id: toPublicId('proj', projectId),
    started_at: progress.startedAt ?? new Date(rows.first?.created_at ?? Date.now()).toISOString(),
    steps,
    instances: rows.instances.map(instanceBody),
    instance_limit: MAX_TEST_INSTANCES_PER_PROJECT,
    webhook_url: rows.webhook?.url ?? null,
    first_message_delivery: progress.firstMessageDelivery ?? null,
    production: rows.production,
  };
}

function instanceBody(row: InstanceRow): InicioInstanceBody {
  const id = String(row.id);
  const connected = row.status === 'connected';
  return {
    id: toPublicId('inst', id),
    name: row.name,
    phone: connected ? sandboxPhone(id) : null,
    connected,
  };
}

/**
 * A instância de teste que recebe a mensagem simulada: a conectada mais nova do projeto. Exige
 * o webhook de teste salvo e ativo, senão não há onde entregar.
 */
async function simulationTarget(db: Db, tenantId: string, projectId: string): Promise<string> {
  return db.withTenant(tenantId, async (tx) => {
    const [webhook] = await tx.query<{ status: string }>(
      `SELECT status FROM webhook_endpoints
        WHERE tenant_id = $1 AND project_id = $2 AND mode = 'test'`,
      [tenantId, projectId],
    );
    if (!webhook) {
      throw new ApiError('validation_failed', {
        detail: 'O projeto ainda não tem webhook de teste para receber a mensagem simulada.',
        hint: 'Salve o endereço do webhook de teste no Início e simule de novo.',
      });
    }
    if (webhook.status === 'paused') {
      throw new ApiError('validation_failed', {
        detail: 'O webhook de teste do projeto está pausado.',
        hint: 'Reative o webhook em Webhooks e simule de novo.',
      });
    }
    const [instance] = await tx.query<{ id: string }>(
      `SELECT id FROM instances
        WHERE tenant_id = $1 AND project_id = $2 AND mode = 'test' AND status = 'connected'
        ORDER BY created_at DESC, id DESC
        LIMIT 1`,
      [tenantId, projectId],
    );
    if (!instance) {
      throw new ApiError('validation_failed', {
        detail: 'O projeto não tem instância de teste conectada para receber a mensagem.',
        hint: 'Crie uma instância de teste no Início e simule de novo.',
      });
    }
    return String(instance.id);
  });
}

/**
 * Projeto do path (`proj_...`, D-18), conferido na conta da sessão. Malformado ou de outra conta:
 * `404 not_found`, sem oráculo de existência.
 */
async function projectParam(c: Context<DashboardEnv>): Promise<string> {
  const uuid = fromPublicId('proj', c.req.param('projectId')) ?? '';
  const project = await getProject(c.get('db'), c.get('tenantId'), uuid);
  return project.id;
}

function send(c: Context<DashboardEnv>, body: InicioSnapshotBody, status: 200 | 201 = 200) {
  // As respostas que criam webhook ou key trazem o segredo: nenhum cache intermediário pode guardá-la.
  c.header('Cache-Control', 'no-store');
  return c.json(body, status);
}

/** Corpo JSON como objeto. Com `optional`, corpo vazio vale `{}`. */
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
      hint: 'Envie `Content-Type: application/json`.',
    });
  }
  return body as Record<string, unknown>;
}

function routeNotFound(method: string, path: string): ApiError {
  return new ApiError('not_found', {
    detail: `A rota ${method} ${path} não existe.`,
    hint: 'Confira o método e o caminho na referência da API: https://docs.zapet.dev',
  });
}
