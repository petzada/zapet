// Leitura dos eventos que o fornecedor manda pelo webhook (`fornecedores/wm-webhooks.md` §3 a §5)
// para um formato neutro, sem nada do WhatsMiau (D-02, PLANO §1.2 regra 2). Quem traduz isso nos
// eventos públicos do Zapet (D-24: `chat_id`, `msg_...`, dedupe, `phone_changed`) é a API, em
// `apps/api/src/events`. Aqui não há banco nem id do Zapet: só o que o corpo diz.
//
// Pontos do formato tratados aqui:
// - JID nunca sai daqui como telefone: `...@s.whatsapp.net` vira E.164; `...@lid` fica opaco
//   (`lid`), nunca convertido em número (§5). Quando o corpo traz os dois, os dois vão juntos.
// - `messages.set` é histórico (`history: true`); `messages.undecryptable` é só o aviso, e a
//   cópia, se vier, chega depois em `messages.upsert` com `recovered: true`.
// - `statusReason` não tem tabela na doc (D-93.7): o que não está confirmado vira `unknown`.
// - Menção (F8-06, D-138): `contextInfo.mentionedJid` vira `mentions`, cada uma com o telefone ou
//   o LID (`@lid`) que veio; quem decide se a menção é ao próprio número é a API, que guarda o
//   telefone e o LID da instância.
// Nada daqui vai para log: o resultado tem texto de mensagem e telefone (D-40).
import { isE164 } from './validation.js';

/** Motivo neutro da queda da sessão (D-93.7). */
export type DisconnectReason =
  | 'logged_out'
  | 'replaced'
  | 'session_terminated'
  | 'account_suspended'
  | 'provider_error'
  | 'unknown';

/**
 * Códigos de `statusReason` já confirmados no tenant interno (D-93.7, D-109). A doc só diz
 * "200 = sucesso" e mostra `408`, sem tabela; até a confirmação, nenhum código é certo e todos
 * viram `unknown`. Candidatos a conferir (códigos do Baileys, base do core): 401 → `logged_out`,
 * 440 → `replaced`, 403 → `account_suspended`, 500 → `provider_error`.
 */
export const CONFIRMED_DISCONNECT_CODES: Readonly<Record<number, DisconnectReason>> = {};

/** Um contato, grupo ou canal como o evento identifica. */
export interface InboundParty {
  /**
   * Endereço opaco no fornecedor, o mesmo que `Recipient.address` aceita. Interno: nunca vai
   * para o cliente (D-19, D-93.2).
   */
  readonly address: string;
  readonly kind: 'user' | 'group' | 'other';
  /** Número em E.164, quando o evento traz o JID de telefone. */
  readonly phone: string | null;
  /** LID completo (`...@lid`), opaco; nunca vira telefone. */
  readonly lid: string | null;
  /** Nome de exibição (`pushName`), quando veio. */
  readonly name: string | null;
}

export type InboundMediaType = 'image' | 'video' | 'audio' | 'document' | 'sticker';

export type InboundContent =
  | { readonly type: 'text'; readonly text: string }
  | {
      readonly type: InboundMediaType;
      readonly mimeType: string | null;
      readonly caption: string | null;
      readonly filename: string | null;
      readonly seconds: number | null;
      /** Áudio gravado na hora (`ptt`). */
      readonly voice: boolean;
    }
  | {
      readonly type: 'location';
      readonly latitude: number;
      readonly longitude: number;
      readonly name: string | null;
      readonly address: string | null;
    }
  | { readonly type: 'contact'; readonly name: string; readonly phone: string | null }
  | {
      readonly type: 'reaction';
      /** Id no fornecedor da mensagem que recebeu a reação. */
      readonly targetMessageId: string;
      /** Emoji; vazio quando a reação foi removida. */
      readonly emoji: string;
    }
  | { readonly type: 'list_reply'; readonly id: string; readonly title: string | null }
  | { readonly type: 'button_reply'; readonly id: string; readonly title: string | null }
  | { readonly type: 'unsupported' };

