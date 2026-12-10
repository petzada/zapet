// Log de entregas dos webhooks (F2-11, D-24, D-93.9, D-93.17): lista dos últimos 30 dias,
// detalhe de uma entrega, reenvio, "Enviar evento de teste" e o backlog de endpoint pausado.
// Tudo dentro da transação do tenant (`withTenant`), com filtro por `tenant_id` e pelo endpoint
// em toda consulta; a RLS é a segunda barreira (PLANO §1.2 regra 3).
//
// - Reenvio e evento de teste viram entregas novas (`kind` redelivery/test) com uma tentativa só,
//   feita na hora pela rota; a original fica como estava.
// - Backlog (D-93.9): entregas `paused` de até 72 h. A pessoa escolhe reenviar todas, só as N
//   mais recentes (o resto é descartado) ou descartar. As reenviadas voltam para a fila com
//   `redelivered: true` no envelope e as 8 tentativas de novo.
import {
  PAGE_LIMIT_DEFAULT,
  PAGE_LIMIT_MAX,
  type WebhookEvent,
  type WebhookEventType,
  WebhookEventTypeValues,
} from '@zapet/contracts';
import { type Db, isUuid, type TenantTx } from '@zapet/db';
import { ApiError } from '../errors.js';
import { toPublicId } from '../ids.js';
import { randomId, SANDBOX_API_VERSION } from '../sandbox/engine.js';
import {
  type DeliveryError,
  type DeliveryKind,
  markRedelivered,
  maxAttemptsFor,
} from './deliver.js';
import type { DeliverMessage, WebhookQueue, WebhookQueueMessage } from './queue.js';

/** Quanto tempo o log de entregas guarda (D-93.17). */
export const DELIVERY_LOG_DAYS = 30;
/** Quanto tempo uma entrega fica no backlog de endpoint pausado (D-93.9). */
export const BACKLOG_TTL_HOURS = 72;
/** Teto do "reenviar só as N mais recentes". */
export const BACKLOG_LATEST_MAX = 10_000;

export const DELIVERY_STATUSES = [
  'pending',
  'sending',
  'succeeded',
  'failed',
  'paused',
  'discarded',
  'expired',
] as const;
export type DeliveryStatus = (typeof DELIVERY_STATUSES)[number];

export const BACKLOG_ACTIONS = ['redeliver_all', 'redeliver_latest', 'discard'] as const;
export type BacklogAction = (typeof BACKLOG_ACTIONS)[number];

/** Instância de exemplo do evento de teste: não é de ninguém. */
const TEST_INSTANCE_UUID = '00000000-0000-0000-0000-000000000000';
const TEST_PHONE = '+5511999990000';
const TEST_CONTACT_PHONE = '+5511988887777';

export interface AttemptRecord {
  attempt: number;
  at: Date;
  statusCode: number | null;
  latencyMs: number | null;
  error: DeliveryError | null;
}

export interface DeliverySummary {
  id: string;
  endpointId: string;
  eventId: string;
  eventType: string;
  eventCreatedAt: Date;
  kind: DeliveryKind;
  redeliveryOf: string | null;
  redelivered: boolean;
  status: DeliveryStatus;
  attempts: number;
  maxAttempts: number;
  nextAttemptAt: Date | null;
  lastAttemptAt: Date | null;
  lastStatusCode: number | null;
  lastLatencyMs: number | null;
  lastError: DeliveryError | null;
  createdAt: Date;
}

export interface DeliveryDetail extends DeliverySummary {
  /** Envelope enviado (com `redelivered: true` quando é reenvio do backlog). */
  payload: unknown;
  /** Começo do corpo da última resposta do app do cliente. */
  responseBody: string | null;
  attemptLog: AttemptRecord[];
}

export interface DeliveryPage {
  data: DeliverySummary[];
  hasMore: boolean;
}

export interface ListDeliveriesOptions {
  limit?: string | null;
  startingAfter?: string | null;
  /** Status separados por vírgula. */
  status?: string | null;
  /** `true`: só entregas cuja última tentativa falhou ("Só falhas"). */
  failures?: string | null;
}

export interface BacklogSummary {
  count: number;
  oldestAt: Date | null;
  newestAt: Date | null;
  /** Quando a entrega mais antiga do backlog expira. */
  expiresAt: Date | null;
}

