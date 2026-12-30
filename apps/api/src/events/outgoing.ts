// Envio de produção e o eco `fromMe` (D-122.3): o 2xx do fornecedor ainda não é `sent`. O envio
// (F2-07) registra aqui o `msg_...` que devolveu ao cliente junto do id do fornecedor; o eco em
// `messages.upsert` confirma e vira `message.sent` com o mesmo `msg_...` e a mesma `source`
// (`translate.ts`). Sem eco em 60 s, `settleWithoutEcho` decide pelo estado do número. Nunca há reenvio
// ao fornecedor (ele não tem idempotência).
import type { WebhookEvent, WebhookEventSource } from '@zapet/contracts';
import type { Db, TenantTx } from '@zapet/db';
import { type OutgoingContent, partyFromPhone } from '@zapet/provider';
import { toPublicId } from '../ids.js';
import { recordOutgoingContent } from '../inbox/record.js';
import { findChat, type InstanceContext, resolveChat } from './chats.js';
import { eventIdFor, messageIdFor } from './ids.js';
import type { EventSink } from './sink.js';
import { EVENTS_API_VERSION } from './translate.js';

/** Prazo do eco `fromMe` antes de o envio virar `message.failed` (D-122.3). Constante (D-110). */
export const ECHO_TIMEOUT_MS = 60_000;

export interface OutgoingRegistration {
  /** `msg_...` devolvido ao cliente na resposta do envio. */
  readonly messageId: string;
  /** Id da mensagem no fornecedor (`SendResult.providerMessageId`). */
  readonly providerMessageId: string;
  /** `chat_id` do destino (o mesmo da resposta do envio). */
  readonly chatId: string;
  readonly source: Exclude<WebhookEventSource, 'phone'>;
}

/**
 * Registra o envio aceito pelo fornecedor, esperando o eco. Devolve `echoed: true` se o eco já
 * tinha chegado (corrida rara: o eco antes da resposta do fornecedor). Nesse caso a linha passa
 * a usar o `msg_...` e a `source` do envio, para os status seguintes saírem com o id certo; o
 * `message.sent` que já saiu foi com `source: phone`.
 */
export async function registerOutgoing(
  tx: TenantTx,
  ctx: InstanceContext,
  registration: OutgoingRegistration,
): Promise<{ echoed: boolean }> {
  const inserted = await tx.query(
    `INSERT INTO provider_messages
       (tenant_id, instance_id, provider_message_id, message_id, chat_id, from_me, source, state)
     VALUES ($1, $2, $3, $4, $5, true, $6, 'pending_echo')
     ON CONFLICT (instance_id, provider_message_id) DO NOTHING
     RETURNING message_id`,
    [
      ctx.tenantId,
      ctx.instanceId,
      registration.providerMessageId,
      registration.messageId,
      registration.chatId,
      registration.source,
    ],
  );
  if (inserted.length > 0) return { echoed: false };
  await tx.query(
    `UPDATE provider_messages SET message_id = $4, source = $5, updated_at = now()
      WHERE tenant_id = $1 AND instance_id = $2 AND provider_message_id = $3 AND from_me`,
    [
      ctx.tenantId,
      ctx.instanceId,
      registration.providerMessageId,
      registration.messageId,
      registration.source,
    ],
  );
  return { echoed: true };
}

/**
 * O `LiveSender.registerOutgoing` do envio de produção (F2-07): grava o envio aceito e o conteúdo
 * dele na Inbox (o eco chega sem o conteúdo) numa transação do tenant da key. `db` é uma função porque o envio lento termina depois da resposta
 * `202` (`waitUntil`), quando o banco da requisição pode já ter sido fechado.
 */
export function outgoingRecorder(db: () => Db) {
  return async (
    auth: { readonly tenantId: string },
    instance: { readonly id: string; readonly projectId: string; readonly mode: 'test' | 'live' },
    registration: Omit<OutgoingRegistration, 'source'> & {
      readonly source?: OutgoingRegistration['source'];
      readonly content?: OutgoingContent;
      /** Destino em E.164, quando o envio foi para um número: cria a conversa se for nova. */
      readonly phone?: string;
    },
  ): Promise<void> => {
    const ctx: InstanceContext = {
      tenantId: auth.tenantId,
      instanceId: instance.id,
      projectId: instance.projectId,
      mode: instance.mode,
    };
    const { content, phone, ...registered } = registration;
    const source = registered.source ?? 'api';
    await db().withTenant(ctx.tenantId, async (tx) => {
      // A conversa nasce aqui: o eco e os status podem demorar ou trazer só o LID do contato.
      const party = phone === undefined ? null : partyFromPhone(phone);
      const chat = party && (await resolveChat(tx, ctx, party));
      const rest = { ...registered, chatId: chat?.chat_id ?? registered.chatId };
      const { echoed } = await registerOutgoing(tx, ctx, { ...rest, source });
      if (!content) return;
      await recordOutgoingContent(tx, ctx, {
        messageId: rest.messageId,
        chatId: rest.chatId,
        source,
        content,
        // O eco chegou antes e foi gravado como mensagem do celular, com o id derivado.
        echoedAs: echoed ? await messageIdFor(ctx.instanceId, rest.providerMessageId) : null,
      });
    });
  };
}

