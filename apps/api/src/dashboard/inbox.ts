// Rotas da tela Inbox do painel (F3-21), em `/dashboard/inbox`, pela sessão do painel (nunca por
// API key). Contrato em `@zapet/contracts` (`dashboard-inbox.ts`).
//
// As regras são as da Inbox pública: listar conversas e mensagens, o corte da retenção da
// instância (D-140) e a busca `q` (F8-02) vêm de `../inbox/store.ts`; exportar, apagar e ligar ou
// desligar a Inbox (F3-08), de `../inbox/lgpd.ts`. Aqui só entra o que é da tela:
// - a prévia da última mensagem de cada conversa (lista da esquerda);
// - a URL assinada curta da mídia (10 min, nunca o fornecedor) e o nome do agente que respondeu;
// - os números do contato e a pausa do agente na conversa, com "Devolver ao agente".
//
// Instância de outra conta: `404 not_found`, igual a um id que não existe. Tudo filtrado por
// `tenant_id`, com a RLS como segunda barreira (D-56, D-121). Conteúdo de mensagem, termo
// buscado e telefone nunca vão para log (D-40).
import {
  DASHBOARD_INBOX_PATH,
  DASHBOARD_MEDIA_URL_TTL_SECONDS,
  type DashboardInboxAgentPause,
  type DashboardInboxChat,
  type DashboardInboxChatDetail,
  type DashboardInboxChatList,
  type DashboardInboxMedia,
  type DashboardInboxMessage,
  type DashboardInboxMessageList,
  type DashboardInboxPreview,
  type InboxChat,
  type InboxMessage,
} from '@zapet/contracts';
import { type Db, isUuid, type TenantTx } from '@zapet/db';
import { type Context, Hono } from 'hono';
import { ApiError } from '../errors.js';
import { fromPublicId } from '../ids.js';
import {
  chatExportCsv,
  deleteChatData,
  exportChatData,
  type LgpdMediaBucket,
  parseInboxSettingsUpdate,
  updateInboxSettings,
} from '../inbox/lgpd.js';
import { DAY_MS, retentionOf } from '../inbox/record.js';
import {
  CHAT_ID_RE,
  chatFamily,
  type InboxScope,
  listChats,
  listMessages,
} from '../inbox/store.js';
import { baseUrlFor, type MediaConfig, mediaConfigFromEnv } from '../media/config.js';
import { mediaUrl, signMediaToken } from '../media/signing.js';
import { type DashboardEnv, dashboardSession } from './session.js';

export { DASHBOARD_INBOX_PATH };

export interface DashboardInboxRoutesOptions {
  /** Mídia (F3-07): URL assinada e apagar do R2. Padrão: a do env (`MEDIA_BUCKET`). */
  readonly media?: MediaConfig | null;
  /** Relógio (testes): validade da URL da mídia e pausa do agente. */
  readonly now?: () => number;
}

type Mode = 'test' | 'live';

interface Target {
  readonly scope: InboxScope;
  readonly projectId: string;
  readonly mode: Mode;
  readonly inboxEnabled: boolean;
  readonly retentionDays: number;
}

const MEDIA_TYPES = new Set(['image', 'video', 'audio', 'document', 'sticker']);

