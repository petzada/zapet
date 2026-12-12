// Listagens da Inbox (F3-06, D-15): conversas, contatos e mensagens de uma instância, com a
// paginação por cursor da D-50/D-93.14 (`limit`, `starting_after`, `ending_before`, `since`,
// ordem decrescente). Tudo dentro da transação do tenant, com `tenant_id` em toda consulta e a
// RLS como segunda barreira (PLANO §1.2 regra 3).
//
// A instância já vem conferida pela rota (projeto e modo da key, `getInstance`). Só aparece o
// que está na retenção da instância (D-140: 7, 30 ou 90 dias, `instances.retention_days`): a
// limpeza diária apaga o resto, e a consulta já não mostra o que passou do corte entre uma
// limpeza e outra.
//
// - Conversas: as com mensagem na janela, pela última mensagem (`since` filtra por ela).
// - Contatos: pessoas (não grupos) que a instância conheceu, pela data em que o Zapet as viu.
// - Mensagens: pela data da mensagem; `chat_id` filtra por conversa, seguindo as conversas
//   fundidas nela (LID + telefone, D-19). `q` busca por trecho no texto e na legenda (F8-02):
//   `LIKE lower(trecho)` sobre `app.inbox_search_text(content)` (já em minúsculas), a expressão
//   do índice de trigramas da migration 0022. O termo buscado nunca vai para log (D-40).
import type { InboxChat, InboxContact, InboxMessage, WebhookEventSource } from '@zapet/contracts';
import type { Db, TenantTx } from '@zapet/db';
import { ApiError } from '../errors.js';
import { toPublicId } from '../ids.js';
import { DAY_MS, retentionOf } from './record.js';

export const INBOX_LIMIT_DEFAULT = 50;
export const INBOX_LIMIT_MAX = 100;
/** Busca: trecho de 3 a 100 caracteres (o trigrama precisa de 3 para usar o índice). */
export const INBOX_SEARCH_MIN = 3;
export const INBOX_SEARCH_MAX = 100;

export interface InboxListOptions {
  limit?: string | null;
  startingAfter?: string | null;
  endingBefore?: string | null;
  since?: string | null;
}

export interface MessageListOptions extends InboxListOptions {
  chatId?: string | null;
  /** Trecho buscado no texto e na legenda (`?q=`). */
  q?: string | null;
}

export interface InboxScope {
  readonly tenantId: string;
  /** Uuid interno da instância, já conferido contra a key. */
  readonly instanceId: string;
}

export interface InboxPage<T> {
  data: T[];
  hasMore: boolean;
}

interface Pagination {
  limit: number;
  since: Date | null;
  cursor: string | null;
  /** `ending_before`: página anterior (itens mais novos que o cursor). */
  newer: boolean;
}

type ChatRow = {
  id: string;
  type: 'user' | 'group';
  phone: string | null;
  name: string | null;
  last_message_at: Date | string;
  created_at: Date | string;
  updated_at: Date | string;
};

export type MessageRow = {
  id: string;
  chat_id: string;
  sender_chat_id: string | null;
  from_me: boolean;
  source: WebhookEventSource;
  type: string;
  status: InboxMessage['status'];
  content: Record<string, unknown> | string | null;
  created_at: Date | string;
  edited_at: Date | string | null;
  deleted_at: Date | string | null;
};

export const CHAT_ID_RE = /^chat_[A-Za-z0-9]{22}$/;

