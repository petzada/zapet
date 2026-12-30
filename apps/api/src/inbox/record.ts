// Gravação da Inbox (F3-06, D-15): os eventos Zapet já traduzidos de uma entrega do fornecedor
// (F3-03) viram mensagens em `inbox_messages` e atualizam a última mensagem da conversa.
//
// Roda dentro da mesma transação do tenant que traduziu e entregou os eventos: se algo falhar,
// tudo desfaz e a fila tenta de novo. Os eventos têm ids derivados, então reprocessar dá as
// mesmas linhas (a gravação é idempotente pelo `msg_...`).
//
// - `message.received` / `message.sent`: mensagem nova (o eco de um envio da API sem o conteúdo
//   no evento fica com `content` nulo; quem liga o envio de produção grava o conteúdo).
// - `message.status` / `message.failed`: status só avança (`queued → sent → delivered → read`,
//   `failed` só antes de `sent`; um eco atrasado corrige `failed` para `sent`, D-122.3).
// - `message.edited`: conteúdo novo e `edited_at`. `message.deleted`: conteúdo apagado.
//
// Mensagem com data fora da retenção da instância (D-140: 7, 30 ou 90 dias, `instances.
// retention_days`) não é gravada: sairia na próxima limpeza. Nada aqui escreve log: os eventos
// têm conteúdo e telefone (D-40).
//
// Instância com a Inbox desligada (modo "só relay", F3-08, D-63): nada é gravado nem atualizado.
// Só `message.deleted` ainda vale, para tirar o conteúdo do que ficou guardado de antes.
import type { WebhookEvent, WebhookEventSource } from '@zapet/contracts';
import type { TenantTx } from '@zapet/db';
import type { OutgoingContent } from '@zapet/provider';
import { fromPublicId } from '../ids.js';

/**
 * Teto da retenção da Inbox (D-140): o maior add-on, 90 dias, e a janela das partições mensais.
 * A retenção de cada instância (7, 30 ou 90) fica em `instances.retention_days` (F8-02).
 */
export const INBOX_RETENTION_DAYS = 90;
export const DAY_MS = 24 * 60 * 60 * 1000;
export const INBOX_RETENTION_MS = INBOX_RETENTION_DAYS * DAY_MS;

const MESSAGE_ID_RE = /^msg_[A-Za-z0-9]{22}$/;
const CHAT_ID_RE = /^chat_[A-Za-z0-9]{22}$/;
const SOURCES: readonly WebhookEventSource[] = ['api', 'phone', 'playground', 'mcp'];

type SentStatus = 'queued' | 'sent' | 'delivered' | 'read' | 'failed';
/** Ordem do status da enviada: só avança. `failed` só vence `queued`. */
const STATUS_RANK: Record<SentStatus, number> = {
  queued: 0,
  failed: 1,
  sent: 2,
  delivered: 3,
  read: 4,
};

export interface InboxRecordResult {
  /** Mensagens novas gravadas. */
  readonly stored: number;
  /** Mensagens existentes atualizadas (status, edição, exclusão). */
  readonly updated: number;
}