export function dashboardInboxRoutes(
  options: DashboardInboxRoutesOptions = {},
): Hono<DashboardEnv> {
  const app = new Hono<DashboardEnv>();
  const now = options.now ?? Date.now;
  const mediaConfig = (c: Context<DashboardEnv>): MediaConfig | null =>
    options.media !== undefined ? options.media : mediaConfigFromEnv(c.env);
  const bucket = (c: Context<DashboardEnv>): LgpdMediaBucket => mediaConfig(c)?.bucket ?? null;

  app.use(dashboardSession({ originHint: 'Consulte a Inbox pelo painel.' }));

  app.get('/instances/:id/chats', async (c) => {
    const target = await targetOf(c);
    const db = c.get('db');
    const page = await listChats(db, target.scope, paging(c), new Date(now()));
    const previews = await lastMessages(
      db,
      target,
      page.data.map((chat) => chat.id),
      new Date(now()),
    );
    return send(c, {
      data: page.data.map(
        (chat): DashboardInboxChat => ({ ...chat, last_message: previews.get(chat.id) ?? null }),
      ),
      has_more: page.hasMore,
      inbox_enabled: target.inboxEnabled,
      retention_days: target.retentionDays,
    } satisfies DashboardInboxChatList);
  });

  app.get('/instances/:id/messages', async (c) => {
    const target = await targetOf(c);
    const db = c.get('db');
    const page = await listMessages(
      db,
      target.scope,
      { ...paging(c), chatId: c.req.query('chat_id') ?? null, q: c.req.query('q') ?? null },
      new Date(now()),
    );
    const config = mediaConfig(c);
    const [media, agents, chats] = await Promise.all([
      config
        ? signedMedia(db, target, config, baseUrlFor(config, c.req.url), page.data, now())
        : null,
      agentNames(db, target.scope, page.data),
      chatsById(db, target.scope, [...new Set(page.data.map((m) => m.chat_id))]),
    ]);
    return send(c, {
      data: page.data.map(
        (message): DashboardInboxMessage => ({
          message,
          media: media?.get(message.id) ?? null,
          agent_name: agents.get(message.id) ?? null,
        }),
      ),
      has_more: page.hasMore,
      chats,
      retention_days: target.retentionDays,
    } satisfies DashboardInboxMessageList);
  });

  app.get('/instances/:id/chats/:chat_id', async (c) => {
    const target = await targetOf(c);
    return send(c, await chatDetail(c.get('db'), target, chatParam(c), new Date(now())));
  });

  app.post('/instances/:id/chats/:chat_id/agent/resume', async (c) => {
    const target = await targetOf(c);
    const db = c.get('db');
    const chatId = chatParam(c);
    await db.withTenant(target.scope.tenantId, async (tx) => {
      const family = await requireFamily(tx, target.scope, chatId);
      await tx.query(
        `UPDATE agent_conversations
            SET paused_until = NULL, paused_reason = NULL, paused_message_id = NULL,
                updated_at = now()
          WHERE tenant_id = $1 AND instance_id = $2 AND chat_id = ANY(string_to_array($3, ','))`,
        [target.scope.tenantId, target.scope.instanceId, family.join(',')],
      );
    });
    return send(c, await chatDetail(db, target, chatId, new Date(now())));
  });

  app.get('/instances/:id/chats/:chat_id/data', async (c) => {
    const format = c.req.query('format') ?? 'json';
    if (format !== 'json' && format !== 'csv') {
      throw new ApiError('validation_failed', {
        detail: '`format` precisa ser `json` ou `csv`.',
        hint: 'Omita `format` para receber JSON.',
      });
    }
    const target = await targetOf(c);
    const data = await exportChatData(c.get('db'), target.scope, c.req.param('chat_id'));
    if (format === 'json') return send(c, data);
    c.header('Cache-Control', 'no-store');
    c.header('Content-Type', 'text/csv; charset=utf-8');
    c.header('Content-Disposition', `attachment; filename="${data.chat.id}.csv"`);
    return c.body(chatExportCsv(data));
  });

  app.delete('/instances/:id/chats/:chat_id/data', async (c) => {
    const target = await targetOf(c);
    return send(
      c,
      await deleteChatData(c.get('db'), target.scope, c.req.param('chat_id'), bucket(c)),
    );
  });

  app.patch('/instances/:id/inbox', async (c) => {
    const update = parseInboxSettingsUpdate(await readJson(c.req.raw));
    const target = await targetOf(c);
    return send(c, await updateInboxSettings(c.get('db'), target.scope, update, bucket(c)));
  });

  return app;
}

