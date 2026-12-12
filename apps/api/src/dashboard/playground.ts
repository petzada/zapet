// Rotas do Playground do painel (F2-23, D-03), em `/dashboard/playground/:project_id`, pela
// sessão do painel (Better Auth, F2-01), nunca por API key: a pessoa testa sem colar uma key.
// O contrato é o da tela (`apps/dashboard/src/playground/http.ts`), em snake_case.
//
// - `GET  /:project_id?mode=test|live`                    → setup (instâncias do modo e datas).
// - `POST /:project_id/instances/:id/conversation`        → `{ to }` → a conversa com `to`.
// - `POST /:project_id/instances/:id/messages`            → corpo da API pública (`sendMessage`).
// - `POST /:project_id/instances/:id/simulate-inbound`    → `{ to }`, só no modo teste (D-26).
//
// O envio é transparente: a requisição passa pela MESMA rota da API pública (`messagesRoutes`,
// F2-07: corpo, `to`, idempotência e dedupe, rate limit, sandbox, envio híbrido), com uma key
// sintética do projeto da tela no lugar da key do Bearer. Status, corpo (problem+json com o
// `instance` público) e os cabeçalhos `Retry-After` e `Zapet-Duplicate-Of` saem como sairiam
// para o app. A única diferença é a `source: playground` nos eventos do sandbox.
//
// O destinatário vai sempre no corpo, nunca na URL. Nada aqui escreve log com telefone ou
// conteúdo (PLANO §1.2 regra 5): só metadados. Projeto ou instância de outra conta: `404`.
import type { WebhookEvent } from '@zapet/contracts';
import type { Db } from '@zapet/db';
import { type Context, Hono } from 'hono';
import { ApiError, problemFromApiError, problemResponse } from '../errors.js';
import { fromPublicId, toPublicId } from '../ids.js';
import { listMessages } from '../inbox/store.js';
import { sandboxPhone } from '../instances/store.js';
import type { ApiKeyAuth, ApiKeyEnv } from '../keys/middleware.js';
import { consoleLogger, type Logger } from '../log.js';
import { DUPLICATE_OF_HEADER } from '../messages/idempotency.js';
import type { IdempotencyClient } from '../messages/idempotency-store.js';
import { normalizePhone } from '../messages/recipient.js';
import { type MessagesRoutesOptions, messagesRoutes } from '../messages/routes.js';
import { loadFunnel } from '../metrics/funnel.js';
import { getProject } from '../projects/store.js';
import { type SandboxClient, sandboxFromEnv } from '../sandbox/client.js';
import { phoneChatId, type SandboxTarget } from '../sandbox/engine.js';
import { usableSecretsKey } from '../webhooks/crypto.js';
import { deliverWebhook } from '../webhooks/deliver.js';
import {
  type DeliverMessage,
  dispatchEvents,
  type WebhookQueue,
  type WebhookQueueMessage,
  webhookQueueFromEnv,
} from '../webhooks/queue.js';
import { SIMULATED_INBOUND_TEXT } from './inicio.js';
import { type DashboardEnv, dashboardSession, executionContext } from './session.js';

/** Cabeçalhos da resposta do envio que o painel lê (CORS `Expose-Headers`). */
export const PLAYGROUND_EXPOSED_HEADERS = ['Retry-After', DUPLICATE_OF_HEADER] as const;

/** Mensagens da conversa devolvidas (as mais novas). */
export const CONVERSATION_LIMIT = 50;

export type PlaygroundMode = 'test' | 'live';

export interface PlaygroundRoutesOptions {
  /** Sandbox das instâncias de teste (F2-06). Padrão: o binding `SANDBOX` do Worker. */
  readonly sandbox?: SandboxClient | null;
  /** Fila dos webhooks (F2-10). Padrão: `WEBHOOK_DELIVERIES`, se a entrega estiver configurada. */
  readonly webhookQueue?: WebhookQueue | null;
  /** Guarda da idempotência e do dedupe do envio. Padrão: o binding `IDEMPOTENCY`. */
  readonly idempotency?: IdempotencyClient;
  /** Envio de produção, como na API pública. Padrão: nenhum (`503 provider_unavailable`). */
  readonly live?: MessagesRoutesOptions['live'];
  /** Espera do envio antes do `202` (D-78). Padrão: a da API pública. */
  readonly waitMs?: number;
  /** `fetch` da entrega do webhook do evento simulado; nos testes, o receptor falso. */
  readonly fetch?: typeof fetch;
  readonly logger?: Logger;
}

