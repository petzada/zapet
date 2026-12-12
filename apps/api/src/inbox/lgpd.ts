// LGPD por contato e Inbox desligada por instância (F3-08, D-63, D-93.11).
//
// - Exportar: tudo o que a Inbox guarda de uma conversa (a conversa, as fundidas nela e, num
//   contato, as mensagens que ele mandou em grupos) e o lead salvo pelo agente (F8-05), em JSON
//   ou CSV (o CSV traz só as mensagens).
// - Apagar: as mensagens dessa família de conversas, as mídias recebidas dela (linha em `media`
//   e objeto no R2, pelo mesmo caminho do expurgo da F3-07), as linhas de `chats` (nome e
//   telefone) e o `data` das entregas de webhook já terminadas que falam dela. Se o contato voltar, o
//   `chat_id` é o mesmo (derivado do telefone ou do LID, D-19).
// - Inbox desligada (modo "só relay"): `instances.inbox_enabled = false`. A gravação para
//   (`record.ts`) e o gatilho da migration 0016 mascara o payload das entregas que terminam.
//   Ao desligar, a pessoa escolhe deixar expirar ou apagar agora o que já está guardado
//   (mensagens e mídias recebidas da instância).
//
// Tudo numa transação do tenant, com `tenant_id` em toda consulta e a RLS como segunda barreira
// (PLANO §1.2 regra 3). Nada aqui escreve log: são os dados pessoais que a LGPD protege (D-40).
import type { AgentLead, InboxMessage } from '@zapet/contracts';
import type { Db, TenantTx } from '@zapet/db';
import { type LeadRow, leadBody } from '../agents/tools/leads.js';
import { ApiError } from '../errors.js';
import { toPublicId } from '../ids.js';
import type { MediaBucket } from '../media/config.js';
import { removeExpiredMedia } from '../media/purge.js';
import { type ExpiredMedia, expireReceivedMedia } from '../media/store.js';
import {
  CHAT_ID_RE,
  chatFamily,
  cutoffOf,
  type InboxScope,
  type MessageRow,
  messageBody,
} from './store.js';

/** Teto de mensagens numa exportação (memória do Worker). Constante no código (D-110). */
export const EXPORT_MAX_MESSAGES = 10_000;

/** Estados finais da entrega: o payload não é mais enviado e pode ser mascarado. */
const FINISHED_DELIVERY = "('succeeded', 'failed', 'discarded', 'expired')";

export interface ChatExport {
  chat: {
    id: string;
    type: 'user' | 'group';
    phone: string | null;
    name: string | null;
    last_message_at: string | null;
    created_at: string;
    updated_at: string;
  };
  merged_chat_ids: string[];
  messages: InboxMessage[];
  /** Lead e etiquetas salvos pelo agente nesta conversa (F8-05). */
  agent_leads: AgentLead[];
  truncated: boolean;
  exported_at: string;
}

export interface ChatDeletion {
  chat_id: string;
  deleted: true;
  deleted_chat_ids: string[];
  deleted_messages: number;
  deleted_media: number;
  masked_deliveries: number;
}

/** O R2 da mídia, para tirar os objetos na hora; `null` deixa para o Cron diário. */
export type LgpdMediaBucket = Pick<MediaBucket, 'delete'> | null;

export interface InboxSettings {
  instance_id: string;
  enabled: boolean;
}

export interface InboxSettingsUpdate {
  enabled: boolean;
  existingData: 'expire' | 'delete';
}

type ChatRow = {
  id: string;
  type: 'user' | 'group';
  phone: string | null;
  name: string | null;
  merged_into: string | null;
  last_message_at: Date | string | null;
  created_at: Date | string;
  updated_at: Date | string;
};