export interface BacklogResult {
  redelivered: number;
  discarded: number;
  /** Passaram das 72 h antes da escolha e foram expiradas. */
  expired: number;
}

type DeliveryRow = {
  id: string;
  endpoint_id: string;
  event_id: string;
  event_type: string;
  event_created_at: Date | string;
  kind: DeliveryKind;
  redelivery_of: string | null;
  redelivered: boolean;
  status: DeliveryStatus;
  attempts: number;
  next_attempt_at: Date | string | null;
  last_attempt_at: Date | string | null;
  last_status_code: number | null;
  last_latency_ms: number | null;
  last_error: DeliveryError | null;
  created_at: Date | string;
};

type DetailRow = DeliveryRow & {
  payload: unknown;
  last_response_body: string | null;
  attempt_log: unknown;
};

const SUMMARY_COLUMNS =
  'id, endpoint_id, event_id, event_type, event_created_at, kind, redelivery_of, redelivered, ' +
  'status, attempts, next_attempt_at, last_attempt_at, last_status_code, last_latency_ms, ' +
  'last_error, created_at';

/** Janela do log: o filtro pela chave de partição deixa o Postgres ignorar as partições velhas. */
const IN_WINDOW = `event_created_at >= now() - make_interval(days => ${DELIVERY_LOG_DAYS})`;
const IN_BACKLOG = `status = 'paused' AND created_at >= now() - make_interval(hours => ${BACKLOG_TTL_HOURS})`;

/** Entregas do endpoint nos últimos 30 dias, da mais nova para a mais antiga (D-50). */
export async function listDeliveries(
  db: Db,
  tenantId: string,
  endpointId: string,
  options: ListDeliveriesOptions = {},
): Promise<DeliveryPage> {
  const limit = parseLimit(options.limit);
  const statuses = parseStatuses(options.status);
  const failures = parseBoolean(options.failures, 'failures');
  return db.withTenant(tenantId, async (tx) => {
    await findEndpointId(tx, tenantId, endpointId);
    const params: unknown[] = [tenantId, endpointId];
    const where = ['tenant_id = $1', 'endpoint_id = $2', IN_WINDOW];
    if (statuses.length > 0) {
      params.push(statuses.join(','));
      where.push(`status = ANY(string_to_array($${params.length}, ','))`);
    }
    if (failures) where.push("last_attempt_at IS NOT NULL AND status <> 'succeeded'");
    const cursor = options.startingAfter?.trim() || null;
    if (cursor !== null) {
      params.push(await findCursor(tx, tenantId, endpointId, cursor));
      // A comparação fica no banco: o `timestamptz` tem microssegundos e o `Date` do JS não.
      where.push(
        `(created_at, id) < (SELECT c.created_at, c.id FROM webhook_deliveries c
                              WHERE c.tenant_id = $1 AND c.endpoint_id = $2
                                AND c.id = $${params.length} AND c.${IN_WINDOW})`,
      );
    }
    params.push(limit + 1);
    const rows = await tx.query<DeliveryRow>(
      `SELECT ${SUMMARY_COLUMNS} FROM webhook_deliveries
        WHERE ${where.join(' AND ')}
        ORDER BY created_at DESC, id DESC
        LIMIT $${params.length}`,
      params,
    );
    return { data: rows.slice(0, limit).map(toSummary), hasMore: rows.length > limit };
  });
}

/** Uma entrega do endpoint, com o envelope, a resposta do app e as tentativas. */
export async function getDelivery(
  db: Db,
  tenantId: string,
  endpointId: string,
  deliveryId: string,
): Promise<DeliveryDetail> {
  return db.withTenant(tenantId, async (tx) => {
    await findEndpointId(tx, tenantId, endpointId);
    return toDetail(await findDelivery(tx, tenantId, endpointId, deliveryId));
  });
}

/**
 * Cria a entrega de um evento de exemplo ("Enviar evento de teste", D-24), marcado com
 * `data.test: true`. Vale também com o endpoint pausado: é como a pessoa testa a URL.
 */