interface MessageRef {
  /** Id da mensagem no fornecedor (`key.id`). Opaco; chave de dedupe junto da instância. */
  readonly messageId: string;
  readonly chat: InboundParty;
  readonly fromMe: boolean;
}

export type InboundEvent =
  | (MessageRef & {
      readonly kind: 'message';
      /** Autor, em grupo; `null` em conversa individual. */
      readonly sender: InboundParty | null;
      /** Quando a mensagem foi feita (ISO 8601, UTC), se o corpo disser. */
      readonly timestamp: string | null;
      readonly content: InboundContent;
      /** Id no fornecedor da mensagem respondida, se for resposta. */
      readonly quotedMessageId: string | null;
      /** A cópia chegou depois de um `message_undecryptable` com o mesmo id. */
      readonly recovered: boolean;
      /** Veio do histórico (`messages.set`), não da conversa ao vivo. */
      readonly history: boolean;
      /** Quem a mensagem menciona (`contextInfo.mentionedJid`), por telefone ou LID. */
      readonly mentions: readonly InboundParty[];
    })
  | (MessageRef & {
      readonly kind: 'message_undecryptable';
      readonly sender: InboundParty | null;
      readonly timestamp: string | null;
    })
  | (MessageRef & { readonly kind: 'message_status'; readonly status: 'delivered' | 'read' })
  | (MessageRef & {
      readonly kind: 'message_edited';
      readonly sender: InboundParty | null;
      readonly timestamp: string | null;
      readonly content: InboundContent;
    })
  | (MessageRef & { readonly kind: 'message_deleted' })
  | {
      readonly kind: 'connected';
      /** Número conectado (do `wuid`), em E.164. */
      readonly phone: string | null;
      /**
       * LID do próprio número (`...@lid`), se o evento trouxer. A doc não mostra o campo:
       * ASSUMIDO em `wuid` com `@lid`, `lid`, `wuidLid` ou `ownerLid` (a confirmar no F8-14).
       */
      readonly lid: string | null;
    }
  | {
      readonly kind: 'disconnected';
      readonly reason: DisconnectReason;
      /** Código cru do fornecedor, só para confirmar o mapeamento (não é conteúdo). */
      readonly code: number | null;
    }
  | { readonly kind: 'contacts'; readonly contacts: readonly InboundParty[] }
  | {
      readonly kind: 'group_participants';
      readonly group: InboundParty;
      readonly action: 'add' | 'remove' | 'promote' | 'demote';
      readonly participants: readonly InboundParty[];
      readonly author: InboundParty | null;
    };

type Json = Record<string, unknown>;

/**
 * Lê o corpo inteiro de um webhook (envelope §3) e devolve zero ou mais eventos neutros. Evento
 * desconhecido, malformado ou sem tradução (ex.: `call`, D-119) devolve lista vazia.
 */
export function readInboundEvents(payload: unknown): InboundEvent[] {
  if (!isRecord(payload)) return [];
  const { event, data } = payload;
  const fallbackTime = isoOrNull(payload.date_time);
  switch (event) {
    case 'messages.upsert': {
      const message = readMessage(data, fallbackTime, false);
      return message ? [message] : [];
    }
    case 'messages.set':
      return Array.isArray(data)
        ? data.flatMap((item) => {
            const message = readMessage(item, null, true);
            return message ? [message] : [];
          })
        : [];
    case 'messages.undecryptable':
      return listOf(readUndecryptable(data, fallbackTime));
    case 'messages.update':
      return listOf(readStatus(data));
    case 'messages.edited':
      return listOf(readEdited(data, fallbackTime));
    case 'messages.delete':
      return listOf(readDeleted(data));
    case 'connection.update':
      return listOf(readConnection(data));
    case 'contacts.upsert':
      return listOf(readContacts(data));
    case 'group-participants.update':
      return listOf(readGroupParticipants(data));
    default:
      return [];
  }
}

function listOf(event: InboundEvent | null): InboundEvent[] {
  return event ? [event] : [];
}

// ---------------------------------------------------------------------------------------------
// Mensagens