/** Grava na Inbox os eventos de uma entrega. Roda dentro de `withTenant(tenantId)`. */
export async function recordInbox(
  tx: TenantTx,
  tenantId: string,
  events: readonly WebhookEvent[],
  now: Date = new Date(),
): Promise<InboxRecordResult> {
  const settings = new Map<string, InstanceInbox>();
  let stored = 0;
  let updated = 0;
  for (const event of events) {
    const instanceId = fromPublicId('inst', event.instance_id);
    if (!instanceId) continue;
    let inbox = settings.get(instanceId);
    if (inbox === undefined) {
      inbox = await instanceInbox(tx, tenantId, instanceId);
      settings.set(instanceId, inbox);
    }
    if (!inbox.enabled && event.type !== 'message.deleted') continue;
    const cutoff = now.getTime() - inbox.retentionDays * DAY_MS;
    const at = { tenantId, instanceId };
    const data = event.data ?? {};
    switch (event.type) {
      case 'message.received':
      case 'message.sent': {
        const message = objectOrNull(data.message);
        const messageId = stringOr(data.message_id) ?? stringOr(message?.id);
        const chatId = stringOr(objectOrNull(data.chat)?.chat_id);
        if (!messageId || !MESSAGE_ID_RE.test(messageId) || !chatId || !CHAT_ID_RE.test(chatId)) {
          continue;
        }
        const fromMe = event.type === 'message.sent';
        const content = message ? contentOf(message) : null;
        const type = stringOr(content?.type) ?? stringOr(data.type);
        const status: SentStatus | null = fromMe ? 'sent' : null;
        if (await updateExisting(tx, at, messageId, { status, content })) {
          // Conversa nova iniciada pela API: a linha em `chats` só nasce com o eco.
          if (!Number.isNaN(Date.parse(event.created_at))) {
            await raiseChat(tx, at, chatId, event.created_at);
          }
          updated += 1;
          continue;
        }
        // Sem conteúdo nem tipo (o `sent` que só confirma um envio): nada a criar.
        if (!type) continue;
        const createdAt = Date.parse(event.created_at);
        if (Number.isNaN(createdAt) || createdAt < cutoff) continue;
        const sender = stringOr(objectOrNull(data.sender)?.chat_id);
        await tx.query(
          `INSERT INTO inbox_messages
             (tenant_id, instance_id, id, chat_id, sender_chat_id, from_me, source, type, status,
              content, created_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::text::jsonb, $11)
           ON CONFLICT (instance_id, id, created_at) DO NOTHING`,
          [
            tenantId,
            instanceId,
            messageId,
            chatId,
            sender && CHAT_ID_RE.test(sender) && sender !== chatId ? sender : null,
            fromMe,
            sourceOf(event.source),
            type.slice(0, 32),
            status,
            content ? JSON.stringify(content) : null,
            event.created_at,
          ],
        );
        await raiseChat(tx, at, chatId, event.created_at);
        stored += 1;
        break;
      }
      case 'message.status':
      case 'message.failed': {
        const messageId = stringOr(data.message_id);
        if (!messageId) continue;
        const status = event.type === 'message.failed' ? 'failed' : stringOr(data.status);
        if (!isSentStatus(status)) continue;
        if (await updateExisting(tx, at, messageId, { status, content: null })) updated += 1;
        break;
      }
      case 'message.edited': {
        const message = objectOrNull(data.message);
        const messageId = stringOr(message?.id);
        if (!message || !messageId) continue;
        const rows = await tx.query(
          `UPDATE inbox_messages
              SET content = $4::text::jsonb, edited_at = $5, updated_at = now()
            WHERE tenant_id = $1 AND instance_id = $2 AND id = $3 AND deleted_at IS NULL
            RETURNING id`,
          [tenantId, instanceId, messageId, JSON.stringify(contentOf(message)), event.created_at],
        );
        if (rows.length > 0) updated += 1;
        break;
      }
      case 'message.deleted': {
        const messageId = stringOr(data.message_id);
        if (!messageId) continue;
        const rows = await tx.query(
          `UPDATE inbox_messages
              SET content = NULL, deleted_at = COALESCE(deleted_at, $4), updated_at = now()
            WHERE tenant_id = $1 AND instance_id = $2 AND id = $3
            RETURNING id`,
          [tenantId, instanceId, messageId, event.created_at],
        );
        if (rows.length > 0) updated += 1;
        break;
      }
      default:
        break;
    }
  }
  return { stored, updated };
}

/** A conversa sobe na lista (`GET .../chats`), nunca desce por evento atrasado. */
async function raiseChat(
  tx: TenantTx,
  at: { tenantId: string; instanceId: string },
  chatId: string,
  createdAt: string,
): Promise<void> {
  await tx.query(
    `UPDATE chats
        SET last_message_at = GREATEST(COALESCE(last_message_at, $4::timestamptz), $4::timestamptz)
      WHERE tenant_id = $1 AND instance_id = $2 AND id = $3`,
    [at.tenantId, at.instanceId, chatId, createdAt],
  );
}

/**
 * Grava o conteúdo de um envio aceito pelo fornecedor, à espera do eco (`queued`): o eco chega só
 * com o id. `echoedAs` é o `msg_...` derivado quando o eco chegou antes: a linha que ele gravou
 * passa a usar o id e a origem do envio. Inbox desligada: nada é gravado.
 */