export async function createTestDelivery(
  db: Db,
  tenantId: string,
  endpointId: string,
  input: { type?: unknown },
): Promise<DeliverMessage> {
  const type = requireEventType(input.type);
  return db.withTenant(tenantId, async (tx) => {
    const endpoint = await findEndpoint(tx, tenantId, endpointId);
    const event = testEvent(type, endpoint.mode === 'live', String(endpoint.project_id));
    return insertDelivery(tx, tenantId, {
      endpointId: String(endpoint.id),
      eventId: event.id,
      eventType: event.type,
      eventCreatedAt: event.created_at,
      payload: JSON.stringify(event),
      kind: 'test',
      redeliveryOf: null,
    });
  });
}

/**
 * Reenvia uma entrega (botão "Reenviar"): entrega nova do mesmo evento, ligada à original. O
 * envelope é o mesmo (mesmo `id`, para o app deduplicar se já tiver processado).
 */
export async function createRedelivery(
  db: Db,
  tenantId: string,
  endpointId: string,
  deliveryId: string,
): Promise<DeliverMessage> {
  return db.withTenant(tenantId, async (tx) => {
    await findEndpointId(tx, tenantId, endpointId);
    const original = await findDelivery(tx, tenantId, endpointId, deliveryId);
    return insertDelivery(tx, tenantId, {
      endpointId: String(original.endpoint_id),
      eventId: original.event_id,
      eventType: original.event_type,
      eventCreatedAt: new Date(original.event_created_at).toISOString(),
      payload: payloadText(original.payload),
      kind: 'redelivery',
      // Reenvio de reenvio aponta para a entrega de origem.
      redeliveryOf: String(original.redelivery_of ?? original.id),
    });
  });
}

/** Tamanho do backlog do endpoint (entregas guardadas com ele pausado, até 72 h). */
export async function getBacklog(
  db: Db,
  tenantId: string,
  endpointId: string,
): Promise<BacklogSummary> {
  return db.withTenant(tenantId, async (tx) => {
    await findEndpointId(tx, tenantId, endpointId);
    const [row] = await tx.query<{
      count: number | string;
      oldest_at: Date | string | null;
      newest_at: Date | string | null;
    }>(
      `SELECT count(*) AS count, min(created_at) AS oldest_at, max(created_at) AS newest_at
         FROM webhook_deliveries
        WHERE tenant_id = $1 AND endpoint_id = $2 AND ${IN_BACKLOG}`,
      [tenantId, endpointId],
    );
    const oldestAt = row?.oldest_at ? new Date(row.oldest_at) : null;
    return {
      count: Number(row?.count ?? 0),
      oldestAt,
      newestAt: row?.newest_at ? new Date(row.newest_at) : null,
      expiresAt: oldestAt ? new Date(oldestAt.getTime() + BACKLOG_TTL_HOURS * 3_600_000) : null,
    };
  });
}

/**
 * A escolha da pessoa para o backlog (D-93.9): `redeliver_all`, `redeliver_latest` (as `limit`
 * mais recentes pela data do evento; as outras são descartadas) ou `discard`. Reenviar pede o
 * endpoint ativo. As reenviadas entram na fila dentro da transação: se a fila falhar, nada muda.
 */