function readMessage(data: unknown, fallbackTime: string | null, history: boolean) {
  if (!isRecord(data)) return null;
  const ref = readKey(data);
  if (!ref) return null;
  const message = unwrap(data.message);
  const content = message ? readContent(message) : { type: 'unsupported' as const };
  const context = contextOf(data, message);
  return {
    kind: 'message',
    ...ref.base,
    sender: ref.sender,
    timestamp: timestampOf(data.messageTimestamp) ?? fallbackTime,
    content,
    quotedMessageId: context ? stringOrNull(context.stanzaId) : null,
    recovered: data.recovered === true,
    history,
    mentions: mentionsOf(context),
  } satisfies InboundEvent;
}

function readUndecryptable(data: unknown, fallbackTime: string | null): InboundEvent | null {
  if (!isRecord(data)) return null;
  const ref = readKey(data);
  if (!ref) return null;
  return {
    kind: 'message_undecryptable',
    ...ref.base,
    sender: ref.sender,
    timestamp: timestampOf(data.messageTimestamp) ?? fallbackTime,
  };
}

function readStatus(data: unknown): InboundEvent | null {
  if (!isRecord(data)) return null;
  // `keyId` é o `key.id` do upsert; `messageId` é "ID interno" (§4.4): `keyId` primeiro.
  const messageId = nonEmpty(data.keyId) ?? nonEmpty(data.messageId);
  const chat = partyOf(data.remoteJid, [data.remoteJidAlt, data.remoteLid], null);
  if (!messageId || !chat) return null;
  let status: 'delivered' | 'read';
  if (data.status === 'DELIVERY_ACK') status = 'delivered';
  else if (data.status === 'READ' || data.status === 'PLAYED') status = 'read';
  else return null;
  // Em produção o corpo vem sem `fromMe`, ao contrário da doc (§4.4). Só o `false` explícito é de
  // mensagem recebida; sem o campo, quem decide é o envio registrado com este id.
  return { kind: 'message_status', messageId, chat, fromMe: data.fromMe !== false, status };
}

function readEdited(data: unknown, fallbackTime: string | null): InboundEvent | null {
  if (!isRecord(data)) return null;
  const ref = readKey(data);
  if (!ref) return null;
  const edited = unwrap(data.editedMessage);
  // Algumas versões do core aninham o conteúdo novo num `protocolMessage`.
  const nested = edited && isRecord(edited.protocolMessage) ? edited.protocolMessage : null;
  const message = nested ? unwrap(nested.editedMessage) : edited;
  return {
    kind: 'message_edited',
    ...ref.base,
    sender: ref.sender,
    timestamp: timestampOf(data.messageTimestamp) ?? fallbackTime,
    content: message ? readContent(message) : { type: 'unsupported' },
  };
}

function readDeleted(data: unknown): InboundEvent | null {
  if (!isRecord(data)) return null;
  const messageId = nonEmpty(data.id);
  const chat = partyOf(data.remoteJid, [data.remoteJidAlt, data.remoteLid], null);
  if (!messageId || !chat) return null;
  return { kind: 'message_deleted', messageId, chat, fromMe: data.fromMe === true };
}

/** `key` da mensagem + chat e autor, com o LID e o telefone juntos quando o corpo traz os dois. */
function readKey(data: Json): { base: MessageRef; sender: InboundParty | null } | null {
  const key = data.key;
  if (!isRecord(key)) return null;
  const messageId = nonEmpty(key.id);
  if (!messageId || typeof key.remoteJid !== 'string') return null;
  // Status do WhatsApp ("stories") não é conversa.
  if (key.remoteJid === 'status@broadcast') return null;
  const fromMe = key.fromMe === true;
  const pushName = nonEmpty(data.pushName);
  const remoteKind = kindOf(key.remoteJid);

  const chat = partyOf(
    key.remoteJid,
    [key.remoteJidAlt, key.remoteLid, data.remoteLid, key.senderPn, key.senderLid],
    // Em conversa individual recebida, o `pushName` é do contato; enviada, é da própria conta.
    remoteKind === 'user' && !fromMe ? pushName : null,
  );
  if (!chat) return null;

  let sender: InboundParty | null = null;
  if (remoteKind === 'group' && typeof key.participant === 'string') {
    sender = partyOf(
      key.participant,
      [key.participantAlt, key.participantPn, key.participantLid],
      fromMe ? null : pushName,
    );
  }
  return { base: { messageId, chat, fromMe }, sender };
}