// ---- Corpos (snake_case, o que `http.ts` da tela lê) ----

export interface PlaygroundInstanceBody {
  id: string;
  name: string;
  status: string;
  phone: string | null;
  disconnected_at: string | null;
}

export interface PlaygroundSetupBody {
  project_id: string;
  mode: PlaygroundMode;
  instances: PlaygroundInstanceBody[];
  /** WhatsApp do cadastro (D-82). Ainda não é gravado: `null` até a confirmação por código. */
  own_phone: string | null;
  first_message_at: string | null;
  started_at: string;
}

export interface PlaygroundChatMessageBody {
  id: string;
  direction: 'in' | 'out';
  simulated: boolean;
  text: string;
  status: 'queued' | 'sent' | 'delivered' | 'read' | 'failed' | null;
  created_at: string;
  failure: string | null;
}

export interface PlaygroundConversationBody {
  contact: { name: string | null; phone: string };
  messages: PlaygroundChatMessageBody[];
}

export interface PlaygroundSimulatedBody {
  message: PlaygroundChatMessageBody;
  event: WebhookEvent;
  delivery_status: number | null;
}

type InstanceRow = {
  id: string;
  name: string;
  mode: PlaygroundMode;
  status: string;
  connected_phone: string | null;
  down_phone: string | null;
  down_since: Date | string | null;
  updated_at: Date | string;
};

const INSTANCE_COLUMNS =
  'id, name, mode, status, connected_phone, down_phone, down_since, updated_at';

const NO_QUEUE: WebhookQueue = {
  async send() {},
  async sendBatch() {},
};

export function playgroundRoutes(options: PlaygroundRoutesOptions = {}): Hono<DashboardEnv> {
  const app = new Hono<DashboardEnv>();
  const logger = options.logger ?? consoleLogger;

  app.use(dashboardSession({ originHint: 'Use o Playground pelo painel.' }));

  app.get('/:projectId', async (c) => {
    const projectId = await projectParam(c);
    const mode = modeParam(c.req.query('mode'));
    const body = await setup(c.get('db'), c.get('tenantId'), projectId, mode);
    return json(c, body);
  });

  app.post('/:projectId/instances/:instanceId/conversation', async (c) => {
    const projectId = await projectParam(c);
    const instance = await instanceParam(c, projectId);
    const phone = normalizePhone(toField(await readJson(c.req.raw)));
    const tenantId = c.get('tenantId');
    const body =
      instance.mode === 'test'
        ? await sandboxConversation(sandboxOf(c, options), tenantId, projectId, instance, phone)
        : await inboxConversation(c.get('db'), tenantId, instance, phone);
    return json(c, body);
  });

  app.post('/:projectId/instances/:instanceId/messages', async (c) => {
    const projectId = await projectParam(c);
    const tenantId = c.get('tenantId');
    const db = c.get('db');
    const publicInstanceId = c.req.param('instanceId');
    // A instância decide o modo da key sintética. Fora do projeto (ou inexistente), a rota
    // pública responde o `404` dela, com o mesmo corpo que o app receberia.
    const found = await findInstance(db, tenantId, projectId, publicInstanceId);
    const key: ApiKeyAuth = {
      keyId: '',
      tenantId,
      projectId,
      mode: found?.mode ?? 'test',
      tenantStatus: await tenantStatus(db, tenantId),
    };
    return sendThroughPublicRoute(c, key, publicInstanceId, options);
  });

  app.post('/:projectId/instances/:instanceId/simulate-inbound', async (c) => {
    const projectId = await projectParam(c);
    const instance = await instanceParam(c, projectId);
    if (instance.mode !== 'test') {
      throw new ApiError('instance_mode_mismatch', {
        detail: `A instância ${toPublicId('inst', instance.id)} é de produção: simular mensagem recebida só existe no modo teste.`,
        hint: 'Troque o Playground para o modo teste e escolha uma instância de teste.',
      });
    }
    const phone = normalizePhone(toField(await readJson(c.req.raw)));
    const tenantId = c.get('tenantId');
    const db = c.get('db');
    const sandbox = sandboxOf(c, options);
    const target = sandboxTarget(tenantId, projectId, instance.id);
    const result = await sandbox.simulateInbound(target, {
      from: phone,
      text: SIMULATED_INBOUND_TEXT,
    });
    const events = await sandbox.events(target);
    const event = events.find((item) => item.id === result.eventId);
    if (!event) throw new Error('playground: evento simulado não encontrado no sandbox');
    const deliveryStatus = await deliverInboundNow(c, db, tenantId, event, options, logger);
    const body: PlaygroundSimulatedBody = {
      message: {
        id: result.messageId,
        direction: 'in',
        simulated: true,
        text: SIMULATED_INBOUND_TEXT,
        status: null,
        created_at: event.created_at,
        failure: null,
      },
      event,
      delivery_status: deliveryStatus,
    };
    return json(c, body);
  });

  return app;
}

