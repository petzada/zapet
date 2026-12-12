// Operações além do envio sobre mensagens e conversas (F3-11, D-120):
//
// - editar o texto de uma mensagem enviada (`PATCH .../messages/{message_id}`);
// - apagar para todos (`DELETE .../messages/{message_id}`);
// - marcar a conversa como lida (`POST .../chats/{chat_id}/read`);
// - "digitando…/gravando…" (`POST .../chats/{chat_id}/presence`);
// - foto de perfil do contato ou grupo (`GET .../chats/{chat_id}/picture`).
//
// Produção: o `msg_...` e o `chat_...` viram a chave e o endereço opacos do fornecedor pelo que o
// próprio Zapet guardou (`provider_messages`, `chats`, `inbox_messages`), sempre no tenant da key
// (PLANO §1.2 regra 3). Nada disso volta ao cliente (D-02). Sandbox: confere a mensagem ou a
// conversa nos eventos do Durable Object e responde sem mudar nada.
//
// Nada aqui loga telefone ou conteúdo (D-40): o texto da edição vai só ao fornecedor e à Inbox.
import type { Db, TenantTx } from '@zapet/db';
import {
  MAX_MESSAGES_PER_READ,
  type MessageKey,
  type Presence,
  type Recipient,
} from '@zapet/provider';
import { ApiError } from '../errors.js';
import { findChat as findStoredChat, type InstanceContext } from '../events/chats.js';
import { sandboxPhone } from '../instances/store.js';
import type { ApiKeyAuth } from '../keys/middleware.js';
import type { SandboxClient } from '../sandbox/client.js';
import type { SandboxTarget } from '../sandbox/engine.js';
import type { SendTarget } from './store.js';

/** Janela de edição do WhatsApp (15 min depois do envio). Constante no código (D-110). */
export const EDIT_WINDOW_MS = 15 * 60 * 1000;
/** Limite do texto novo de uma edição (o mesmo do texto do envio). */
export const MAX_EDIT_TEXT_LENGTH = 4_096;
export const DEFAULT_PRESENCE_MS = 3_000;

/** Mensagem conhecida pelo Zapet, pronta para o fornecedor. */
export interface KnownMessage {
  readonly key: MessageKey;
  /** Quando a mensagem aconteceu (para a janela de edição). */
  readonly createdAt: Date;
  /** Tipo, quando a Inbox guardou a mensagem; `null` se não guardou. */
  readonly type: string | null;
  readonly deleted: boolean;
}

/** Conversa conhecida pelo Zapet, com o endereço opaco do fornecedor. */
export interface KnownChat {
  readonly chatId: string;
  readonly type: 'user' | 'group';
  readonly recipient: Recipient;
}

function contextOf(auth: ApiKeyAuth, instance: SendTarget): InstanceContext {
  return {
    tenantId: auth.tenantId,
    instanceId: instance.id,
    projectId: instance.projectId,
    mode: instance.mode,
  };
}

// ---- Produção: o que o Zapet guardou ----

type MessageRow = {
  provider_message_id: string;
  chat_id: string;
  from_me: boolean;
  state: string;
  created_at: Date | string;
  type: string | null;
  sender_chat_id: string | null;
  deleted_at: Date | string | null;
};