/** Tira os invólucros de mensagem temporária e de visualização única. */
function unwrap(value: unknown): Json | null {
  let current = value;
  for (let depth = 0; depth < 4 && isRecord(current); depth++) {
    const inner = [
      'ephemeralMessage',
      'viewOnceMessage',
      'viewOnceMessageV2',
      'documentWithCaptionMessage',
    ]
      .map((name) => (current as Json)[name])
      .find((wrapper) => isRecord(wrapper) && isRecord(wrapper.message)) as Json | undefined;
    if (!inner) return current;
    current = inner.message;
  }
  return isRecord(current) ? current : null;
}

function readContent(message: Json): InboundContent {
  if (typeof message.conversation === 'string') return { type: 'text', text: message.conversation };
  const extended = message.extendedTextMessage;
  if (isRecord(extended) && typeof extended.text === 'string') {
    return { type: 'text', text: extended.text };
  }

  const media: Array<[string, InboundMediaType]> = [
    ['imageMessage', 'image'],
    ['videoMessage', 'video'],
    ['audioMessage', 'audio'],
    ['documentMessage', 'document'],
    ['stickerMessage', 'sticker'],
  ];
  for (const [field, type] of media) {
    const value = message[field];
    if (!isRecord(value)) continue;
    return {
      type,
      mimeType: nonEmpty(value.mimetype),
      caption: nonEmpty(value.caption),
      filename: type === 'document' ? (nonEmpty(value.fileName) ?? nonEmpty(value.title)) : null,
      seconds: typeof value.seconds === 'number' && value.seconds >= 0 ? value.seconds : null,
      voice: type === 'audio' && value.ptt === true,
    };
  }

  const location = message.locationMessage;
  if (
    isRecord(location) &&
    typeof location.degreesLatitude === 'number' &&
    typeof location.degreesLongitude === 'number'
  ) {
    return {
      type: 'location',
      latitude: location.degreesLatitude,
      longitude: location.degreesLongitude,
      name: nonEmpty(location.name),
      address: nonEmpty(location.address),
    };
  }

  const contact = message.contactMessage;
  if (isRecord(contact)) {
    return {
      type: 'contact',
      name: nonEmpty(contact.displayName) ?? '',
      phone: phoneFromVcard(contact.vcard),
    };
  }

  const reaction = message.reactionMessage;
  if (isRecord(reaction) && isRecord(reaction.key)) {
    const target = nonEmpty(reaction.key.id);
    if (target) {
      return {
        type: 'reaction',
        targetMessageId: target,
        emoji: typeof reaction.text === 'string' ? reaction.text : '',
      };
    }
  }

  const list = message.listResponseMessage;
  if (isRecord(list)) {
    const reply = isRecord(list.singleSelectReply) ? list.singleSelectReply : null;
    const id = reply ? nonEmpty(reply.selectedRowId) : null;
    if (id) return { type: 'list_reply', id, title: nonEmpty(list.title) };
  }

  const buttons = message.buttonsResponseMessage;
  if (isRecord(buttons)) {
    const id = nonEmpty(buttons.selectedButtonId);
    if (id) return { type: 'button_reply', id, title: nonEmpty(buttons.selectedDisplayText) };
  }
  const template = message.templateButtonReplyMessage;
  if (isRecord(template)) {
    const id = nonEmpty(template.selectedId);
    if (id) return { type: 'button_reply', id, title: nonEmpty(template.selectedDisplayText) };
  }

  return { type: 'unsupported' };
}

/** `contextInfo` fica em `data` pela doc (§4.1) e dentro do tipo da mensagem no Baileys. */
function contextOf(data: Json, message: Json | null): Json | null {
  if (isRecord(data.contextInfo)) return data.contextInfo;
  if (!message) return null;
  for (const value of Object.values(message)) {
    if (isRecord(value) && isRecord(value.contextInfo)) return value.contextInfo;
  }
  return null;
}