// ---- Envio pela rota pública ----

/**
 * Passa a requisição pela rota pública de envio, montada sob `/v1/instances` como no app, com a
 * key sintética e o banco da sessão já postos. O caminho interno é o público, então o problem+json
 * sai com o mesmo `instance` que o app receberia. Erro inesperado sobe para o `onError` do app.
 */
async function sendThroughPublicRoute(
  c: Context<DashboardEnv>,
  key: ApiKeyAuth,
  publicInstanceId: string,
  options: PlaygroundRoutesOptions,
): Promise<Response> {
  const requestId = (c.var as { requestId?: string }).requestId ?? 'none';
  const db = c.get('db');
  const baseSandbox = options.sandbox === undefined ? sandboxFromEnv(c.env) : options.sandbox;

  const bridge = new Hono<ApiKeyEnv>();
  bridge.use(async (inner, next) => {
    inner.set('apiKey', key);
    inner.set('db', db);
    (inner as unknown as { set(k: string, v: string): void }).set('requestId', requestId);
    await next();
  });
  bridge.route(
    '/v1/instances',
    messagesRoutes({
      ...(baseSandbox && { sandbox: playgroundSandbox(baseSandbox) }),
      ...(options.live && { live: options.live }),
      ...(options.waitMs !== undefined && { waitMs: options.waitMs }),
      ...(options.webhookQueue !== undefined && { webhookQueue: options.webhookQueue }),
      ...(options.idempotency && { idempotency: options.idempotency }),
      onLateFailure: (failure) =>
        (options.logger ?? consoleLogger)({
          level: 'warn',
          event: 'message_send_late_failure',
          request_id: failure.requestId,
          method: 'POST',
          route: '/dashboard/playground/:project_id/instances/:id/messages',
          status: 0,
          // Só o `code` do catálogo: nunca telefone ou conteúdo (D-40).
          error_name: `${failure.mode}:${failure.code}`,
        }),
    }),
  );
  bridge.onError((error, inner) => {
    if (!(error instanceof ApiError)) throw error;
    return problemResponse(problemFromApiError(error, { requestId, path: inner.req.path }));
  });

  const headers = new Headers({ 'Content-Type': 'application/json' });
  for (const name of ['Idempotency-Key', 'Zapet-Dedupe']) {
    const value = c.req.header(name);
    if (value !== undefined) headers.set(name, value);
  }
  const url = new URL(c.req.url);
  const inner = new Request(
    `${url.origin}/v1/instances/${encodeURIComponent(publicInstanceId)}/messages`,
    { method: 'POST', headers, body: await c.req.raw.text() },
  );
  // O mesmo `executionCtx` do Worker (o `waitUntil` do envio lento e do funil), se houver.
  const ctx = (executionContext(c) ?? undefined) as ExecutionContext | undefined;
  const response = await bridge.fetch(inner, c.env, ctx);
  // Resposta nova: os cabeçalhos ficam mutáveis para o CORS do painel.
  const out = new Response(response.body, response);
  out.headers.set('Cache-Control', 'no-store');
  return out;
}

/**
 * O sandbox do envio do Playground: o mesmo cliente, com `source: playground` no envio (os
 * eventos `message.sent`/`status`/`failed` saem com ela). O resto passa direto.
 */