/** `msg_...` → chave no fornecedor. `null` se o Zapet não conhece a mensagem (ou ela falhou). */
export async function findLiveMessage(
  db: Db,
  auth: ApiKeyAuth,
  instance: SendTarget,
  messageId: string,
): Promise<KnownMessage | null> {
  const ctx = contextOf(auth, instance);
  return db.withTenant(auth.tenantId, async (tx) => {
    const [row] = await tx.query<MessageRow>(
      `SELECT pm.provider_message_id, pm.chat_id, pm.from_me, pm.state, pm.created_at,
              im.type, im.sender_chat_id, im.deleted_at
         FROM provider_messages pm
         LEFT JOIN LATERAL (
           SELECT type, sender_chat_id, deleted_at FROM inbox_messages
            WHERE tenant_id = pm.tenant_id AND instance_id = pm.instance_id AND id = pm.message_id
            LIMIT 1
         ) im ON true
        WHERE pm.tenant_id = $1 AND pm.instance_id = $2 AND pm.message_id = $3`,
      [auth.tenantId, instance.id, messageId],
    );
    // Envio que falhou nunca chegou ao WhatsApp: não há o que editar nem apagar.
    if (!row || row.state === 'failed') return null;
    const chat = await findStoredChat(tx, ctx, row.chat_id);
    if (!chat) return null;
    const sender =
      row.sender_chat_id === null ? null : await findStoredChat(tx, ctx, row.sender_chat_id);
    return {
      key: {
        chat: { address: chat.address },
        providerMessageId: row.provider_message_id,
        fromMe: row.from_me,
        ...(sender && { sender: { address: sender.address } }),
      },
      createdAt: new Date(row.created_at),
      type: row.type,
      deleted: row.deleted_at !== null,
    };
  });
}

/** `chat_...` → endereço no fornecedor, seguindo conversas fundidas (D-19). */
export async function findLiveChat(
  db: Db,
  auth: ApiKeyAuth,
  instance: SendTarget,
  chatId: string,
): Promise<KnownChat | null> {
  const ctx = contextOf(auth, instance);
  const found = await db.withTenant(auth.tenantId, (tx) => findStoredChat(tx, ctx, chatId));
  if (!found) return null;
  return {
    chatId: found.chat.chat_id,
    type: found.chat.type,
    recipient: { address: found.address },
  };
}

type ReceivedRow = { provider_message_id: string; sender_chat_id: string | null };

/**
 * Últimas mensagens recebidas da conversa (e das fundidas nela), para marcar como lidas. Em
 * grupo, só as que têm o remetente guardado: o fornecedor exige quem mandou.
 */
export async function receivedMessages(
  db: Db,
  auth: ApiKeyAuth,
  instance: SendTarget,
  chat: KnownChat,
): Promise<MessageKey[]> {
  const ctx = contextOf(auth, instance);
  return db.withTenant(auth.tenantId, async (tx) => {
    const rows = await tx.query<ReceivedRow>(
      `SELECT pm.provider_message_id, im.sender_chat_id
         FROM provider_messages pm
         LEFT JOIN LATERAL (
           SELECT sender_chat_id FROM inbox_messages
            WHERE tenant_id = pm.tenant_id AND instance_id = pm.instance_id AND id = pm.message_id
            LIMIT 1
         ) im ON true
        WHERE pm.tenant_id = $1 AND pm.instance_id = $2 AND NOT pm.from_me
          AND pm.state = 'received'
          AND pm.chat_id IN (SELECT id FROM chats
                              WHERE tenant_id = $1 AND instance_id = $2
                                AND (id = $3 OR merged_into = $3))
        ORDER BY pm.created_at DESC
        LIMIT $4`,
      [auth.tenantId, instance.id, chat.chatId, MAX_MESSAGES_PER_READ],
    );
    const keys: MessageKey[] = [];
    for (const row of rows) {
      const sender = await senderOf(tx, ctx, chat, row.sender_chat_id);
      if (chat.type === 'group' && sender === null) continue;
      keys.push({
        chat: chat.recipient,
        providerMessageId: row.provider_message_id,
        fromMe: false,
        ...(sender && { sender }),
      });
    }
    return keys;
  });
}

async function senderOf(
  tx: TenantTx,
  ctx: InstanceContext,
  chat: KnownChat,
  senderChatId: string | null,
): Promise<Recipient | null> {
  if (chat.type !== 'group' || senderChatId === null) return null;
  const sender = await findStoredChat(tx, ctx, senderChatId);
  return sender ? { address: sender.address } : null;
}