/** A instância do path, na conta da sessão. Outra conta ou id inválido: `404`. */
async function targetOf(c: Context<DashboardEnv>): Promise<Target> {
  const uuid = fromPublicId('inst', c.req.param('id') ?? '') ?? '';
  const tenantId = c.get('tenantId');
  const [row] = isUuid(uuid)
    ? await c.get('db').withTenant(tenantId, (tx) =>
        tx.query<{
          project_id: string;
          mode: Mode;
          inbox_enabled: boolean;
          retention_days: number | null;
        }>(
          `SELECT project_id, mode, inbox_enabled, retention_days FROM instances
            WHERE tenant_id = $1 AND id = $2`,
          [tenantId, uuid],
        ),
      )
    : [];
  if (!row) {
    throw new ApiError('not_found', {
      detail: 'Essa instância não existe nesta conta.',
      hint: 'Confira o ID na tela Instâncias do painel.',
    });
  }
  return {
    scope: { tenantId, instanceId: uuid },
    projectId: String(row.project_id),
    mode: row.mode,
    inboxEnabled: row.inbox_enabled,
    retentionDays: retentionOf(row.retention_days),
  };
}

function chatParam(c: Context<DashboardEnv>): string {
  const chatId = c.req.param('chat_id') ?? '';
  if (!CHAT_ID_RE.test(chatId)) {
    throw new ApiError('validation_failed', {
      detail: '`chat_id` precisa ser o id de uma conversa (`chat_...`).',
      hint: 'Use o `id` de uma conversa da lista da Inbox.',
    });
  }
  return chatId;
}

async function requireFamily(tx: TenantTx, scope: InboxScope, chatId: string): Promise<string[]> {
  const family = await chatFamily(tx, scope, chatId);
  if (family.length === 0) throw chatNotFound();
  return family;
}

function chatNotFound(): ApiError {
  return new ApiError('not_found', {
    detail: 'Essa conversa não existe nesta instância.',
    hint: 'Ela pode ter sido apagada ou ter passado do prazo da Inbox.',
  });
}

type ChatRow = {
  id: string;
  type: 'user' | 'group';
  phone: string | null;
  name: string | null;
  last_message_at: Date | string | null;
  created_at: Date | string;
  merged_into: string | null;
};

function chatBody(row: ChatRow): InboxChat {
  return {
    id: row.id,
    type: row.type,
    phone: row.phone,
    name: row.name,
    last_message_at: iso(row.last_message_at ?? row.created_at),
    created_at: iso(row.created_at),
  };
}

/** Números do contato no prazo da instância e a pausa do agente na conversa. */
async function chatDetail(
  db: Db,
  target: Target,
  chatId: string,
  at: Date,
): Promise<DashboardInboxChatDetail> {
  const { tenantId, instanceId } = target.scope;
  return db.withTenant(tenantId, async (tx) => {
    const family = await requireFamily(tx, target.scope, chatId);
    const ids = family.join(',');
    const cutoff = new Date(at.getTime() - target.retentionDays * DAY_MS);
    const [chat] = await tx.query<ChatRow>(
      `SELECT id, type, phone, name, last_message_at, created_at, merged_into FROM chats
        WHERE tenant_id = $1 AND instance_id = $2 AND id = ANY(string_to_array($3, ','))
          AND merged_into IS NULL`,
      [tenantId, instanceId, ids],
    );
    if (!chat) throw chatNotFound();
    const [counts] = await tx.query<{ total: number; received: number }>(
      `SELECT count(*)::int AS total, count(*) FILTER (WHERE NOT from_me)::int AS received
         FROM inbox_messages
        WHERE tenant_id = $1 AND instance_id = $2 AND chat_id = ANY(string_to_array($3, ','))
          AND created_at >= $4`,
      [tenantId, instanceId, ids, cutoff],
    );
    const [pause] = await tx.query<{
      paused_until: Date | string | null;
      paused_reason: DashboardInboxAgentPause | null;
    }>(
      `SELECT paused_until, paused_reason FROM agent_conversations
        WHERE tenant_id = $1 AND instance_id = $2 AND chat_id = ANY(string_to_array($3, ','))
          AND paused_until > $4
        ORDER BY paused_until DESC
        LIMIT 1`,
      [tenantId, instanceId, ids, at],
    );
    return {
      chat: chatBody(chat),
      messages: Number(counts?.total ?? 0),
      received: Number(counts?.received ?? 0),
      agent_paused_until: pause?.paused_until ? iso(pause.paused_until) : null,
      agent_pause_reason: pause?.paused_until ? (pause.paused_reason ?? null) : null,
      retention_days: target.retentionDays,
    };
  });
}