export async function recordOutgoingContent(
  tx: TenantTx,
  at: { readonly tenantId: string; readonly instanceId: string },
  sent: {
    readonly messageId: string;
    readonly chatId: string;
    readonly source: WebhookEventSource;
    readonly content: OutgoingContent;
    readonly echoedAs: string | null;
  },
  now: Date = new Date(),
): Promise<void> {
  if (!(await instanceInbox(tx, at.tenantId, at.instanceId)).enabled) return;
  const content = JSON.stringify(outgoingContentOf(sent.content));
  if (sent.echoedAs !== null) {
    const renamed = await tx.query(
      `UPDATE inbox_messages
          SET id = $4, source = $5, content = COALESCE(content, $6::text::jsonb), updated_at = now()
        WHERE tenant_id = $1 AND instance_id = $2 AND id = $3
        RETURNING id`,
      [at.tenantId, at.instanceId, sent.echoedAs, sent.messageId, sent.source, content],
    );
    if (renamed.length > 0) return;
  }
  const createdAt = now.toISOString();
  await tx.query(
    `INSERT INTO inbox_messages
       (tenant_id, instance_id, id, chat_id, from_me, source, type, status, content, created_at)
     VALUES ($1, $2, $3, $4, true, $5, $6, $7, $8::text::jsonb, $9)
     ON CONFLICT (instance_id, id, created_at) DO NOTHING`,
    [
      at.tenantId,
      at.instanceId,
      sent.messageId,
      sent.chatId,
      sent.source,
      sent.content.type,
      sent.echoedAs === null ? 'queued' : 'sent',
      content,
      createdAt,
    ],
  );
  await raiseChat(tx, at, sent.chatId, createdAt);
}

/** O conteúdo enviado no formato do `message` dos eventos. Sem a URL da mídia, que expira. */
function outgoingContentOf(content: OutgoingContent): Record<string, unknown> {
  switch (content.type) {
    case 'text':
      return { type: 'text', text: content.text };
    case 'reaction':
      return {
        type: 'reaction',
        reaction: { message_id: content.messageId, emoji: content.emoji },
      };
    case 'location':
    case 'contact': {
      const { type, ...fields } = content;
      return { type, [type]: fields };
    }
    default: {
      const { type, media: _media, ...fields } = content;
      return { type, [type]: fields };
    }
  }
}

interface InstanceInbox {
  /** `false` no modo só relay (ou se a instância não existe mais). */
  readonly enabled: boolean;
  /** Retenção da instância em dias (D-140). */
  readonly retentionDays: number;
}

async function instanceInbox(
  tx: TenantTx,
  tenantId: string,
  instanceId: string,
): Promise<InstanceInbox> {
  const [row] = await tx.query<{ inbox_enabled: boolean; retention_days: number }>(
    'SELECT inbox_enabled, retention_days FROM instances WHERE tenant_id = $1 AND id = $2',
    [tenantId, instanceId],
  );
  return {
    enabled: row?.inbox_enabled ?? false,
    retentionDays: retentionOf(row?.retention_days),
  };
}

/** Retenção válida (7, 30 ou 90); valor fora disso (ou instância sumida) vira a base, 7. */
export function retentionOf(raw: unknown): number {
  const days = Number(raw);
  return days === 7 || days === 30 || days === 90 ? days : 7;
}

/**
 * Atualiza a mensagem já gravada, se existe: status que avança e, se ela ainda não tinha, o
 * conteúdo. Devolve `true` se a mensagem existia (atualizada ou não).
 */
async function updateExisting(
  tx: TenantTx,
  at: { tenantId: string; instanceId: string },
  messageId: string,
  next: { status: SentStatus | null; content: Record<string, unknown> | null },
): Promise<boolean> {
  const [row] = await tx.query<{ status: SentStatus | null; has_content: boolean }>(
    `SELECT status, content IS NOT NULL AS has_content FROM inbox_messages
      WHERE tenant_id = $1 AND instance_id = $2 AND id = $3
      LIMIT 1
      FOR UPDATE`,
    [at.tenantId, at.instanceId, messageId],
  );
  if (!row) return false;
  const advance =
    next.status !== null &&
    (row.status === null || STATUS_RANK[next.status] > STATUS_RANK[row.status]);
  const fill = next.content !== null && !row.has_content;
  if (!advance && !fill) return true;
  await tx.query(
    `UPDATE inbox_messages
        SET status = CASE WHEN $4 THEN $5 ELSE status END,
            content = CASE WHEN $6 AND deleted_at IS NULL THEN $7::text::jsonb ELSE content END,
            updated_at = now()
      WHERE tenant_id = $1 AND instance_id = $2 AND id = $3`,
    [
      at.tenantId,
      at.instanceId,
      messageId,
      advance,
      next.status,
      fill,
      fill ? JSON.stringify(next.content) : null,
    ],
  );
  return true;
}

/** O `message` do evento sem o `id` (o id é a coluna). */
function contentOf(message: Record<string, unknown>): Record<string, unknown> {
  const { id: _id, ...content } = message;
  return content;
}

function sourceOf(source: WebhookEventSource | null): WebhookEventSource {
  return source !== null && SOURCES.includes(source) ? source : 'phone';
}

function isSentStatus(value: string | null): value is SentStatus {
  return value !== null && Object.hasOwn(STATUS_RANK, value);
}

function objectOrNull(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function stringOr(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null;
}