function playgroundSandbox(client: SandboxClient): SandboxClient {
  return new Proxy(client, {
    get(target, property) {
      if (property === 'send') {
        const send: SandboxClient['send'] = (to, input) =>
          target.send(to, { ...input, source: 'playground' });
        return send;
      }
      const value: unknown = Reflect.get(target, property, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

// ---- Setup ----

async function setup(
  db: Db,
  tenantId: string,
  projectId: string,
  mode: PlaygroundMode,
): Promise<PlaygroundSetupBody> {
  // Em sequência: a requisição tem só duas conexões, e uma é da sessão.
  const funnel = await loadFunnel(db, tenantId);
  const rows = await db.withTenant(tenantId, async (tx) => {
    const instances = await tx.query<InstanceRow>(
      `SELECT ${INSTANCE_COLUMNS} FROM instances
        WHERE tenant_id = $1 AND project_id = $2 AND mode = $3
        ORDER BY created_at ASC, id ASC`,
      [tenantId, projectId, mode],
    );
    // Conta de antes do funil (sem o marco `signup`): o projeto mais antigo é do cadastro.
    const [first] = await tx.query<{ created_at: Date | string | null }>(
      'SELECT min(created_at) AS created_at FROM projects WHERE tenant_id = $1',
      [tenantId],
    );
    return { instances, first };
  });
  const firstMessage = funnel.steps.first_message?.at ?? null;
  return {
    project_id: toPublicId('proj', projectId),
    mode,
    instances: rows.instances.map(instanceBody),
    own_phone: null,
    first_message_at: firstMessage ? firstMessage.toISOString() : null,
    started_at: (funnel.signupAt ?? new Date(rows.first?.created_at ?? Date.now())).toISOString(),
  };
}

function instanceBody(row: InstanceRow): PlaygroundInstanceBody {
  const id = String(row.id);
  const connected = row.status === 'connected';
  const phone =
    row.mode === 'test' ? sandboxPhone(id) : (row.connected_phone ?? row.down_phone ?? null);
  let disconnectedAt: string | null = null;
  if (!connected) {
    const since = row.mode === 'live' ? (row.down_since ?? row.updated_at) : row.updated_at;
    disconnectedAt = new Date(since).toISOString();
  }
  return {
    id: toPublicId('inst', id),
    name: row.name,
    status: row.status,
    phone,
    disconnected_at: disconnectedAt,
  };
}

// ---- Conversa no sandbox ----

/**
 * A conversa da instância de teste com `phone`, montada dos eventos guardados no sandbox (os
 * últimos 100 da instância). O sandbox não guarda o conteúdo da enviada (o `message.sent` só
 * traz o tipo): a bolha da enviada mostra o tipo, e a tela troca pelo texto que ela mesma enviou.
 */
async function sandboxConversation(
  sandbox: SandboxClient,
  tenantId: string,
  projectId: string,
  instance: InstanceRow,
  phone: string,
): Promise<PlaygroundConversationBody> {
  const id = String(instance.id);
  const chatId = await phoneChatId(id, phone);
  const events = await sandbox.events(sandboxTarget(tenantId, projectId, id));
  const messages: PlaygroundChatMessageBody[] = [];
  const byId = new Map<string, PlaygroundChatMessageBody>();
  let name: string | null = null;

  for (const event of events) {
    const data = (event.data ?? {}) as Record<string, unknown>;
    const chat = objectOrNull(data.chat);
    const ofChat = chat?.chat_id === chatId;
    switch (event.type) {
      case 'message.sent': {
        if (!ofChat || typeof data.message_id !== 'string') break;
        const message: PlaygroundChatMessageBody = {
          id: data.message_id,
          direction: 'out',
          simulated: false,
          text: typeLabel(stringOr(data.type)),
          status: 'sent',
          created_at: event.created_at,
          failure: null,
        };
        messages.push(message);
        byId.set(message.id, message);
        break;
      }
      case 'message.status': {
        const known = typeof data.message_id === 'string' ? byId.get(data.message_id) : undefined;
        if (known && (data.status === 'delivered' || data.status === 'read')) {
          known.status = data.status;
        }
        break;
      }
      case 'message.failed': {
        if (typeof data.message_id !== 'string') break;
        const failure = stringOr(objectOrNull(data.error)?.detail);
        const known = byId.get(data.message_id);
        if (known) {
          known.status = 'failed';
          known.failure = failure;
        } else if (ofChat) {
          const message: PlaygroundChatMessageBody = {
            id: data.message_id,
            direction: 'out',
            simulated: false,
            text: typeLabel(null),
            status: 'failed',
            created_at: event.created_at,
            failure,
          };
          messages.push(message);
          byId.set(message.id, message);
        }
        break;
      }
      case 'message.received': {
        if (!ofChat) break;
        const message = objectOrNull(data.message);
        const messageId = stringOr(message?.id);
        if (!message || !messageId) break;
        name = stringOr(chat?.name) ?? name;
        messages.push({
          id: messageId,
          direction: 'in',
          // No sandbox, toda recebida é simulada (D-26).
          simulated: true,
          text: bubbleText(message),
          status: null,
          created_at: event.created_at,
          failure: null,
        });
        break;
      }
      default:
        break;
    }
  }
  return { contact: { name, phone }, messages: messages.slice(-CONVERSATION_LIMIT) };
}

// ---- Conversa de produção (Inbox, F3-06) ----

/**
 * A conversa da instância de produção com `phone`, das mensagens guardadas na Inbox (90 dias,
 * D-20). Contato ainda sem conversa: lista vazia.
 */
async function inboxConversation(
  db: Db,
  tenantId: string,
  instance: InstanceRow,
  phone: string,
): Promise<PlaygroundConversationBody> {
  const instanceId = String(instance.id);
  const [chat] = await db.withTenant(tenantId, (tx) =>
    tx.query<{ id: string; name: string | null }>(
      `SELECT id, name FROM chats
        WHERE tenant_id = $1 AND instance_id = $2 AND phone = $3 AND merged_into IS NULL
        ORDER BY updated_at DESC LIMIT 1`,
      [tenantId, instanceId, phone],
    ),
  );
  if (!chat) return { contact: { name: null, phone }, messages: [] };
  const page = await listMessages(
    db,
    { tenantId, instanceId },
    { chatId: String(chat.id), limit: String(CONVERSATION_LIMIT) },
  );
  const messages = [...page.data].reverse().map((item): PlaygroundChatMessageBody => {
    const record = item as unknown as Record<string, unknown>;
    return {
      id: item.id,
      direction: item.from_me ? 'out' : 'in',
      simulated: false,
      text: item.deleted_at ? 'Mensagem apagada' : bubbleText(record),
      status: item.from_me ? item.status : null,
      created_at: item.created_at,
      failure: null,
    };
  });
  return { contact: { name: chat.name ?? null, phone }, messages };
}

// ---- Entrega do evento simulado ----

/**
 * Entrega o `message.received` simulado no webhook de teste do projeto na hora (até os 8 s do
 * timeout), para a tela mostrar o status que o app respondeu. A entrega é a mesma da fila
 * (F2-10): uma linha em `webhook_deliveries`, e falha entra no backoff pela fila de verdade.
 * Sem endpoint de teste (ou pausado, ou sem a entrega configurada): `null`.
 */
async function deliverInboundNow(
  c: Context<DashboardEnv>,
  db: Db,
  tenantId: string,
  event: WebhookEvent,
  options: PlaygroundRoutesOptions,
  logger: Logger,
): Promise<number | null> {
  const secretsKey = usableSecretsKey(c.env?.WEBHOOK_SECRETS_KEY);
  if (!secretsKey) return null;
  const queue =
    (options.webhookQueue === undefined ? webhookQueueFromEnv(c.env) : options.webhookQueue) ??
    NO_QUEUE;
  // Captura a 1ª tentativa em vez de enfileirar: ela é feita aqui, agora.
  const captured: DeliverMessage[] = [];
  const keep = (body: WebhookQueueMessage) => {
    if (body.kind === 'deliver') captured.push(body);
  };
  await dispatchEvents(
    db,
    {
      async send(body) {
        keep(body);
      },
      async sendBatch(messages) {
        for (const message of messages) keep(message.body);
      },
    },
    tenantId,
    [event],
  );
  const message = captured[0];
  if (!message) return null;
  await deliverWebhook(
    { db, queue, secretsKey, logger, ...(options.fetch && { fetch: options.fetch }) },
    message,
  );
  const [row] = await db.withTenant(tenantId, (tx) =>
    tx.query<{ last_status_code: number | null }>(
      `SELECT last_status_code FROM webhook_deliveries
        WHERE tenant_id = $1 AND id = $2 AND event_created_at = $3`,
      [tenantId, message.delivery_id, message.event_created_at],
    ),
  );
  // Sem resposta HTTP (timeout, rede, URL bloqueada): o app não respondeu; a tela mostra erro.
  return row?.last_status_code ?? 0;
}

// ---- Parâmetros e leitura ----

/**
 * Projeto do path (`proj_...`, D-18), conferido na conta da sessão. Malformado ou de outra conta:
 * `404 not_found`, sem oráculo de existência.
 */
async function projectParam(c: Context<DashboardEnv>): Promise<string> {
  const uuid = fromPublicId('proj', c.req.param('projectId')) ?? '';
  const project = await getProject(c.get('db'), c.get('tenantId'), uuid);
  return project.id;
}

async function findInstance(
  db: Db,
  tenantId: string,
  projectId: string,
  publicId: string | undefined,
): Promise<InstanceRow | null> {
  const uuid = fromPublicId('inst', publicId);
  if (!uuid) return null;
  const [row] = await db.withTenant(tenantId, (tx) =>
    tx.query<InstanceRow>(
      `SELECT ${INSTANCE_COLUMNS} FROM instances
        WHERE tenant_id = $1 AND project_id = $2 AND id = $3`,
      [tenantId, projectId, uuid],
    ),
  );
  return row ?? null;
}

/** Instância do path, no projeto já conferido. Fora dele: `404`, como na API pública. */
async function instanceParam(c: Context<DashboardEnv>, projectId: string): Promise<InstanceRow> {
  const row = await findInstance(
    c.get('db'),
    c.get('tenantId'),
    projectId,
    c.req.param('instanceId'),
  );
  if (!row) {
    throw new ApiError('not_found', {
      detail: 'A instância não existe neste projeto.',
      hint: 'Escolha uma instância da lista do Playground.',
    });
  }
  return row;
}

async function tenantStatus(db: Db, tenantId: string): Promise<'active' | 'suspended'> {
  const [row] = await db.withTenant(tenantId, (tx) =>
    tx.query<{ status: string }>('SELECT status FROM tenants WHERE id = $1', [tenantId]),
  );
  return row?.status === 'suspended' ? 'suspended' : 'active';
}

function modeParam(raw: string | undefined): PlaygroundMode {
  if (raw === undefined || raw === 'test') return 'test';
  if (raw === 'live') return 'live';
  throw new ApiError('validation_failed', {
    detail: '`mode` precisa ser `test` ou `live`.',
    hint: 'Omita `mode` para o modo teste.',
  });
}

function sandboxOf(c: Context<DashboardEnv>, options: PlaygroundRoutesOptions): SandboxClient {
  const sandbox = options.sandbox === undefined ? sandboxFromEnv(c.env) : options.sandbox;
  if (!sandbox) throw new Error('playground: binding SANDBOX ausente');
  return sandbox;
}

function sandboxTarget(tenantId: string, projectId: string, instanceId: string): SandboxTarget {
  return { tenantId, projectId, instanceId, phone: sandboxPhone(instanceId) };
}

function toField(body: Record<string, unknown>): string {
  if (typeof body.to !== 'string' || body.to.trim() === '') {
    throw new ApiError('validation_failed', {
      detail: 'O campo `to` é obrigatório.',
      hint: 'Envie `to` com o telefone, ex.: "11 99999-9999".',
    });
  }
  return body.to;
}

function json(c: Context<DashboardEnv>, body: unknown): Response {
  // Telefone e conteúdo de mensagem: nenhum cache intermediário pode guardar.
  c.header('Cache-Control', 'no-store');
  return c.json(body as Record<string, unknown>);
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
      hint: 'Envie `Content-Type: application/json`.',
    });
  }
  return body as Record<string, unknown>;
}

// ---- Texto da bolha ----

const TYPE_LABELS: Readonly<Record<string, string>> = {
  text: 'Mensagem de texto',
  image: 'Imagem',
  video: 'Vídeo',
  audio: 'Áudio',
  document: 'Documento',
  sticker: 'Figurinha',
  location: 'Localização',
  contact: 'Contato',
  reaction: 'Reação',
};

export function typeLabel(type: string | null): string {
  return (type && TYPE_LABELS[type]) || 'Mensagem';
}

/** O que a bolha mostra: o texto, a legenda, o nome do arquivo ou o tipo. */
export function bubbleText(message: Record<string, unknown>): string {
  if (typeof message.text === 'string') return message.text;
  const type = stringOr(message.type);
  const part = type ? objectOrNull(message[type]) : null;
  const detail =
    stringOr(part?.caption) ??
    stringOr(part?.filename) ??
    stringOr(part?.name) ??
    stringOr(part?.emoji) ??
    stringOr(message.caption);
  return detail ?? typeLabel(type);
}

export function objectOrNull(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

export function stringOr(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null;
}