export async function resolveBacklog(
  db: Db,
  queue: WebhookQueue,
  tenantId: string,
  endpointId: string,
  input: { action?: unknown; limit?: unknown },
): Promise<BacklogResult> {
  const action = requireBacklogAction(input.action);
  const limit = action === 'redeliver_latest' ? requireBacklogLimit(input.limit) : null;
  return db.withTenant(tenantId, async (tx) => {
    const endpoint = await findEndpoint(tx, tenantId, endpointId, true);
    if (action !== 'discard' && endpoint.status === 'paused') {
      throw new ApiError('validation_failed', {
        detail: 'O webhook está pausado: reative antes de reenviar os eventos guardados.',
        hint: 'Mande PATCH no webhook com `status: "active"` e depois escolha o que fazer com o backlog.',
      });
    }
    const expired = await tx.query<{ id: string }>(
      `UPDATE webhook_deliveries SET status = 'expired', updated_at = now()
        WHERE tenant_id = $1 AND endpoint_id = $2 AND status = 'paused'
          AND created_at < now() - make_interval(hours => ${BACKLOG_TTL_HOURS})
        RETURNING id`,
      [tenantId, endpointId],
    );
    const backlog = await tx.query<{ id: string }>(
      `SELECT id FROM webhook_deliveries
        WHERE tenant_id = $1 AND endpoint_id = $2 AND ${IN_BACKLOG}
        ORDER BY event_created_at DESC, id DESC
        FOR UPDATE`,
      [tenantId, endpointId],
    );
    const ids = backlog.map((r) => String(r.id));
    const keep = action === 'discard' ? 0 : action === 'redeliver_all' ? ids.length : (limit ?? 0);
    const toSend = ids.slice(0, keep);
    const toDiscard = ids.slice(keep);

    if (toDiscard.length > 0) {
      await tx.query(
        `UPDATE webhook_deliveries SET status = 'discarded', updated_at = now()
          WHERE tenant_id = $1 AND endpoint_id = $2 AND status = 'paused'
            AND id = ANY(string_to_array($3, ',')::uuid[])`,
        [tenantId, endpointId, toDiscard.join(',')],
      );
    }
    if (toSend.length > 0) {
      // As 8 tentativas recomeçam: o histórico da tentativa anterior à pausa sai do log.
      const sent = await tx.query<{ id: string; event_created_at: Date | string }>(
        `UPDATE webhook_deliveries
            SET status = 'pending', attempts = 0, redelivered = true, attempt_log = '[]'::jsonb,
                claimed_at = NULL, next_attempt_at = NULL, updated_at = now()
          WHERE tenant_id = $1 AND endpoint_id = $2 AND status = 'paused'
            AND id = ANY(string_to_array($3, ',')::uuid[])
          RETURNING id, event_created_at`,
        [tenantId, endpointId, toSend.join(',')],
      );
      const messages: { body: WebhookQueueMessage }[] = sent.map((row) => ({
        body: deliverMessage(tenantId, String(row.id), row.event_created_at),
      }));
      // A Queue aceita até 100 mensagens por `sendBatch`.
      for (let i = 0; i < messages.length; i += 100) {
        await queue.sendBatch(messages.slice(i, i + 100));
      }
    }
    return { redelivered: toSend.length, discarded: toDiscard.length, expired: expired.length };
  });
}

type EndpointRef = { id: string; project_id: string; mode: 'test' | 'live'; status: string };

async function findEndpoint(
  tx: TenantTx,
  tenantId: string,
  endpointId: string,
  forUpdate = false,
): Promise<EndpointRef> {
  const [row] = isUuid(endpointId)
    ? await tx.query<EndpointRef>(
        `SELECT id, project_id, mode, status FROM webhook_endpoints
          WHERE tenant_id = $1 AND id = $2${forUpdate ? ' FOR UPDATE' : ''}`,
        [tenantId, endpointId],
      )
    : [];
  if (!row) {
    throw new ApiError('not_found', {
      detail: 'Webhook não encontrado nesta conta.',
      hint: 'Confira o id (wh_...) na lista de webhooks do painel.',
    });
  }
  return row;
}

async function findEndpointId(tx: TenantTx, tenantId: string, endpointId: string): Promise<void> {
  await findEndpoint(tx, tenantId, endpointId);
}

async function findDelivery(
  tx: TenantTx,
  tenantId: string,
  endpointId: string,
  deliveryId: string,
): Promise<DetailRow> {
  const [row] = isUuid(deliveryId)
    ? await tx.query<DetailRow>(
        `SELECT ${SUMMARY_COLUMNS}, payload, last_response_body, attempt_log
           FROM webhook_deliveries
          WHERE tenant_id = $1 AND endpoint_id = $2 AND id = $3 AND ${IN_WINDOW}`,
        [tenantId, endpointId, deliveryId],
      )
    : [];
  if (!row) {
    throw new ApiError('not_found', {
      detail: 'Entrega não encontrada neste webhook.',
      hint: `Confira o id (dlv_...) no log de entregas. O log guarda ${DELIVERY_LOG_DAYS} dias.`,
    });
  }
  return row;
}

async function findCursor(
  tx: TenantTx,
  tenantId: string,
  endpointId: string,
  raw: string,
): Promise<string> {
  const [row] = isUuid(raw)
    ? await tx.query<{ id: string }>(
        `SELECT id FROM webhook_deliveries
          WHERE tenant_id = $1 AND endpoint_id = $2 AND id = $3 AND ${IN_WINDOW}`,
        [tenantId, endpointId, raw],
      )
    : [];
  if (!row) {
    throw new ApiError('validation_failed', {
      detail: 'O cursor não é uma entrega desta lista.',
      hint: 'Use em `starting_after` o `id` (dlv_...) de uma entrega recebida nesta lista.',
    });
  }
  return String(row.id);
}