/**
 * Última mensagem no prazo de cada conversa da página, contando as fundidas nela (D-19). O
 * conteúdo vira só a prévia da lista; nada dele sai daqui para log.
 */
async function lastMessages(
  db: Db,
  target: Target,
  chatIds: readonly string[],
  at: Date,
): Promise<Map<string, DashboardInboxPreview>> {
  const previews = new Map<string, DashboardInboxPreview>();
  if (chatIds.length === 0) return previews;
  const { tenantId, instanceId } = target.scope;
  const cutoff = new Date(at.getTime() - target.retentionDays * DAY_MS);
  const rows = await db.withTenant(tenantId, (tx) =>
    tx.query<{
      root: string;
      type: string;
      from_me: boolean;
      content: Record<string, unknown> | string | null;
      deleted_at: Date | string | null;
    }>(
      `SELECT DISTINCT ON (k.root) k.root, m.type, m.from_me, m.content, m.deleted_at
         FROM (SELECT id AS root, id FROM chats
                WHERE tenant_id = $1 AND instance_id = $2 AND id = ANY(string_to_array($3, ','))
               UNION ALL
               SELECT merged_into AS root, id FROM chats
                WHERE tenant_id = $1 AND instance_id = $2
                  AND merged_into = ANY(string_to_array($3, ','))) k
         JOIN inbox_messages m
           ON m.tenant_id = $1 AND m.instance_id = $2 AND m.chat_id = k.id AND m.created_at >= $4
        ORDER BY k.root, m.created_at DESC, m.id DESC`,
      [tenantId, instanceId, chatIds.join(','), cutoff],
    ),
  );
  for (const row of rows) {
    const content = parseContent(row.content);
    const inner = content[row.type];
    const media =
      typeof inner === 'object' && inner !== null ? (inner as Record<string, unknown>) : {};
    const text =
      row.type === 'text'
        ? stringOrNull(content.text)
        : (stringOrNull(media.caption) ?? stringOrNull(media.filename) ?? null);
    previews.set(String(row.root), {
      type: row.type,
      text: row.deleted_at === null ? text : null,
      from_me: row.from_me,
      deleted: row.deleted_at !== null,
      seconds: typeof media.seconds === 'number' ? media.seconds : null,
    });
  }
  return previews;
}

/**
 * URL assinada curta de cada mídia da página, pelo mesmo token da `/v1` (`/media/<token>`), com
 * a validade cortada em 10 min e no prazo da mídia. Só mídia do projeto e do modo da instância,
 * ainda no prazo (a mesma condição de `findMedia`).
 */