/** `mentionedJid` (lista de JIDs de telefone ou `@lid`), sem repetidos e sem o que não é pessoa. */
function mentionsOf(context: Json | null): InboundParty[] {
  const list = context?.mentionedJid;
  if (!Array.isArray(list)) return [];
  const seen = new Set<string>();
  const parties: InboundParty[] = [];
  for (const jid of list.slice(0, 256)) {
    const party = partyOf(jid, [], null);
    if (party?.kind !== 'user' || seen.has(party.address)) continue;
    seen.add(party.address);
    parties.push(party);
  }
  return parties;
}

/** `waid=5511...` do vCard do contato compartilhado. */
function phoneFromVcard(vcard: unknown): string | null {
  if (typeof vcard !== 'string') return null;
  const match = /waid=(\d{8,15})/.exec(vcard);
  if (!match) return null;
  const phone = `+${match[1]}`;
  return isE164(phone) ? phone : null;
}

// ---------------------------------------------------------------------------------------------
// Conexão, contatos e grupos

function readConnection(data: unknown): InboundEvent | null {
  if (!isRecord(data)) return null;
  if (data.state === 'open') {
    return { kind: 'connected', phone: phoneOfJid(data.wuid), lid: ownLidOf(data) };
  }
  if (data.state === 'close') {
    const code = typeof data.statusReason === 'number' ? data.statusReason : null;
    return {
      kind: 'disconnected',
      reason: (code !== null && CONFIRMED_DISCONNECT_CODES[code]) || 'unknown',
      code,
    };
  }
  return null;
}

/** LID do próprio número no `connection.update` (campos ASSUMIDOS: a doc não mostra nenhum). */
function ownLidOf(data: Json): string | null {
  for (const value of [data.wuid, data.lid, data.wuidLid, data.ownerLid]) {
    if (typeof value === 'string' && jidKind(value) === 'lid') {
      const lid = normalizeLid(value);
      if (lid) return lid;
    }
  }
  return null;
}

function readContacts(data: unknown): InboundEvent | null {
  if (!Array.isArray(data)) return null;
  const contacts = data.flatMap((item) => {
    if (!isRecord(item)) return [];
    const party = partyOf(
      item.remoteJid,
      [item.remoteLid, item.remoteJidAlt],
      nonEmpty(item.pushName),
    );
    return party ? [party] : [];
  });
  return contacts.length > 0 ? { kind: 'contacts', contacts } : null;
}

function readGroupParticipants(data: unknown): InboundEvent | null {
  if (!isRecord(data)) return null;
  const group = partyOf(data.id, [], null);
  const action = data.action;
  if (group?.kind !== 'group') return null;
  if (action !== 'add' && action !== 'remove' && action !== 'promote' && action !== 'demote') {
    return null;
  }
  const participants = Array.isArray(data.participants)
    ? data.participants.flatMap((item) => {
        // Formato novo: `{ id: <lid>, phoneNumber: <jid> }`; antigo: o JID direto.
        const party = isRecord(item)
          ? partyOf(item.id, [item.phoneNumber, item.lid, item.jid], null)
          : partyOf(item, [], null);
        return party ? [party] : [];
      })
    : [];
  return {
    kind: 'group_participants',
    group,
    action,
    participants,
    author: partyOf(data.author, [data.authorPn, data.authorPhone], null),
  };
}

// ---------------------------------------------------------------------------------------------
// JID

type JidKind = 'phone' | 'lid' | 'group' | 'other';

function jidKind(jid: string): JidKind {
  if (jid.endsWith('@s.whatsapp.net') || jid.endsWith('@c.us')) return 'phone';
  if (jid.endsWith('@lid')) return 'lid';
  if (jid.endsWith('@g.us')) return 'group';
  return 'other';
}

function kindOf(jid: string): InboundParty['kind'] {
  const kind = jidKind(jid);
  if (kind === 'group') return 'group';
  return kind === 'other' ? 'other' : 'user';
}