/** Os dados de uma conversa. `404 not_found` se a instância não a conhece. */
export async function exportChatData(
  db: Db,
  scope: InboxScope,
  chatId: string,
  now: Date = new Date(),
): Promise<ChatExport> {
  assertChatId(chatId);
  return db.withTenant(scope.tenantId, async (tx) => {
    const family = await requireFamily(tx, scope, chatId);
    const chats = await tx.query<ChatRow>(
      `SELECT id, type, phone, name, merged_into, last_message_at, created_at, updated_at
         FROM chats
        WHERE tenant_id = $1 AND instance_id = $2 AND id = ANY(string_to_array($3, ','))`,
      [scope.tenantId, scope.instanceId, family.join(',')],
    );
    const root = chats.find((row) => row.merged_into === null) ?? chats[0];
    if (!root) throw chatNotFound();
    const rows = await tx.query<MessageRow>(
      `SELECT id, chat_id, sender_chat_id, from_me, source, type, status, content, created_at,
              edited_at, deleted_at
         FROM inbox_messages
        WHERE tenant_id = $1 AND instance_id = $2
          AND (chat_id = ANY(string_to_array($3, ','))
               OR sender_chat_id = ANY(string_to_array($3, ',')))
          AND created_at >= $5
        ORDER BY created_at ASC, id ASC
        LIMIT $4`,
      [
        scope.tenantId,
        scope.instanceId,
        family.join(','),
        EXPORT_MAX_MESSAGES + 1,
        // Só o que está na retenção da instância (D-140, F8-02): o vencido não é mais da Inbox.
        await cutoffOf(tx, scope, now),
      ],
    );
    const leads = await tx.query<LeadRow>(
      `SELECT l.id, l.agent_id, l.instance_id, l.chat_id, ch.phone, l.name, l.email, l.interest,
              l.notes, l.labels, l.created_at, l.updated_at
         FROM agent_leads l
         LEFT JOIN chats ch
           ON ch.tenant_id = l.tenant_id AND ch.instance_id = l.instance_id AND ch.id = l.chat_id
        WHERE l.tenant_id = $1 AND l.instance_id = $2
          AND l.chat_id = ANY(string_to_array($3, ','))
        ORDER BY l.created_at ASC, l.id ASC`,
      [scope.tenantId, scope.instanceId, family.join(',')],
    );
    const instanceId = toPublicId('inst', scope.instanceId);
    const lastMessageAt = chats
      .map((row) => row.last_message_at)
      .filter((value): value is Date | string => value !== null)
      .map((value) => new Date(value).getTime())
      .reduce<number | null>((max, value) => (max === null || value > max ? value : max), null);
    return {
      chat: {
        id: root.id,
        type: root.type,
        phone: root.phone,
        name: root.name,
        last_message_at: lastMessageAt === null ? null : new Date(lastMessageAt).toISOString(),
        created_at: iso(root.created_at),
        updated_at: iso(root.updated_at),
      },
      merged_chat_ids: chats
        .filter((row) => row.id !== root.id)
        .map((row) => row.id)
        .sort(),
      messages: rows.slice(0, EXPORT_MAX_MESSAGES).map((row) => messageBody(instanceId, row)),
      agent_leads: leads.map(leadBody),
      truncated: rows.length > EXPORT_MAX_MESSAGES,
      exported_at: now.toISOString(),
    };
  });
}

const CSV_COLUMNS = [
  'id',
  'chat_id',
  'sender_chat_id',
  'from_me',
  'source',
  'type',
  'status',
  'created_at',
  'edited_at',
  'deleted_at',
  'content',
] as const;

/** A exportação em CSV: uma linha por mensagem, o conteúdo em JSON na coluna `content`. */
export function chatExportCsv(data: ChatExport): string {
  const fixed = new Set<string>(CSV_COLUMNS);
  const lines = [CSV_COLUMNS.join(',')];
  for (const message of data.messages) {
    const record = message as unknown as Record<string, unknown>;
    const content = Object.fromEntries(
      Object.entries(record).filter(([key]) => !fixed.has(key) && key !== 'instance_id'),
    );
    const values = CSV_COLUMNS.map((column) => {
      if (column === 'content') {
        return Object.keys(content).length === 0 ? '' : JSON.stringify(content);
      }
      const value = record[column];
      return value === null || value === undefined ? '' : String(value);
    });
    lines.push(values.map(csvField).join(','));
  }
  return `${lines.join('\r\n')}\r\n`;
}