/** A edição aceita pelo WhatsApp já aparece na Inbox (o evento `message.edited` repete igual). */
export async function recordEdit(
  db: Db,
  auth: ApiKeyAuth,
  instance: SendTarget,
  messageId: string,
  text: string,
  editedAt: Date,
): Promise<void> {
  await db.withTenant(auth.tenantId, (tx) =>
    tx.query(
      `UPDATE inbox_messages
          SET content = jsonb_set(content, '{text}', to_jsonb($4::text)), edited_at = $5,
              updated_at = now()
        WHERE tenant_id = $1 AND instance_id = $2 AND id = $3 AND deleted_at IS NULL
          AND content IS NOT NULL AND content->>'type' = 'text'`,
      [auth.tenantId, instance.id, messageId, text, editedAt],
    ),
  );
}

/** A mensagem apagada para todos fica na Inbox sem conteúdo (como no `message.deleted`). */
export async function recordDelete(
  db: Db,
  auth: ApiKeyAuth,
  instance: SendTarget,
  messageId: string,
  deletedAt: Date,
): Promise<void> {
  await db.withTenant(auth.tenantId, (tx) =>
    tx.query(
      `UPDATE inbox_messages
          SET content = NULL, deleted_at = COALESCE(deleted_at, $4), updated_at = now()
        WHERE tenant_id = $1 AND instance_id = $2 AND id = $3`,
      [auth.tenantId, instance.id, messageId, deletedAt],
    ),
  );
}

// ---- Sandbox: o que o Durable Object gravou ----

function sandboxTarget(auth: ApiKeyAuth, instance: SendTarget): SandboxTarget {
  return {
    tenantId: auth.tenantId,
    projectId: instance.projectId,
    instanceId: instance.id,
    phone: sandboxPhone(instance.id),
  };
}

function requireSandbox(sandbox: SandboxClient | null): SandboxClient {
  if (!sandbox) throw new Error('messages: binding SANDBOX ausente');
  return sandbox;
}

/** Mensagem do sandbox: enviada (`message.sent`) ou recebida (`message.received`). */
export async function findSandboxMessage(
  sandbox: SandboxClient | null,
  auth: ApiKeyAuth,
  instance: SendTarget,
  messageId: string,
): Promise<{ fromMe: boolean; createdAt: Date; type: string | null } | null> {
  const events = await requireSandbox(sandbox).events(sandboxTarget(auth, instance));
  for (const event of events) {
    const data = event.data as {
      message_id?: unknown;
      type?: unknown;
      message?: { id?: unknown; type?: unknown };
    };
    if (event.type === 'message.sent' && data.message_id === messageId) {
      return {
        fromMe: true,
        createdAt: new Date(event.created_at),
        type: typeof data.type === 'string' ? data.type : null,
      };
    }
    if (event.type === 'message.received' && data.message?.id === messageId) {
      return {
        fromMe: false,
        createdAt: new Date(event.created_at),
        type: typeof data.message.type === 'string' ? data.message.type : null,
      };
    }
  }
  return null;
}

/** Conversa do sandbox: algum evento gravado tem este `chat_id`. */
export async function sandboxChatExists(
  sandbox: SandboxClient | null,
  auth: ApiKeyAuth,
  instance: SendTarget,
  chatId: string,
): Promise<boolean> {
  const events = await requireSandbox(sandbox).events(sandboxTarget(auth, instance));
  return events.some(
    (event) => (event.data as { chat?: { chat_id?: unknown } }).chat?.chat_id === chatId,
  );
}

// ---- Regras comuns (produção e sandbox) ----