/** E.164 de um JID de telefone (`5511...@s.whatsapp.net`, com ou sem `:device`). */
function phoneOfJid(value: unknown): string | null {
  if (typeof value !== 'string' || jidKind(value) !== 'phone') return null;
  const digits = value.slice(0, value.indexOf('@')).split(':')[0] ?? '';
  const phone = `+${digits}`;
  return /^\d+$/.test(digits) && isE164(phone) ? phone : null;
}

/** LID sem o sufixo de aparelho (`123:4@lid` → `123@lid`). */
function normalizeLid(value: string): string | null {
  const user = value.slice(0, value.indexOf('@')).split(':')[0] ?? '';
  return /^\d{1,32}$/.test(user) ? `${user}@lid` : null;
}

/**
 * Junta o JID principal com os alternativos que o corpo trouxer: telefone e LID do mesmo
 * contato viram uma parte só. `null` se o principal não for um JID utilizável.
 */
function partyOf(
  primary: unknown,
  alternates: unknown[],
  name: string | null,
): InboundParty | null {
  if (typeof primary !== 'string' || primary.length > 256 || !primary.includes('@')) return null;
  const kind = jidKind(primary);
  if (kind === 'group' || kind === 'other') {
    return { address: primary, kind: kindOf(primary), phone: null, lid: null, name };
  }
  let phone: string | null = null;
  let lid: string | null = null;
  for (const candidate of [primary, ...alternates]) {
    if (typeof candidate !== 'string' || candidate === '') continue;
    const candidateKind = jidKind(candidate);
    if (candidateKind === 'phone') phone ??= phoneOfJid(candidate);
    else if (candidateKind === 'lid') lid ??= normalizeLid(candidate);
  }
  if (!phone && !lid) return null;
  // Para responder, o telefone é o endereço mais estável; sem ele, o LID (§5).
  const address = phone ? `${phone.slice(1)}@s.whatsapp.net` : (lid as string);
  return { address, kind: 'user', phone, lid, name };
}

/**
 * Parte (contato ou grupo) a partir de um JID e dos alternativos, como nos eventos. Para quem
 * lê outras respostas do fornecedor dentro do pacote (grupos, F8-06); nunca sai do pacote como
 * JID: o `address` é opaco para o resto do monorepo.
 */
export function partyFromJid(
  primary: unknown,
  alternates: unknown[],
  name: string | null,
): InboundParty | null {
  return partyOf(primary, alternates, name);
}

/** Contato de um telefone E.164, igual ao que os eventos trazem. `null` se o número é inválido. */
export function partyFromPhone(phone: string): InboundParty | null {
  return isE164(phone) ? partyOf(`${phone.slice(1)}@s.whatsapp.net`, [], null) : null;
}

/**
 * O que um `messages.update` trouxe, para o log quando ele não vira evento: o nome do status e
 * se o corpo tem id e `fromMe`. Nunca id, telefone, JID ou conteúdo.
 */
export function describeStatusUpdate(payload: unknown): string | null {
  if (!isRecord(payload) || payload.event !== 'messages.update') return null;
  const { data } = payload;
  if (!isRecord(data)) return Array.isArray(data) ? 'data=list' : 'data=missing';
  const status =
    typeof data.status === 'number' ||
    (typeof data.status === 'string' && /^[A-Z_]{1,24}$/.test(data.status))
      ? String(data.status)
      : typeof data.status;
  const flag = (value: unknown) => (value === undefined ? 'missing' : typeof value);
  const from = typeof data.fromMe === 'boolean' ? String(data.fromMe) : flag(data.fromMe);
  const jid = typeof data.remoteJid === 'string' ? jidKind(data.remoteJid) : flag(data.remoteJid);
  return `status=${status} from_me=${from} key_id=${flag(data.keyId)} message_id=${flag(data.messageId)} jid=${jid}`;
}

// ---------------------------------------------------------------------------------------------

function timestampOf(value: unknown): string | null {
  const seconds = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value;
  if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds <= 0) return null;
  const date = new Date(seconds * 1000);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function isoOrNull(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function nonEmpty(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null;
}

function stringOrNull(value: unknown): string | null {
  return nonEmpty(value);
}

function isRecord(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
