// Corpo do envio (D-22, schema `MessageSendRequest`): `to` e exatamente uma chave de tipo. A
// chave presente define o tipo, como na Cloud API da Meta. Aqui o corpo público (snake_case,
// D-17) vira o `OutgoingContent` da interface `Provider`.
//
// Mensagens de erro nunca copiam o conteúdo (D-40): só dizem qual campo está errado.
import type { MediaType, MessageType } from '@zapet/contracts';
import type { MediaSource, OutgoingContent } from '@zapet/provider';
import { ApiError } from '../errors.js';
import { MEDIA_SOURCES, type MediaRequest, parseMediaRequest } from '../media/outgoing.js';
import { normalizePhone } from './recipient.js';

/** Tipos liberados nesta versão (D-22 menos `buttons`, `list` e `poll`, D-120). */
export const MESSAGE_TYPES = [
  'text',
  'image',
  'video',
  'audio',
  'document',
  'sticker',
  'location',
  'contact',
  'reaction',
] as const satisfies readonly MessageType[];

/** Tipos da D-22 que só abrem depois da confirmação no tenant interno (D-120). */
export const LOCKED_TYPES = ['buttons', 'list', 'poll'] as const;

export const MAX_TEXT_LENGTH = 4_096;
export const MAX_CAPTION_LENGTH = 1_024;
export const MAX_URL_LENGTH = 2_048;
export const MAX_NAME_LENGTH = 255;
export const MAX_EMOJI_LENGTH = 32;

