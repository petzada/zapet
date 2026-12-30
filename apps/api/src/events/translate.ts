// Tradução dos eventos neutros do fornecedor (`readInboundEvents`, @zapet/provider) para os
// eventos públicos do Zapet (D-24, D-93.6, D-119), dentro da transação do tenant da instância.
//
// Regras (refs na SPEC):
// - `chat_id` estável com LID + telefone unificados (D-19, `chats.ts`).
// - Dedupe por `key.id` da mensagem (`provider_messages`): repetição não gera evento de novo;
//   `messages.undecryptable` só marca o id, e a cópia que chega depois com `recovered: true` é
//   que vira `message.received`; `messages.set` (histórico) só registra, sem evento (D-118).
// - `sent` = eco `fromMe` em `messages.upsert` (D-122.3): o envio da API fica `pending_echo`
//   até o eco; eco sem envio registrado é mensagem mandada pelo celular (`source: phone`).
// - `message.status` só avança (`delivered` → `read`), nunca volta.
// - `instance.disconnected.reason` vem do provider, com `unknown` para o que não é certo
//   (D-93.7); `instance.phone_changed` sai da comparação do `wuid` com o último número (D-93.12).
// - Menção em grupo (F8-06, D-138): `message.received` de grupo leva `mentions_me` quando a
//   mensagem menciona o número da instância, por telefone ou pelo LID (`@lid`). O LID do próprio
//   número é aprendido do `connection.update` (se vier) ou do eco `fromMe` num grupo, e fica em
//   `instance_connections.lid`. Atrás da flag de grupos (`groupMentions`) até a prova real.
//
// Nada aqui escreve log: os dados têm telefone e conteúdo (D-40). Quem chama loga só contagens.
import type {
  IngressMedia,
  WebhookEvent,
  WebhookEventSource,
  WebhookEventType,
} from '@zapet/contracts';
import type { TenantTx } from '@zapet/db';
import type { InboundContent, InboundEvent, InboundParty } from '@zapet/provider';
import { toPublicId } from '../ids.js';
import { registerReceivedMedia } from '../media/store.js';
import { findChat, type InstanceContext, type PublicChat, resolveChat } from './chats.js';
import { eventIdFor, messageIdFor } from './ids.js';

export const EVENTS_API_VERSION = 'v1';

/** Um evento a publicar, antes do envelope. */
interface Draft {
  readonly type: WebhookEventType;
  readonly createdAt: string;
  readonly fromMe: boolean | null;
  readonly source: WebhookEventSource | null;
  readonly data: Record<string, unknown>;
  /** Número do envelope quando o próprio evento o define (conexão); senão, o atual. */
  readonly connectedPhone?: string | null;
}

export interface TranslateInput {
  /** Semente dos ids dos eventos (o `ing_...` da entrega): reprocessar dá os mesmos ids. */
  readonly seed: string;
  /** Quando o ingress recebeu (ISO 8601): horário dos eventos sem horário próprio. */
  readonly receivedAt: string;
  readonly events: readonly InboundEvent[];
  /**
   * Mídias que o ingress está copiando para o R2, na ordem do corpo (F3-07). Cada mensagem de
   * mídia publicada leva a próxima como `media_id`, para `GET /v1/media/{id}`.
   */
  readonly media?: readonly IngressMedia[];
  /**
   * Retenção da mídia recebida, em dias (D-140). Sem ela, a da instância (`instances.
   * retention_days`, F8-02), lida no registro da mídia.
   */
  readonly mediaRetentionDays?: number;
  /**
   * Publica `mentions_me` no `message.received` de grupo (F8-06). Atrás da flag de grupos por
   * conta até a prova real (D-109); desligado, o campo não sai (o LID é aprendido do mesmo jeito).
   */
  readonly groupMentions?: boolean;
}

export interface TranslateResult {
  readonly events: WebhookEvent[];
  /** Códigos crus de queda vistos, só para confirmar o mapeamento da D-93.7 no log. */
  readonly disconnectCodes: number[];
}

/** Conversa e remetente (em grupo) da mídia: apagar um contato apaga as mídias dele (F3-08). */
type MediaChats = { readonly chatId: string; readonly senderChatId: string | null };

type MessageRow = {
  message_id: string;
  chat_id: string;
  from_me: boolean;
  source: WebhookEventSource;
  state: 'pending_echo' | 'sent' | 'failed' | 'received' | 'undecryptable' | 'history';
  status: 'delivered' | 'read' | null;
};