/** Conversas com mensagem na retenção da instância, da última mensagem para a mais antiga. */
export async function listChats(
  db: Db,
  scope: InboxScope,
  options: InboxListOptions = {},
  now: Date = new Date(),
): Promise<InboxPage<InboxChat>> {
  const page = parsePagination(options);
  return db.withTenant(scope.tenantId, async (tx) => {
    const params: unknown[] = [scope.tenantId, scope.instanceId, await cutoffOf(tx, scope, now)];
    const where = [
      'tenant_id = $1',
      'instance_id = $2',
      'merged_into IS NULL',
      'last_message_at IS NOT NULL',
      'last_message_at >= $3',
    ];
    if (page.since !== null) {
      params.push(page.since);
      where.push(`last_message_at >= $${params.length}`);
    }
    if (page.cursor !== null) {
      params.push(page.cursor);
      const cursor = `$${params.length}`;
      const [found] = await tx.query(
        `SELECT 1 FROM chats WHERE ${where.join(' AND ')} AND id = ${cursor}`,
        params,
      );
      if (!found) throw invalidCursor('uma conversa');
      where.push(
        `(last_message_at, id) ${page.newer ? '>' : '<'}
           (SELECT c.last_message_at, c.id FROM chats c
             WHERE c.tenant_id = $1 AND c.instance_id = $2 AND c.id = ${cursor})`,
      );
    }
    const rows = await pageQuery<ChatRow>(
      tx,
      `SELECT id, type, phone, name, last_message_at, created_at, updated_at FROM chats`,
      where,
      'last_message_at',
      params,
      page,
    );
    return {
      data: rows.data.map((row) => ({
        id: row.id,
        type: row.type,
        phone: row.phone,
        name: row.name,
        last_message_at: iso(row.last_message_at),
        created_at: iso(row.created_at),
      })),
      hasMore: rows.hasMore,
    };
  });
}

/** Contatos (pessoas) da instância, do mais novo para o mais antigo. */
export async function listContacts(
  db: Db,
  scope: InboxScope,
  options: InboxListOptions = {},
): Promise<InboxPage<InboxContact>> {
  const page = parsePagination(options);
  return db.withTenant(scope.tenantId, async (tx) => {
    const params: unknown[] = [scope.tenantId, scope.instanceId];
    const where = ['tenant_id = $1', 'instance_id = $2', 'merged_into IS NULL', "type = 'user'"];
    if (page.since !== null) {
      params.push(page.since);
      where.push(`created_at >= $${params.length}`);
    }
    if (page.cursor !== null) {
      params.push(page.cursor);
      const cursor = `$${params.length}`;
      const [found] = await tx.query(
        `SELECT 1 FROM chats WHERE ${where.join(' AND ')} AND id = ${cursor}`,
        params,
      );
      if (!found) throw invalidCursor('um contato');
      where.push(
        `(created_at, id) ${page.newer ? '>' : '<'}
           (SELECT c.created_at, c.id FROM chats c
             WHERE c.tenant_id = $1 AND c.instance_id = $2 AND c.id = ${cursor})`,
      );
    }
    const rows = await pageQuery<ChatRow>(
      tx,
      `SELECT id, type, phone, name, last_message_at, created_at, updated_at FROM chats`,
      where,
      'created_at',
      params,
      page,
    );
    return {
      data: rows.data.map((row) => ({
        id: row.id,
        phone: row.phone,
        name: row.name,
        created_at: iso(row.created_at),
        updated_at: iso(row.updated_at),
      })),
      hasMore: rows.hasMore,
    };
  });
}

/**
 * Mensagens na retenção da instância, da mais nova para a mais antiga; `chatId` filtra por
 * conversa e `q` busca por trecho no texto e na legenda.
 */