/** Apaga de vez os dados de uma conversa. `404 not_found` se a instância não a conhece. */
export async function deleteChatData(
  db: Db,
  scope: InboxScope,
  chatId: string,
  bucket: LgpdMediaBucket = null,
): Promise<ChatDeletion> {
  assertChatId(chatId);
  const { result, media } = await db.withTenant(scope.tenantId, async (tx) => {
    const family = await requireFamily(tx, scope, chatId);
    const ids = family.join(',');
    // Antes das mensagens: elas dizem quais `media_id` a conversa tinha.
    const media = await expireReceivedMedia(tx, scope, family);
    const messages = await tx.query(
      `DELETE FROM inbox_messages
        WHERE tenant_id = $1 AND instance_id = $2
          AND (chat_id = ANY(string_to_array($3, ','))
               OR sender_chat_id = ANY(string_to_array($3, ',')))
        RETURNING id`,
      [scope.tenantId, scope.instanceId, ids],
    );
    const masked = await tx.query(
      `UPDATE webhook_deliveries
          SET payload = app.mask_event_payload(payload), updated_at = now()
        WHERE tenant_id = $1
          AND status IN ${FINISHED_DELIVERY}
          AND app.event_payload(payload)->>'instance_id' = $2
          AND (app.event_payload(payload)->'data'->'chat'->>'chat_id' = ANY(string_to_array($3, ','))
               OR app.event_payload(payload)->'data'->'sender'->>'chat_id'
                  = ANY(string_to_array($3, ',')))
        RETURNING id`,
      [scope.tenantId, toPublicId('inst', scope.instanceId), ids],
    );
    // Lead e etiquetas salvos pelo agente nesta conversa (F8-05): dado pessoal, sai junto.
    await tx.query(
      `DELETE FROM agent_leads
        WHERE tenant_id = $1 AND instance_id = $2 AND chat_id = ANY(string_to_array($3, ','))`,
      [scope.tenantId, scope.instanceId, ids],
    );
    await tx.query(
      `DELETE FROM chats
        WHERE tenant_id = $1 AND instance_id = $2 AND id = ANY(string_to_array($3, ','))`,
      [scope.tenantId, scope.instanceId, ids],
    );
    const result: ChatDeletion = {
      chat_id: chatId,
      deleted: true,
      deleted_chat_ids: [...family].sort(),
      deleted_messages: messages.length,
      deleted_media: media.length,
      masked_deliveries: masked.length,
    };
    return { result, media };
  });
  // Depois do commit: os objetos saem do R2 e as linhas vencidas, do banco (F3-07).
  await removeExpiredMedia(db, bucket, scope.tenantId, media);
  return result;
}

/** Se a instância guarda mensagens na Inbox. */
export async function getInboxSettings(db: Db, scope: InboxScope): Promise<InboxSettings> {
  return db.withTenant(scope.tenantId, async (tx) => {
    const [row] = await tx.query<{ inbox_enabled: boolean }>(
      'SELECT inbox_enabled FROM instances WHERE tenant_id = $1 AND id = $2',
      [scope.tenantId, scope.instanceId],
    );
    if (!row) throw instanceNotFound();
    return { instance_id: toPublicId('inst', scope.instanceId), enabled: row.inbox_enabled };
  });
}

/** Liga ou desliga a Inbox; ao desligar com `delete`, apaga agora o que estava guardado. */
export async function updateInboxSettings(
  db: Db,
  scope: InboxScope,
  update: InboxSettingsUpdate,
  bucket: LgpdMediaBucket = null,
): Promise<InboxSettings> {
  const { settings, media } = await db.withTenant(scope.tenantId, async (tx) => {
    const [row] = await tx.query<{ inbox_enabled: boolean }>(
      `UPDATE instances SET inbox_enabled = $3, updated_at = now()
        WHERE tenant_id = $1 AND id = $2
        RETURNING inbox_enabled`,
      [scope.tenantId, scope.instanceId, update.enabled],
    );
    if (!row) throw instanceNotFound();
    const media =
      !update.enabled && update.existingData === 'delete' ? await purgeInstance(tx, scope) : [];
    const settings: InboxSettings = {
      instance_id: toPublicId('inst', scope.instanceId),
      enabled: row.inbox_enabled,
    };
    return { settings, media };
  });
  await removeExpiredMedia(db, bucket, scope.tenantId, media);
  return settings;
}