async function signedMedia(
  db: Db,
  target: Target,
  config: MediaConfig,
  base: string,
  messages: readonly InboxMessage[],
  at: number,
): Promise<Map<string, DashboardInboxMedia>> {
  const wanted = new Map<string, string>();
  for (const message of messages) {
    if (message.deleted_at !== null || !MEDIA_TYPES.has(message.type)) continue;
    const inner = (message as unknown as Record<string, unknown>)[message.type];
    const raw =
      typeof inner === 'object' && inner !== null
        ? (inner as Record<string, unknown>).media_id
        : null;
    const uuid = typeof raw === 'string' ? fromPublicId('med', raw) : null;
    if (uuid && isUuid(uuid)) wanted.set(message.id, uuid);
  }
  const signed = new Map<string, DashboardInboxMedia>();
  if (wanted.size === 0) return signed;
  const rows = await db.withTenant(target.scope.tenantId, (tx) =>
    tx.query<{ id: string; r2_key: string; expires_at: Date | string }>(
      `SELECT id, r2_key, expires_at FROM media
        WHERE tenant_id = $1 AND project_id = $2 AND mode = $3
          AND id = ANY(string_to_array($4, ',')::uuid[]) AND expires_at > $5`,
      [
        target.scope.tenantId,
        target.projectId,
        target.mode,
        [...new Set(wanted.values())].join(','),
        new Date(at),
      ],
    ),
  );
  const byId = new Map(rows.map((row) => [String(row.id), row]));
  for (const [messageId, uuid] of wanted) {
    const row = byId.get(uuid);
    if (!row) continue;
    const expiresAt = Math.min(
      at + DASHBOARD_MEDIA_URL_TTL_SECONDS * 1000,
      new Date(row.expires_at).getTime(),
    );
    const token = await signMediaToken(config.secret, {
      mediaId: uuid,
      key: row.r2_key,
      expiresAt,
    });
    signed.set(messageId, {
      url: mediaUrl(base, token),
      expires_at: new Date(Math.floor(expiresAt / 1000) * 1000).toISOString(),
    });
  }
  return signed;
}

/** Respostas mandadas por agente (D-138): `reply_message_id` da execução → nome do agente. */
async function agentNames(
  db: Db,
  scope: InboxScope,
  messages: readonly InboxMessage[],
): Promise<Map<string, string>> {
  const ids = messages.filter((m) => m.from_me).map((m) => m.id);
  const names = new Map<string, string>();
  if (ids.length === 0) return names;
  const rows = await db.withTenant(scope.tenantId, (tx) =>
    tx.query<{ reply_message_id: string; name: string | null }>(
      `SELECT r.reply_message_id, a.name
         FROM agent_runs r
         LEFT JOIN agents a ON a.tenant_id = r.tenant_id AND a.id = r.agent_id
        WHERE r.tenant_id = $1 AND r.instance_id = $2
          AND r.reply_message_id = ANY(string_to_array($3, ','))`,
      [scope.tenantId, scope.instanceId, ids.join(',')],
    ),
  );
  // Agente já excluído: a bolha ainda diz que foi um agente.
  for (const row of rows) names.set(String(row.reply_message_id), row.name ?? 'Agente');
  return names;
}

async function chatsById(db: Db, scope: InboxScope, ids: readonly string[]): Promise<InboxChat[]> {
  if (ids.length === 0) return [];
  const rows = await db.withTenant(scope.tenantId, (tx) =>
    tx.query<ChatRow>(
      `SELECT id, type, phone, name, last_message_at, created_at, merged_into FROM chats
        WHERE tenant_id = $1 AND instance_id = $2 AND id = ANY(string_to_array($3, ','))`,
      [scope.tenantId, scope.instanceId, ids.join(',')],
    ),
  );
  return rows.map(chatBody);
}

function parseContent(raw: Record<string, unknown> | string | null): Record<string, unknown> {
  if (raw === null) return {};
  if (typeof raw !== 'string') return raw;
  try {
    const parsed: unknown = JSON.parse(raw);
    return typeof parsed === 'object' && parsed !== null ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function stringOrNull(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null;
}

function paging(c: Context<DashboardEnv>) {
  return {
    limit: c.req.query('limit') ?? null,
    startingAfter: c.req.query('starting_after') ?? null,
    endingBefore: c.req.query('ending_before') ?? null,
    since: c.req.query('since') ?? null,
  };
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
      hint: 'Envie `Content-Type: application/json` com um objeto, ex.: {"enabled": true}.',
    });
  }
  return body as Record<string, unknown>;
}

function send(c: Context<DashboardEnv>, body: unknown): Response {
  c.header('Cache-Control', 'no-store');
  return c.json(body);
}

function iso(value: Date | string): string {
  return new Date(value).toISOString();
}