export async function listMessages(
  db: Db,
  scope: InboxScope,
  options: MessageListOptions = {},
  now: Date = new Date(),
): Promise<InboxPage<InboxMessage>> {
  const page = parsePagination(options);
  const chatId = presentOrNull(options.chatId);
  if (chatId !== null && !CHAT_ID_RE.test(chatId)) {
    throw new ApiError('validation_failed', {
      detail: '`chat_id` precisa ser o id de uma conversa (`chat_...`).',
      hint: 'Use o `chat_id` de um evento `message.*` ou o `id` de GET /v1/instances/{instance_id}/chats.',
    });
  }
  const q = parseSearch(options.q);
  return db.withTenant(scope.tenantId, async (tx) => {
    const params: unknown[] = [scope.tenantId, scope.instanceId, await cutoffOf(tx, scope, now)];
    const where = ['tenant_id = $1', 'instance_id = $2', 'created_at >= $3'];
    if (q !== null) {
      params.push(`%${escapeLike(q)}%`);
      where.push(`app.inbox_search_text(content) LIKE lower($${params.length})`);
    }
    if (chatId !== null) {
      const family = await chatFamily(tx, scope, chatId);
      // Conversa que não existe nesta instância: lista vazia (não é um erro do cliente).
      if (family.length === 0) return { data: [], hasMore: false };
      params.push(family.join(','));
      where.push(`chat_id = ANY(string_to_array($${params.length}, ','))`);
    }
    if (page.since !== null) {
      params.push(page.since);
      where.push(`created_at >= $${params.length}`);
    }
    if (page.cursor !== null) {
      params.push(page.cursor);
      const cursor = `$${params.length}`;
      const [found] = await tx.query(
        `SELECT 1 FROM inbox_messages WHERE ${where.join(' AND ')} AND id = ${cursor} LIMIT 1`,
        params,
      );
      if (!found) throw invalidCursor('uma mensagem');
      // A comparação fica no banco: o `timestamptz` tem microssegundos e o `Date` do JS não.
      where.push(
        `(created_at, id) ${page.newer ? '>' : '<'}
           (SELECT m.created_at, m.id FROM inbox_messages m
             WHERE m.tenant_id = $1 AND m.instance_id = $2 AND m.id = ${cursor}
             LIMIT 1)`,
      );
    }
    const rows = await pageQuery<MessageRow>(
      tx,
      `SELECT id, chat_id, sender_chat_id, from_me, source, type, status, content, created_at,
              edited_at, deleted_at
         FROM inbox_messages`,
      where,
      'created_at',
      params,
      page,
    );
    const instanceId = toPublicId('inst', scope.instanceId);
    return { data: rows.data.map((row) => messageBody(instanceId, row)), hasMore: rows.hasMore };
  });
}

/** Item de `GET .../messages` (schema `InboxMessage`): o conteúdo como no `message` do evento. */
export function messageBody(instanceId: string, row: MessageRow): InboxMessage {
  const content = typeof row.content === 'string' ? JSON.parse(row.content) : row.content;
  const { type: _type, ...rest } = (content ?? {}) as Record<string, unknown>;
  // O conteúdo vem primeiro: uma chave dele nunca sobrescreve os campos da mensagem.
  return {
    ...rest,
    id: row.id,
    instance_id: instanceId,
    chat_id: row.chat_id,
    sender_chat_id: row.sender_chat_id,
    from_me: row.from_me,
    source: row.source,
    status: row.status,
    type: row.type,
    created_at: iso(row.created_at),
    edited_at: row.edited_at === null ? null : iso(row.edited_at),
    deleted_at: row.deleted_at === null ? null : iso(row.deleted_at),
  };
}

/**
 * A conversa e as que foram fundidas nela (D-19), em qualquer profundidade. Se o `chat_id`
 * dado é de uma conversa fundida, parte da que ficou. Vazio se a conversa não existe.
 */
export async function chatFamily(
  tx: TenantTx,
  scope: InboxScope,
  chatId: string,
): Promise<string[]> {
  const rows = await tx.query<{ id: string }>(
    `WITH RECURSIVE up(id, merged_into, depth) AS (
        SELECT id, merged_into, 0 FROM chats
         WHERE tenant_id = $1 AND instance_id = $2 AND id = $3
        UNION ALL
        SELECT c.id, c.merged_into, up.depth + 1 FROM chats c JOIN up ON c.id = up.merged_into
         WHERE c.tenant_id = $1 AND c.instance_id = $2 AND up.depth < 8
      ),
      root AS (SELECT id FROM up WHERE merged_into IS NULL LIMIT 1),
      down(id, depth) AS (
        SELECT id, 0 FROM root
        UNION ALL
        SELECT c.id, down.depth + 1 FROM chats c JOIN down ON c.merged_into = down.id
         WHERE c.tenant_id = $1 AND c.instance_id = $2 AND down.depth < 8
      )
      SELECT DISTINCT id FROM down`,
    [scope.tenantId, scope.instanceId, chatId],
  );
  return rows.map((row) => String(row.id));
}