interface NewDelivery {
  endpointId: string;
  eventId: string;
  eventType: string;
  eventCreatedAt: string;
  payload: string;
  kind: DeliveryKind;
  redeliveryOf: string | null;
}

async function insertDelivery(
  tx: TenantTx,
  tenantId: string,
  input: NewDelivery,
): Promise<DeliverMessage> {
  const [row] = await tx.query<{ id: string; event_created_at: Date | string }>(
    `INSERT INTO webhook_deliveries
       (tenant_id, endpoint_id, event_id, event_type, event_created_at, payload, status, kind,
        redelivery_of)
     VALUES ($1, $2, $3, $4, $5, $6::json, 'pending', $7, $8)
     RETURNING id, event_created_at`,
    [
      tenantId,
      input.endpointId,
      input.eventId,
      input.eventType,
      input.eventCreatedAt,
      input.payload,
      input.kind,
      input.redeliveryOf,
    ],
  );
  if (!row) throw new Error('webhooks: INSERT sem retorno');
  return deliverMessage(tenantId, String(row.id), row.event_created_at);
}

function deliverMessage(
  tenantId: string,
  deliveryId: string,
  eventCreatedAt: Date | string,
): DeliverMessage {
  return {
    v: 1,
    kind: 'deliver',
    tenant_id: tenantId,
    delivery_id: deliveryId,
    event_created_at: new Date(eventCreatedAt).toISOString(),
    attempt: 0,
  };
}

/** Envelope de exemplo no formato da D-93.6, marcado com `data.test: true`. */
export function testEvent(
  type: WebhookEventType,
  livemode: boolean,
  projectId: string,
): WebhookEvent {
  const isMessage = type.startsWith('message.');
  return {
    id: randomId('evt'),
    type,
    created_at: new Date().toISOString(),
    livemode,
    project_id: toPublicId('proj', projectId),
    instance_id: toPublicId('inst', TEST_INSTANCE_UUID),
    connected_phone: TEST_PHONE,
    api_version: SANDBOX_API_VERSION,
    from_me: isMessage ? type !== 'message.received' : null,
    source: isMessage ? (type === 'message.received' ? 'phone' : 'api') : null,
    redelivered: false,
    data: { test: true, ...testData(type) },
  };
}

function testData(type: WebhookEventType): Record<string, unknown> {
  const messageId = randomId('msg');
  const chat = {
    chat_id: 'chat_teste',
    type: 'user',
    phone: TEST_CONTACT_PHONE,
    name: 'Contato de teste',
  };
  switch (type) {
    case 'message.received':
      return { chat, message: { id: messageId, type: 'text', text: 'Evento de teste do Zapet' } };
    case 'message.sent':
      return { message_id: messageId, status: 'sent', type: 'text', chat };
    case 'message.status':
      return { message_id: messageId, status: 'delivered' };
    case 'message.failed':
      return { message_id: messageId, status: 'failed' };
    case 'message.edited':
    case 'message.deleted':
      return { message_id: messageId, chat };
    case 'instance.connected':
      return { phone: TEST_PHONE };
    case 'instance.disconnected':
      return { reason: 'unknown' };
    case 'instance.phone_changed':
      return { phone: TEST_PHONE, previous_phone: TEST_CONTACT_PHONE };
    default:
      return {};
  }
}

function payloadText(payload: unknown): string {
  return typeof payload === 'string' ? payload : JSON.stringify(payload);
}

function toSummary(row: DeliveryRow): DeliverySummary {
  return {
    id: String(row.id),
    endpointId: String(row.endpoint_id),
    eventId: row.event_id,
    eventType: row.event_type,
    eventCreatedAt: new Date(row.event_created_at),
    kind: row.kind,
    redeliveryOf: row.redelivery_of === null ? null : String(row.redelivery_of),
    redelivered: row.redelivered === true,
    status: row.status,
    attempts: Number(row.attempts),
    maxAttempts: maxAttemptsFor(row.kind),
    nextAttemptAt: dateOrNull(row.next_attempt_at),
    lastAttemptAt: dateOrNull(row.last_attempt_at),
    lastStatusCode: row.last_status_code === null ? null : Number(row.last_status_code),
    lastLatencyMs: row.last_latency_ms === null ? null : Number(row.last_latency_ms),
    lastError: row.last_error,
    createdAt: new Date(row.created_at),
  };
}