/** Lê o corpo de `PATCH .../inbox`. Erro de formato vira `422 validation_failed`. */
export function parseInboxSettingsUpdate(body: Record<string, unknown>): InboxSettingsUpdate {
  const unknown = Object.keys(body).filter((key) => key !== 'enabled' && key !== 'existing_data');
  if (unknown.length > 0) {
    throw new ApiError('validation_failed', {
      detail: `Campo não reconhecido: \`${unknown[0]}\`.`,
      hint: 'Mande só `enabled` e, ao desligar, `existing_data` (`expire` ou `delete`).',
    });
  }
  if (typeof body.enabled !== 'boolean') {
    throw new ApiError('validation_failed', {
      detail: '`enabled` é obrigatório e precisa ser `true` ou `false`.',
      hint: 'Exemplo: {"enabled": false, "existing_data": "expire"}',
    });
  }
  const existing = body.existing_data ?? 'expire';
  if (existing !== 'expire' && existing !== 'delete') {
    throw new ApiError('validation_failed', {
      detail: '`existing_data` precisa ser `expire` ou `delete`.',
      hint: '`expire` deixa o que já está guardado sair na retenção normal; `delete` apaga agora.',
    });
  }
  return { enabled: body.enabled, existingData: existing };
}

/**
 * O que a instância guardava: mídia recebida vencida (sai do R2 depois do commit), mensagens
 * fora, conversas sem última mensagem, log mascarado.
 */
async function purgeInstance(tx: TenantTx, scope: InboxScope): Promise<ExpiredMedia[]> {
  const media = await expireReceivedMedia(tx, scope, null);
  await tx.query('DELETE FROM inbox_messages WHERE tenant_id = $1 AND instance_id = $2', [
    scope.tenantId,
    scope.instanceId,
  ]);
  // As conversas ficam: são o mapa do `chat_id` estável e o endereço para responder (D-19).
  await tx.query(
    `UPDATE chats SET last_message_at = NULL
      WHERE tenant_id = $1 AND instance_id = $2 AND last_message_at IS NOT NULL`,
    [scope.tenantId, scope.instanceId],
  );
  await tx.query(
    `UPDATE webhook_deliveries
        SET payload = app.mask_event_payload(payload), updated_at = now()
      WHERE tenant_id = $1
        AND status IN ${FINISHED_DELIVERY}
        AND app.event_payload(payload)->>'instance_id' = $2`,
    [scope.tenantId, toPublicId('inst', scope.instanceId)],
  );
  return media;
}

async function requireFamily(tx: TenantTx, scope: InboxScope, chatId: string): Promise<string[]> {
  const family = await chatFamily(tx, scope, chatId);
  if (family.length === 0) throw chatNotFound();
  return family;
}

function assertChatId(chatId: string): void {
  if (!CHAT_ID_RE.test(chatId)) throw chatNotFound();
}

function chatNotFound(): ApiError {
  return new ApiError('not_found', {
    detail: 'Esta instância não tem dados dessa conversa.',
    hint: 'Use o `chat_id` de um evento `message.*` ou o `id` de GET /v1/instances/{instance_id}/chats. Dados já apagados não voltam.',
  });
}

function instanceNotFound(): ApiError {
  return new ApiError('not_found', {
    detail: 'Instância não encontrada.',
    hint: 'Confira o id da instância em GET /v1/instances.',
  });
}

/** Campo de CSV (RFC 4180), com aspas quando preciso. */
function csvField(value: string): string {
  return /[",\r\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
}

function iso(value: Date | string): string {
  return new Date(value).toISOString();
}