/** Uma página: `limit + 1` linhas para saber se há mais, na ordem pedida. */
async function pageQuery<R extends Record<string, unknown>>(
  tx: TenantTx,
  select: string,
  where: string[],
  orderColumn: string,
  params: unknown[],
  page: Pagination,
): Promise<InboxPage<R>> {
  const order = page.newer ? 'ASC' : 'DESC';
  const rows = await tx.query<R>(
    `${select}
      WHERE ${where.join(' AND ')}
      ORDER BY ${orderColumn} ${order}, id ${order}
      LIMIT $${params.length + 1}`,
    [...params, page.limit + 1],
  );
  const hasMore = rows.length > page.limit;
  const data = rows.slice(0, page.limit);
  if (page.newer) data.reverse();
  return { data, hasMore };
}

function parsePagination(options: InboxListOptions): Pagination {
  const limit = parseLimit(options.limit);
  const since = parseSince(options.since);
  const startingAfter = presentOrNull(options.startingAfter);
  const endingBefore = presentOrNull(options.endingBefore);
  if (startingAfter !== null && endingBefore !== null) {
    throw new ApiError('validation_failed', {
      detail: 'Use `starting_after` ou `ending_before`, não os dois juntos.',
      hint: 'Para a próxima página, mande só `starting_after` com o id do último item.',
    });
  }
  return { limit, since, cursor: startingAfter ?? endingBefore, newer: endingBefore !== null };
}

function parseLimit(raw: string | null | undefined): number {
  const value = presentOrNull(raw);
  if (value === null) return INBOX_LIMIT_DEFAULT;
  const n = /^\d+$/.test(value) ? Number(value) : Number.NaN;
  if (!Number.isInteger(n) || n < 1 || n > INBOX_LIMIT_MAX) {
    throw new ApiError('validation_failed', {
      detail: `\`limit\` precisa ser um número inteiro de 1 a ${INBOX_LIMIT_MAX}.`,
      hint: `Omita \`limit\` para receber ${INBOX_LIMIT_DEFAULT} itens.`,
    });
  }
  return n;
}

const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;

function parseSince(raw: string | null | undefined): Date | null {
  const value = presentOrNull(raw);
  if (value === null) return null;
  const date = ISO_RE.test(value) ? new Date(value) : new Date(Number.NaN);
  if (Number.isNaN(date.getTime())) {
    throw new ApiError('validation_failed', {
      detail: '`since` precisa ser uma data ISO 8601.',
      hint: 'Exemplo: since=2026-12-10T00:00:00Z',
    });
  }
  return date;
}

function invalidCursor(what: string): ApiError {
  return new ApiError('validation_failed', {
    detail: `O cursor não é ${what} desta lista.`,
    hint: 'Use em `starting_after` ou `ending_before` o `id` de um item recebido nesta lista, com os mesmos filtros.',
  });
}

/** Corte de leitura da instância: `now` menos a retenção dela (D-140). Também na exportação LGPD. */
export async function cutoffOf(tx: TenantTx, scope: InboxScope, now: Date): Promise<Date> {
  const [row] = await tx.query<{ retention_days: number }>(
    'SELECT retention_days FROM instances WHERE tenant_id = $1 AND id = $2',
    [scope.tenantId, scope.instanceId],
  );
  return new Date(now.getTime() - retentionOf(row?.retention_days) * DAY_MS);
}

/** `q`: trecho de 3 a 100 caracteres, sem espaços nas pontas; ausente ou vazio, `null`. */
function parseSearch(raw: string | null | undefined): string | null {
  const value = presentOrNull(raw);
  if (value === null) return null;
  const length = [...value].length;
  if (length < INBOX_SEARCH_MIN || length > INBOX_SEARCH_MAX) {
    throw new ApiError('validation_failed', {
      detail: `\`q\` precisa ter de ${INBOX_SEARCH_MIN} a ${INBOX_SEARCH_MAX} caracteres.`,
      hint: 'Busque por um trecho do texto ou da legenda, ex.: q=pedido',
    });
  }
  return value;
}

/** Escapa os curingas do `LIKE` (`%`, `_` e a barra, o escape padrão): o trecho vale literal. */
function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (c) => `\\${c}`);
}

function presentOrNull(raw: string | null | undefined): string | null {
  const value = raw?.trim();
  return value ? value : null;
}

function iso(value: Date | string): string {
  return new Date(value).toISOString();
}