const HTTPS_URL_RE = /^https:\/\/[^\s/?#@]+(?:[/?#]\S*)?$/i;
const MESSAGE_ID_RE = /^msg_[A-Za-z0-9]+$/;
const TYPES_LIST = MESSAGE_TYPES.map((t) => `\`${t}\``).join(', ');

/**
 * Conteúdo pronto para o provider; `reaction` ainda leva o `msg_...` público. Mídia por `base64`
 * ou `media_id` (F3-07) vem em `media`, com `content.media.url` vazio até a resolução, que acontece
 * depois da idempotência (`resolveOutgoingMedia`).
 */
export interface ParsedMessage {
  readonly type: MessageType;
  readonly to: unknown;
  readonly content: OutgoingContent;
  readonly media: MediaRequest | null;
}

const MEDIA_MESSAGE_TYPES: readonly MessageType[] = [
  'image',
  'video',
  'audio',
  'document',
  'sticker',
];

/** Lê o corpo do envio. Corpo malformado: `400 invalid_request`; campos: `422`. */
export function parseSendBody(body: Record<string, unknown>): ParsedMessage {
  const locked = LOCKED_TYPES.find((t) => t in body);
  if (locked !== undefined) {
    throw invalid(
      `O tipo \`${locked}\` ainda não está liberado.`,
      `Por enquanto, use um destes: ${TYPES_LIST}.`,
    );
  }
  const present = MESSAGE_TYPES.filter((t) => body[t] !== undefined);
  if (present.length === 0) {
    throw invalid(
      'O corpo não tem nenhuma chave de tipo de mensagem.',
      `Mande \`to\` e uma destas chaves: ${TYPES_LIST}. Ex.: {"to": "11 99999-9999", "text": "Olá"}.`,
    );
  }
  if (present.length > 1) {
    throw invalid(
      `O corpo tem mais de uma chave de tipo (${present.join(', ')}).`,
      'Mande exatamente uma chave de tipo por mensagem.',
    );
  }
  const type = present[0] as MessageType;
  if (body.type !== undefined && body.type !== type) {
    throw invalid(
      `\`type\` diz uma coisa e a chave presente é \`${type}\`.`,
      `Omita \`type\` ou mande \`"type": "${type}"\`.`,
    );
  }
  const content = contentOf(type, body[type]);
  const media = MEDIA_MESSAGE_TYPES.includes(type)
    ? parseMediaRequest(body[type] as Record<string, unknown>, type as MediaType)
    : null;
  return { type, to: body.to, content, media };
}

function contentOf(type: MessageType, raw: unknown): OutgoingContent {
  switch (type) {
    case 'text': {
      const text = requireString(raw, 'text', MAX_TEXT_LENGTH);
      return { type, text };
    }
    case 'image':
    case 'video': {
      const obj = requireObject(raw, type);
      const caption = optionalString(obj.caption, `${type}.caption`, MAX_CAPTION_LENGTH);
      return { type, media: media(obj, type), ...(caption !== undefined && { caption }) };
    }
    case 'audio': {
      const obj = requireObject(raw, type);
      if (obj.voice !== undefined && typeof obj.voice !== 'boolean') {
        throw invalid('`audio.voice` precisa ser true ou false.');
      }
      return { type, media: media(obj, type), ...(obj.voice === true && { voice: true }) };
    }
    case 'document': {
      const obj = requireObject(raw, type);
      const filename = requireString(obj.filename, 'document.filename', MAX_NAME_LENGTH);
      const caption = optionalString(obj.caption, 'document.caption', MAX_CAPTION_LENGTH);
      return {
        type,
        media: media(obj, type),
        filename,
        ...(caption !== undefined && { caption }),
      };
    }
    case 'sticker': {
      const obj = requireObject(raw, type);
      return { type, media: media(obj, type) };
    }
    case 'location': {
      const obj = requireObject(raw, type);
      const latitude = coordinate(obj.latitude, 'location.latitude', 90);
      const longitude = coordinate(obj.longitude, 'location.longitude', 180);
      const name = optionalString(obj.name, 'location.name', MAX_NAME_LENGTH);
      const address = optionalString(obj.address, 'location.address', MAX_NAME_LENGTH);
      return {
        type,
        latitude,
        longitude,
        ...(name !== undefined && { name }),
        ...(address !== undefined && { address }),
      };
    }
    case 'contact': {
      const obj = requireObject(raw, type);
      const name = requireString(obj.name, 'contact.name', MAX_NAME_LENGTH);
      const phone = requireString(obj.phone, 'contact.phone', 64);
      return { type, name, phone: normalizePhone(phone) };
    }
    case 'reaction': {
      const obj = requireObject(raw, type);
      if (typeof obj.message_id !== 'string' || !MESSAGE_ID_RE.test(obj.message_id)) {
        throw invalid(
          '`reaction.message_id` precisa ser o id de uma mensagem (`msg_...`).',
          'Use o `id` devolvido no envio ou o `message.id` de um evento recebido.',
        );
      }
      if (typeof obj.emoji !== 'string' || [...obj.emoji].length > MAX_EMOJI_LENGTH) {
        throw invalid(
          '`reaction.emoji` precisa ser um emoji (ou "" para remover a reação).',
          'Ex.: {"reaction": {"message_id": "msg_...", "emoji": "👍"}}.',
        );
      }
      return { type, messageId: obj.message_id, emoji: obj.emoji };
    }
  }
}

function media(obj: Record<string, unknown>, field: string): MediaSource {
  const sources = MEDIA_SOURCES.filter((source) => obj[source] !== undefined);
  if (sources.length !== 1) {
    throw invalid(
      `\`${field}\` precisa de exatamente uma origem: \`url\`, \`base64\` ou \`media_id\`.`,
      `Ex.: {"${field}": {"url": "https://exemplo.com.br/arquivo"}} ou {"${field}": {"media_id": "med_..."}}.`,
    );
  }
  // `base64` e `media_id` viram URL assinada depois (`resolveOutgoingMedia`).
  if (sources[0] !== 'url') return { url: '' };
  const url = obj.url;
  if (typeof url !== 'string' || url.length > MAX_URL_LENGTH || !HTTPS_URL_RE.test(url)) {
    throw invalid(
      `\`${field}.url\` precisa ser uma URL https.`,
      `Ex.: {"${field}": {"url": "https://exemplo.com.br/arquivo"}}.`,
    );
  }
  return { url };
}

function coordinate(raw: unknown, field: string, limit: number): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw) || Math.abs(raw) > limit) {
    throw invalid(`\`${field}\` precisa ser um número entre -${limit} e ${limit}.`);
  }
  return raw;
}

function requireObject(raw: unknown, field: string): Record<string, unknown> {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw invalid(`\`${field}\` precisa ser um objeto.`);
  }
  return raw as Record<string, unknown>;
}

function requireString(raw: unknown, field: string, max: number): string {
  if (typeof raw !== 'string' || raw.trim() === '' || [...raw].length > max) {
    throw invalid(`\`${field}\` precisa ser um texto de 1 a ${max} caracteres.`);
  }
  return raw;
}

function optionalString(raw: unknown, field: string, max: number): string | undefined {
  if (raw === undefined || raw === null) return undefined;
  return requireString(raw, field, max);
}

function invalid(detail: string, hint?: string): ApiError {
  return new ApiError('validation_failed', { detail, ...(hint !== undefined && { hint }) });
}