const STATUS_RANK = { delivered: 1, read: 2 } as const;

/** Traduz os eventos de uma entrega. Roda dentro de `withTenant(ctx.tenantId)`. */
export async function translate(
  tx: TenantTx,
  ctx: InstanceContext,
  input: TranslateInput,
): Promise<TranslateResult> {
  const drafts: Draft[] = [];
  const disconnectCodes: number[] = [];
  const t = new Translator(
    tx,
    ctx,
    input.receivedAt,
    drafts,
    {
      queue: [...(input.media ?? [])].sort((a, b) => a.index - b.index),
      ...(input.mediaRetentionDays !== undefined && { retentionDays: input.mediaRetentionDays }),
    },
    input.groupMentions === true,
  );
  for (const event of input.events) {
    if (event.kind === 'disconnected' && event.code !== null) disconnectCodes.push(event.code);
    await t.handle(event);
  }

  const connectedPhone = drafts.length > 0 ? await t.connectedPhone() : null;
  const events: WebhookEvent[] = [];
  for (const [index, draft] of drafts.entries()) {
    events.push({
      id: await eventIdFor(`${input.seed}:${index}`),
      type: draft.type,
      created_at: draft.createdAt,
      livemode: ctx.mode === 'live',
      project_id: toPublicId('proj', ctx.projectId),
      instance_id: toPublicId('inst', ctx.instanceId),
      // Conexão: o número do próprio evento (`connected`) ou `null` depois da queda.
      connected_phone: draft.connectedPhone !== undefined ? draft.connectedPhone : connectedPhone,
      api_version: EVENTS_API_VERSION,
      from_me: draft.fromMe,
      source: draft.source,
      redelivered: false,
      data: draft.data,
    });
  }
  return { events, disconnectCodes };
}

class Translator {
  readonly #tx: TenantTx;
  readonly #ctx: InstanceContext;
  readonly #receivedAt: string;
  readonly #out: Draft[];
  readonly #media: { queue: IngressMedia[]; retentionDays?: number };
  readonly #groupMentions: boolean;

  constructor(
    tx: TenantTx,
    ctx: InstanceContext,
    receivedAt: string,
    out: Draft[],
    media: { queue: IngressMedia[]; retentionDays?: number },
    groupMentions: boolean,
  ) {
    this.#tx = tx;
    this.#ctx = ctx;
    this.#receivedAt = receivedAt;
    this.#out = out;
    this.#media = media;
    this.#groupMentions = groupMentions;
  }

  async handle(event: InboundEvent): Promise<void> {
    switch (event.kind) {
      case 'message':
        return event.history ? this.#history(event) : this.#message(event);
      case 'message_undecryptable':
        return this.#undecryptable(event);
      case 'message_status':
        return this.#status(event);
      case 'message_edited':
        return this.#edited(event);
      case 'message_deleted':
        return this.#deleted(event);
      case 'connected':
        return this.#connected(event.phone, event.lid);
      case 'disconnected':
        return this.#disconnected(event.reason);
      case 'contacts':
        for (const contact of event.contacts) await resolveChat(this.#tx, this.#ctx, contact);
        return;
      case 'group_participants':
        return this.#groupParticipants(event);
    }
  }

  /** Número conectado agora (`null` fora de `connected`), para o envelope. */
  async connectedPhone(): Promise<string | null> {
    const [row] = await this.#tx.query<{ connected: boolean; phone: string | null }>(
      `SELECT connected, phone FROM instance_connections
        WHERE tenant_id = $1 AND instance_id = $2`,
      [this.#ctx.tenantId, this.#ctx.instanceId],
    );
    return row?.connected ? row.phone : null;
  }

  // -------------------------------------------------------------------------------------------
  // Mensagens

  /**
   * Conversa do evento. Se ele trouxe só o LID e a mensagem saiu daqui para um telefone, os dois
   * são o mesmo contato (mesmo id de mensagem): a conversa ganha o LID em vez de se dividir.
   */
  async #chatOf(party: InboundParty, row: MessageRow | null | undefined) {
    if (row?.from_me && party.kind === 'user' && !party.phone) {
      const sent = await findChat(this.#tx, this.#ctx, row.chat_id);
      if (sent?.chat.type === 'user' && sent.chat.phone) {
        return resolveChat(this.#tx, this.#ctx, {
          ...party,
          phone: sent.chat.phone,
          address: sent.address,
        });
      }
    }
    return resolveChat(this.#tx, this.#ctx, party);
  }

  async #message(event: Extract<InboundEvent, { kind: 'message' }>): Promise<void> {
    const existing = await this.#row(event.messageId);
    const chat = await this.#chatOf(event.chat, existing);
    if (!chat) return;
    const sender = await this.#sender(event.sender);
    const createdAt = event.timestamp ?? this.#receivedAt;

    if (!event.fromMe) {
      // Já publicada: repetição do fornecedor ou o mesmo `key.id` por outro caminho.
      if (existing && existing.state !== 'undecryptable' && existing.state !== 'history') return;
      const messageId =
        existing?.message_id ?? (await messageIdFor(this.#ctx.instanceId, event.messageId));
      await this.#upsertRow(event.messageId, messageId, chat.chat_id, false, 'phone', 'received');
      const mentionsMe =
        this.#groupMentions && chat.type === 'group'
          ? await this.#mentionsMe(event.mentions)
          : undefined;
      this.#emit('message.received', createdAt, false, 'phone', {
        chat,
        ...(sender && { sender }),
        ...(mentionsMe !== undefined && { mentions_me: mentionsMe }),
        message: await this.#publicMessage(
          messageId,
          event.content,
          event.quotedMessageId,
          createdAt,
          { chatId: chat.chat_id, senderChatId: sender?.chat_id ?? null },
        ),
      });
      return;
    }