/**
 * Confere um envio depois do prazo, ainda sem confirmação: número conectado → `message.sent`;
 * número fora → `message.failed`. Idempotente (o evento tem id derivado do envio). Devolve
 * `true` se publicou o resultado.
 *
 * Agendada pela mensagem `echo_check` da fila de webhooks (`requestEchoCheck`), que o envio de
 * produção manda com atraso logo depois do aceite (`messages/live.ts`).
 */
export async function settleWithoutEcho(
  db: Db,
  sink: EventSink,
  ctx: InstanceContext,
  providerMessageId: string,
  now: Date = new Date(),
): Promise<boolean> {
  return db.withTenant(ctx.tenantId, async (tx) => {
    const [row] = await tx.query<{
      message_id: string;
      chat_id: string;
      source: WebhookEventSource;
      created_at: Date | string;
    }>(
      `SELECT message_id, chat_id, source, created_at FROM provider_messages
        WHERE tenant_id = $1 AND instance_id = $2 AND provider_message_id = $3
          AND state = 'pending_echo'
        FOR UPDATE`,
      [ctx.tenantId, ctx.instanceId, providerMessageId],
    );
    if (!row) return false;
    if (now.getTime() - new Date(row.created_at).getTime() < ECHO_TIMEOUT_MS) return false;

    // O fornecedor aceitou e devolveu o id da mensagem, mas em produção ele não manda o eco dos
    // envios da API: só o `messages.update` da entrega, que não vem com o celular do contato
    // desligado. Com o número conectado, sem eco não é falha; dizer que falhou faria o cliente
    // reenviar e duplicar a mensagem. Só é falha se o número caiu.
    const [instance] = await tx.query<{ online: boolean }>(
      `SELECT i.status = 'connected' AND i.down_since IS NULL AND NOT EXISTS (
                SELECT 1 FROM instance_connections c
                 WHERE c.tenant_id = i.tenant_id AND c.instance_id = i.id AND NOT c.connected
              ) AS online
         FROM instances i WHERE i.tenant_id = $1 AND i.id = $2`,
      [ctx.tenantId, ctx.instanceId],
    );
    const status = instance?.online ? 'sent' : 'failed';
    await tx.query(
      `UPDATE provider_messages SET state = $4, updated_at = now()
        WHERE tenant_id = $1 AND instance_id = $2 AND provider_message_id = $3`,
      [ctx.tenantId, ctx.instanceId, providerMessageId, status],
    );
    const chat = await findChat(tx, ctx, row.chat_id);
    const [connection] = await tx.query<{ connected: boolean; phone: string | null }>(
      `SELECT connected, phone FROM instance_connections
        WHERE tenant_id = $1 AND instance_id = $2`,
      [ctx.tenantId, ctx.instanceId],
    );
    const event: WebhookEvent = {
      id: await eventIdFor(`echo-timeout:${ctx.instanceId}:${providerMessageId}`),
      type: status === 'sent' ? 'message.sent' : 'message.failed',
      created_at: now.toISOString(),
      livemode: ctx.mode === 'live',
      project_id: toPublicId('proj', ctx.projectId),
      instance_id: toPublicId('inst', ctx.instanceId),
      connected_phone: connection?.connected ? connection.phone : null,
      api_version: EVENTS_API_VERSION,
      from_me: true,
      source: row.source,
      redelivered: false,
      data: {
        message_id: row.message_id,
        status,
        ...(chat && { chat: chat.chat }),
        ...(status === 'failed' && {
          error: {
            code: 'provider_unavailable',
            detail:
              'O WhatsApp não confirmou o envio em 60 segundos. A mensagem não foi reenviada.',
          },
        }),
      },
    };
    await sink.deliver(tx, ctx.tenantId, [event]);
    return true;
  });
}