function toDetail(row: DetailRow): DeliveryDetail {
  const text = payloadText(row.payload);
  const log = typeof row.attempt_log === 'string' ? JSON.parse(row.attempt_log) : row.attempt_log;
  return {
    ...toSummary(row),
    payload: JSON.parse(row.redelivered ? markRedelivered(text) : text),
    responseBody: row.last_response_body,
    attemptLog: (Array.isArray(log) ? log : []).map((entry: Record<string, unknown>) => ({
      attempt: Number(entry.attempt),
      at: new Date(String(entry.at)),
      statusCode: entry.status_code == null ? null : Number(entry.status_code),
      latencyMs: entry.latency_ms == null ? null : Number(entry.latency_ms),
      error: (entry.error ?? null) as DeliveryError | null,
    })),
  };
}

function dateOrNull(value: Date | string | null): Date | null {
  return value === null ? null : new Date(value);
}

function parseLimit(raw: string | null | undefined): number {
  if (raw === undefined || raw === null || raw.trim() === '') return PAGE_LIMIT_DEFAULT;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1 || n > PAGE_LIMIT_MAX) {
    throw new ApiError('validation_failed', {
      detail: `\`limit\` precisa ser um inteiro de 1 a ${PAGE_LIMIT_MAX}.`,
      hint: `Sem \`limit\`, a página traz ${PAGE_LIMIT_DEFAULT} entregas.`,
    });
  }
  return n;
}

function parseStatuses(raw: string | null | undefined): DeliveryStatus[] {
  if (raw === undefined || raw === null || raw.trim() === '') return [];
  const values = raw.split(',').map((s) => s.trim());
  for (const value of values) {
    if (!(DELIVERY_STATUSES as readonly string[]).includes(value)) {
      throw new ApiError('validation_failed', {
        detail: `\`status\` aceita: ${DELIVERY_STATUSES.join(', ')}.`,
        hint: 'Separe vários por vírgula, ex.: `status=failed,pending`.',
      });
    }
  }
  return values as DeliveryStatus[];
}

function parseBoolean(raw: string | null | undefined, name: string): boolean {
  if (raw === undefined || raw === null || raw === '' || raw === 'false') return false;
  if (raw === 'true') return true;
  throw new ApiError('validation_failed', {
    detail: `\`${name}\` precisa ser "true" ou "false".`,
    hint: `Use \`${name}=true\` para ver só as entregas que falharam.`,
  });
}

function requireEventType(raw: unknown): WebhookEventType {
  if (raw === undefined || raw === null) return 'message.received';
  if (typeof raw === 'string' && (WebhookEventTypeValues as readonly string[]).includes(raw)) {
    return raw as WebhookEventType;
  }
  throw new ApiError('validation_failed', {
    detail: '`type` não é um tipo de evento do Zapet.',
    hint: `Use um destes: ${WebhookEventTypeValues.join(', ')}. Sem \`type\`, vai um message.received.`,
  });
}

function requireBacklogAction(raw: unknown): BacklogAction {
  if (typeof raw === 'string' && (BACKLOG_ACTIONS as readonly string[]).includes(raw)) {
    return raw as BacklogAction;
  }
  throw new ApiError('validation_failed', {
    detail: '`action` precisa ser "redeliver_all", "redeliver_latest" ou "discard".',
    hint: 'Reenviar todos, só os mais recentes (com `limit`) ou descartar os eventos guardados.',
  });
}

function requireBacklogLimit(raw: unknown): number {
  if (typeof raw === 'number' && Number.isInteger(raw) && raw >= 1 && raw <= BACKLOG_LATEST_MAX) {
    return raw;
  }
  throw new ApiError('validation_failed', {
    detail: `\`limit\` precisa ser um inteiro de 1 a ${BACKLOG_LATEST_MAX}.`,
    hint: 'Com "redeliver_latest", `limit` diz quantos dos eventos mais recentes reenviar; os outros são descartados.',
  });
}