    // No grupo, o autor do eco é o próprio número: é daqui que sai o LID dele (F8-06).
    if (chat.type === 'group' && event.sender?.lid) await this.#learnOwnLid(event.sender);
    // Eco da própria instância (D-122.3). Já confirmado: repetição.
    if (existing && (existing.state === 'sent' || existing.state === 'received')) return;
    if (existing?.state === 'pending_echo' || existing?.state === 'failed') {
      // Envio da API confirmado. Se o prazo de 60 s já tinha virado `failed`, o eco atrasado
      // corrige: a mensagem saiu.
      await this.#setState(event.messageId, 'sent');
      this.#emit('message.sent', createdAt, true, existing.source, {
        message_id: existing.message_id,
        status: 'sent',
        type: event.content.type,
        chat,
      });
      return;
    }
    // Sem envio registrado: saiu do celular (ou de outro aparelho da conta).
    const messageId =
      existing?.message_id ?? (await messageIdFor(this.#ctx.instanceId, event.messageId));
    await this.#upsertRow(event.messageId, messageId, chat.chat_id, true, 'phone', 'sent');
    this.#emit('message.sent', createdAt, true, 'phone', {
      message_id: messageId,
      status: 'sent',
      type: event.content.type,
      chat,
      message: await this.#publicMessage(
        messageId,
        event.content,
        event.quotedMessageId,
        createdAt,
        { chatId: chat.chat_id, senderChatId: null },
      ),
    });
  }

  async #history(event: Extract<InboundEvent, { kind: 'message' }>): Promise<void> {
    // Histórico (D-118): sem evento; só registra o id para o dedupe e aprende o contato.
    const chat = await resolveChat(this.#tx, this.#ctx, event.chat);
    if (!chat) return;
    await this.#insertRowIfAbsent(event.messageId, chat.chat_id, event.fromMe, 'history');
  }

  async #undecryptable(event: Extract<InboundEvent, { kind: 'message_undecryptable' }>) {
    // Sem evento público: a cópia, se vier, chega com `recovered: true` e vira `received`.
    const chat = await resolveChat(this.#tx, this.#ctx, event.chat);
    if (!chat) return;
    await this.#insertRowIfAbsent(event.messageId, chat.chat_id, event.fromMe, 'undecryptable');
  }

  async #status(event: Extract<InboundEvent, { kind: 'message_status' }>): Promise<void> {
    // Só o status das mensagens que a instância mandou interessa ao cliente.
    if (!event.fromMe) return;
    const row = await this.#row(event.messageId);
    if (!row?.from_me) return;
    const chat = await this.#chatOf(event.chat, row);
    if (!chat) return;

    if (row.state === 'pending_echo' || row.state === 'failed') {
      // Entregue antes do eco chegar (sem ordem garantida): entregue implica enviada.
      await this.#setState(event.messageId, 'sent');
      this.#emit('message.sent', this.#receivedAt, true, row.source, {
        message_id: row.message_id,
        status: 'sent',
        chat,
      });
    }
    if (row.status !== null && STATUS_RANK[row.status] >= STATUS_RANK[event.status]) return;
    await this.#tx.query(
      `UPDATE provider_messages SET status = $4, updated_at = now()
        WHERE tenant_id = $1 AND instance_id = $2 AND provider_message_id = $3`,
      [this.#ctx.tenantId, this.#ctx.instanceId, event.messageId, event.status],
    );
    this.#emit('message.status', this.#receivedAt, true, row.source, {
      message_id: row.message_id,
      status: event.status,
      chat,
    });
  }

  async #edited(event: Extract<InboundEvent, { kind: 'message_edited' }>): Promise<void> {
    const chat = await resolveChat(this.#tx, this.#ctx, event.chat);
    if (!chat) return;
    const row = await this.#row(event.messageId);
    const messageId = await this.#messageId(event.messageId, row);
    this.#emit(
      'message.edited',
      event.timestamp ?? this.#receivedAt,
      event.fromMe,
      event.fromMe ? (row?.source ?? 'phone') : 'phone',
      {
        chat,
        message: await this.#publicMessage(
          messageId,
          event.content,
          null,
          event.timestamp ?? this.#receivedAt,
          { chatId: chat.chat_id, senderChatId: null },
        ),
      },
    );
  }

  async #deleted(event: Extract<InboundEvent, { kind: 'message_deleted' }>): Promise<void> {
    const chat = await resolveChat(this.#tx, this.#ctx, event.chat);
    if (!chat) return;
    const row = await this.#row(event.messageId);
    this.#emit(
      'message.deleted',
      this.#receivedAt,
      event.fromMe,
      event.fromMe ? (row?.source ?? 'phone') : 'phone',
      { message_id: await this.#messageId(event.messageId, row), chat },
    );
  }

  async #groupParticipants(event: Extract<InboundEvent, { kind: 'group_participants' }>) {
    const chat = await resolveChat(this.#tx, this.#ctx, event.group);
    if (!chat) return;
    const participants: PublicChat[] = [];
    for (const party of event.participants) {
      const resolved = await resolveChat(this.#tx, this.#ctx, party);
      if (resolved) participants.push(resolved);
    }
    const author = event.author ? await resolveChat(this.#tx, this.#ctx, event.author) : null;
    this.#emit('group.participants_changed', this.#receivedAt, null, null, {
      chat,
      action: event.action,
      participants,
      author,
    });
  }

  // -------------------------------------------------------------------------------------------
  // Conexão

  async #connected(phone: string | null, lid: string | null): Promise<void> {
    const previous = await this.#connection();
    const changed = previous?.phone && phone && previous.phone !== phone;
    // Outro número: o LID antigo era do outro número e não vale mais.
    const ownLid = lid ?? (changed ? null : (previous?.lid ?? null));
    if (previous?.connected && (phone === null || previous.phone === phone)) {
      if (ownLid !== (previous.lid ?? null)) await this.#saveOwnLid(ownLid);
      return;
    }
    const current = phone ?? previous?.phone ?? null;
    await this.#saveConnection(true, current, ownLid);
    if (previous?.phone && phone && previous.phone !== phone) {
      // Outro número na mesma instância (D-93.12): o painel pergunta se arquiva a Inbox anterior.
      this.#emit(
        'instance.phone_changed',
        this.#receivedAt,
        null,
        null,
        { previous_phone: previous.phone, phone },
        current,
      );
    }
    this.#emit('instance.connected', this.#receivedAt, null, null, { phone: current }, current);
  }

  async #disconnected(reason: string): Promise<void> {
    const previous = await this.#connection();
    // Já desconectada: repetição, nada a avisar.
    if (previous && !previous.connected) return;
    await this.#saveConnection(false, previous?.phone ?? null, previous?.lid ?? null);
    this.#emit('instance.disconnected', this.#receivedAt, null, null, { reason }, null);
  }

  async #connection(): Promise<
    { connected: boolean; phone: string | null; lid: string | null } | undefined
  > {
    const [row] = await this.#tx.query<{
      connected: boolean;
      phone: string | null;
      lid: string | null;
    }>(
      `SELECT connected, phone, lid FROM instance_connections
        WHERE tenant_id = $1 AND instance_id = $2 FOR UPDATE`,
      [this.#ctx.tenantId, this.#ctx.instanceId],
    );
    return row;
  }

  async #saveConnection(connected: boolean, phone: string | null, lid: string | null) {
    await this.#tx.query(
      `INSERT INTO instance_connections (tenant_id, instance_id, connected, phone, lid)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (instance_id) DO UPDATE
         SET connected = EXCLUDED.connected, phone = EXCLUDED.phone, lid = EXCLUDED.lid,
             updated_at = now()
       WHERE instance_connections.tenant_id = EXCLUDED.tenant_id`,
      [this.#ctx.tenantId, this.#ctx.instanceId, connected, phone, lid],
    );
  }

  // -------------------------------------------------------------------------------------------
  // Menção em grupo (F8-06, D-138)

  /** Grava o LID do próprio número (sem mexer no estado da conexão). */
  async #saveOwnLid(lid: string | null): Promise<void> {
    await this.#tx.query(
      `INSERT INTO instance_connections (tenant_id, instance_id, connected, lid)
       VALUES ($1, $2, false, $3)
       ON CONFLICT (instance_id) DO UPDATE SET lid = EXCLUDED.lid, updated_at = now()
       WHERE instance_connections.tenant_id = EXCLUDED.tenant_id`,
      [this.#ctx.tenantId, this.#ctx.instanceId, lid],
    );
  }

  /**
   * Autor de um eco `fromMe` num grupo = o próprio número. Só aprende o LID quando não há
   * contradição: se o eco trouxe telefone, ele precisa ser o número conectado.
   */
  async #learnOwnLid(self: InboundParty): Promise<void> {
    const previous = await this.#connection();
    if (self.phone && previous?.phone && self.phone !== previous.phone) return;
    if (self.lid === (previous?.lid ?? null)) return;
    await this.#saveOwnLid(self.lid);
  }

  /** A mensagem menciona o número da instância, pelo telefone ou pelo LID? */
  async #mentionsMe(mentions: readonly InboundParty[]): Promise<boolean> {
    if (mentions.length === 0) return false;
    const [own] = await this.#tx.query<{ phone: string | null; lid: string | null }>(
      `SELECT phone, lid FROM instance_connections WHERE tenant_id = $1 AND instance_id = $2`,
      [this.#ctx.tenantId, this.#ctx.instanceId],
    );
    if (!own) return false;
    return mentions.some(
      (party) =>
        (party.phone !== null && party.phone === own.phone) ||
        (party.lid !== null && party.lid === own.lid),
    );
  }

  // -------------------------------------------------------------------------------------------
  // Apoio

  #emit(
    type: WebhookEventType,
    createdAt: string,
    fromMe: boolean | null,
    source: WebhookEventSource | null,
    data: Record<string, unknown>,
    connectedPhone?: string | null,
  ): void {
    this.#out.push({
      type,
      createdAt,
      fromMe,
      source,
      data,
      ...(connectedPhone !== undefined && { connectedPhone }),
    });
  }

  async #sender(party: InboundParty | null): Promise<PublicChat | null> {
    return party ? resolveChat(this.#tx, this.#ctx, party) : null;
  }

  async #row(providerMessageId: string): Promise<MessageRow | undefined> {
    const [row] = await this.#tx.query<MessageRow>(
      `SELECT message_id, chat_id, from_me, source, state, status FROM provider_messages
        WHERE tenant_id = $1 AND instance_id = $2 AND provider_message_id = $3
        FOR UPDATE`,
      [this.#ctx.tenantId, this.#ctx.instanceId, providerMessageId],
    );
    return row;
  }

  /** `msg_...` de uma mensagem do fornecedor: o registrado, ou o derivado do `key.id`. */
  async #messageId(providerMessageId: string, row?: MessageRow): Promise<string> {
    const known = row ?? (await this.#row(providerMessageId));
    return known?.message_id ?? messageIdFor(this.#ctx.instanceId, providerMessageId);
  }

  async #upsertRow(
    providerMessageId: string,
    messageId: string,
    chatId: string,
    fromMe: boolean,
    source: WebhookEventSource,
    state: MessageRow['state'],
  ): Promise<void> {
    await this.#tx.query(
      `INSERT INTO provider_messages
         (tenant_id, instance_id, provider_message_id, message_id, chat_id, from_me, source, state)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       ON CONFLICT (instance_id, provider_message_id) DO UPDATE
         SET state = EXCLUDED.state, chat_id = EXCLUDED.chat_id, updated_at = now()
       WHERE provider_messages.tenant_id = EXCLUDED.tenant_id`,
      [
        this.#ctx.tenantId,
        this.#ctx.instanceId,
        providerMessageId,
        messageId,
        chatId,
        fromMe,
        source,
        state,
      ],
    );
  }

  async #insertRowIfAbsent(
    providerMessageId: string,
    chatId: string,
    fromMe: boolean,
    state: 'history' | 'undecryptable',
  ): Promise<void> {
    await this.#tx.query(
      `INSERT INTO provider_messages
         (tenant_id, instance_id, provider_message_id, message_id, chat_id, from_me, source, state)
       VALUES ($1, $2, $3, $4, $5, $6, 'phone', $7)
       ON CONFLICT (instance_id, provider_message_id) DO NOTHING`,
      [
        this.#ctx.tenantId,
        this.#ctx.instanceId,
        providerMessageId,
        await messageIdFor(this.#ctx.instanceId, providerMessageId),
        chatId,
        fromMe,
        state,
      ],
    );
  }

  async #setState(providerMessageId: string, state: MessageRow['state']): Promise<void> {
    await this.#tx.query(
      `UPDATE provider_messages SET state = $4, updated_at = now()
        WHERE tenant_id = $1 AND instance_id = $2 AND provider_message_id = $3`,
      [this.#ctx.tenantId, this.#ctx.instanceId, providerMessageId, state],
    );
  }

  /** `message` dos eventos, no formato do corpo do envio (D-22): uma chave por tipo. */
  async #publicMessage(
    messageId: string,
    content: InboundContent,
    quotedProviderId: string | null,
    createdAt: string,
    chats: MediaChats,
  ): Promise<Record<string, unknown>> {
    const message: Record<string, unknown> = { id: messageId, type: content.type };
    switch (content.type) {
      case 'text':
        message.text = content.text;
        break;
      case 'image':
      case 'video':
      case 'audio':
      case 'document':
      case 'sticker':
        message[content.type] = compact({
          // Cópia no R2 que o ingress anunciou (F3-07): o cliente baixa por GET /v1/media/{id}.
          media_id: await this.#mediaId(content, createdAt, chats),
          mime_type: content.mimeType,
          caption: content.caption,
          filename: content.filename,
          seconds: content.seconds,
          ...(content.type === 'audio' && { voice: content.voice }),
        });
        break;
      case 'location':
        message.location = compact({
          latitude: content.latitude,
          longitude: content.longitude,
          name: content.name,
          address: content.address,
        });
        break;
      case 'contact':
        message.contact = { name: content.name, phone: content.phone };
        break;
      case 'reaction':
        message.reaction = {
          message_id: await this.#messageId(content.targetMessageId),
          emoji: content.emoji,
        };
        break;
      case 'list_reply':
      case 'button_reply':
        message[content.type] = { id: content.id, title: content.title };
        break;
      case 'unsupported':
        break;
    }
    if (quotedProviderId) message.reply_to = await this.#messageId(quotedProviderId);
    return message;
  }

  /**
   * `med_...` da próxima mídia anunciada pelo ingress (F3-07), registrada com o prazo da
   * instância. Sem cópia anunciada (URL do fornecedor inválida ou grande demais), sem `media_id`.
   */
  async #mediaId(
    content: Extract<
      InboundContent,
      { type: 'image' | 'video' | 'audio' | 'document' | 'sticker' }
    >,
    createdAt: string,
    chats: MediaChats,
  ): Promise<string | null> {
    const next = this.#media.queue.shift();
    if (!next) return null;
    return registerReceivedMedia(this.#tx, this.#ctx, {
      key: next.key,
      kind: content.type,
      mimeType: content.mimeType ?? next.mime_type ?? null,
      filename: content.filename,
      receivedAt: createdAt,
      chatId: chats.chatId,
      senderChatId: chats.senderChatId,
      ...(this.#media.retentionDays !== undefined && { retentionDays: this.#media.retentionDays }),
    });
  }
}

/** Tira os campos `null` (o formato do corpo de envio não tem `null`). */
function compact(value: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== null && v !== undefined));
}