/** A mensagem pode ser editada? Lança `422` com o motivo, sem conteúdo no texto. */
export function assertEditable(
  message: { fromMe: boolean; createdAt: Date; type: string | null; deleted?: boolean },
  now: Date,
): void {
  if (!message.fromMe) {
    throw new ApiError('validation_failed', {
      detail: 'Só dá para editar mensagem enviada por esta instância.',
      hint: 'Use o `id` de uma mensagem que você enviou (resposta do envio ou evento `message.sent`).',
    });
  }
  if (message.deleted) {
    throw new ApiError('validation_failed', {
      detail: 'A mensagem já foi apagada para todos.',
      hint: 'Envie uma mensagem nova.',
    });
  }
  if (message.type !== null && message.type !== 'text') {
    throw new ApiError('validation_failed', {
      detail: 'Só dá para editar mensagem de texto.',
      hint: 'Para trocar mídia, apague para todos e envie de novo.',
    });
  }
  if (now.getTime() - message.createdAt.getTime() > EDIT_WINDOW_MS) {
    throw new ApiError('validation_failed', {
      detail: 'O WhatsApp só deixa editar até 15 minutos depois do envio.',
      hint: 'Envie uma mensagem nova com a correção.',
    });
  }
}

/** Apagar para todos a recebida só vale em grupo, com o remetente conhecido. */
export function assertDeletableKey(key: MessageKey): void {
  if (!key.fromMe && key.sender === undefined) throw receivedNotDeletable();
}

export function receivedNotDeletable(): ApiError {
  return new ApiError('validation_failed', {
    detail: 'Mensagem recebida só pode ser apagada para todos em grupo em que o número é admin.',
    hint: 'Numa conversa individual, só dá para apagar para todos o que a instância enviou.',
  });
}

export function messageNotFound(messageId: string): ApiError {
  return new ApiError('not_found', {
    detail: `A mensagem ${messageId} não existe nesta instância.`,
    hint: 'Use o `id` da resposta do envio, de um evento `message.*` ou da Inbox (90 dias).',
  });
}

export function chatNotFound(chatId: string): ApiError {
  return new ApiError('not_found', {
    detail: `A conversa ${chatId} não existe nesta instância.`,
    hint: 'Use o `chat_id` da resposta do envio, de um evento ou da lista de conversas.',
  });
}

/** Corpo do `PATCH`: `{ text }`, de 1 a 4096 caracteres. */
export function parseEditBody(body: Record<string, unknown>): string {
  const extra = Object.keys(body).filter((field) => field !== 'text');
  if (extra.length > 0) {
    throw new ApiError('validation_failed', {
      detail: `Campo não aceito na edição: ${extra.join(', ')}.`,
      hint: 'Envie só {"text": "texto novo"}.',
    });
  }
  const text = body.text;
  if (typeof text !== 'string' || text.trim() === '' || text.length > MAX_EDIT_TEXT_LENGTH) {
    throw new ApiError('validation_failed', {
      detail: 'O campo `text` é obrigatório, com 1 a 4096 caracteres.',
      hint: 'Envie {"text": "texto novo"}.',
    });
  }
  return text;
}

/** Corpo da presença: `{ type, duration_ms? }`. */
export function parsePresenceBody(body: Record<string, unknown>): Presence {
  const extra = Object.keys(body).filter((field) => field !== 'type' && field !== 'duration_ms');
  if (extra.length > 0) {
    throw new ApiError('validation_failed', {
      detail: `Campo não aceito na presença: ${extra.join(', ')}.`,
      hint: 'Envie {"type": "typing"} ou {"type": "recording", "duration_ms": 5000}.',
    });
  }
  if (body.type !== 'typing' && body.type !== 'recording') {
    throw new ApiError('validation_failed', {
      detail: 'O campo `type` precisa ser `typing` ou `recording`.',
      hint: '`typing` mostra "digitando…"; `recording`, "gravando áudio…".',
    });
  }
  const duration = body.duration_ms ?? DEFAULT_PRESENCE_MS;
  if (
    typeof duration !== 'number' ||
    !Number.isInteger(duration) ||
    duration < 500 ||
    duration > 60_000
  ) {
    throw new ApiError('validation_failed', {
      detail: '`duration_ms` precisa ser um inteiro de 500 a 60000.',
      hint: 'Ex.: {"type": "typing", "duration_ms": 3000}.',
    });
  }
  return { kind: body.type, durationMs: duration };
}
