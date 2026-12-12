// Validações que toda implementação faz antes de chamar o fornecedor.
import { ProviderError } from './errors.js';
import {
  type InstanceOptions,
  MAX_MESSAGES_PER_READ,
  MAX_NUMBERS_PER_CHECK,
  MAX_PRESENCE_MS,
  MAX_REJECT_CALL_MESSAGE,
  type MessageKey,
  MIN_PRESENCE_MS,
  type OutgoingMessage,
  type Presence,
  type Recipient,
} from './types.js';

const E164 = /^\+[1-9]\d{7,14}$/;

/** `true` se o número está em E.164 (`+` e 8 a 15 dígitos, sem zero inicial). */
export function isE164(phone: string): boolean {
  return E164.test(phone);
}

export function assertRecipient(to: Recipient): void {
  if ('phone' in to) {
    if (!isE164(to.phone)) {
      throw new ProviderError('invalid_phone', 'Destinatário fora do formato E.164.');
    }
    return;
  }
  if (to.address.trim() === '') {
    throw new ProviderError('validation_failed', 'Endereço de chat vazio.');
  }
}

/** Valida destino e forma do conteúdo. Nunca copia o conteúdo para a mensagem de erro. */
export function assertOutgoingMessage(message: OutgoingMessage): void {
  assertRecipient(message.to);
  const content = message.content;
  switch (content.type) {
    case 'text':
      if (content.text.trim() === '') {
        throw new ProviderError('validation_failed', 'Texto vazio.');
      }
      return;
    case 'image':
    case 'video':
    case 'audio':
    case 'sticker':
      assertMediaUrl(content.media.url);
      return;
    case 'document':
      assertMediaUrl(content.media.url);
      if (content.filename.trim() === '') {
        throw new ProviderError('validation_failed', 'Documento sem nome de arquivo.');
      }
      return;
    case 'location':
      if (
        !Number.isFinite(content.latitude) ||
        !Number.isFinite(content.longitude) ||
        Math.abs(content.latitude) > 90 ||
        Math.abs(content.longitude) > 180
      ) {
        throw new ProviderError('validation_failed', 'Coordenadas fora do intervalo.');
      }
      return;
    case 'contact':
      if (!isE164(content.phone)) {
        throw new ProviderError('invalid_phone', 'Telefone do contato fora do formato E.164.');
      }
      return;
    case 'reaction':
      if (content.messageId.trim() === '') {
        throw new ProviderError('validation_failed', 'Reação sem mensagem de destino.');
      }
      return;
  }
}

/** Chave de mensagem existente (F3-11). */
export function assertMessageKey(message: MessageKey): void {
  assertRecipient(message.chat);
  if (message.sender !== undefined) assertRecipient(message.sender);
  if (message.providerMessageId.trim() === '') {
    throw new ProviderError('validation_failed', 'Mensagem sem id no fornecedor.');
  }
}

/** Texto novo de uma edição. Nunca copia o texto para o erro (D-40). */
export function assertEditText(text: string): void {
  if (text.trim() === '') throw new ProviderError('validation_failed', 'Texto vazio.');
}

/** Apagar para todos a mensagem de outro só vale em grupo, com quem mandou. */
export function assertDeletable(message: MessageKey): void {
  assertMessageKey(message);
  if (!message.fromMe && message.sender === undefined) {
    throw new ProviderError(
      'validation_failed',
      'Mensagem recebida só é apagada para todos em grupo, com o remetente.',
    );
  }
}

export function assertReadable(messages: readonly MessageKey[]): void {
  if (messages.length === 0 || messages.length > MAX_MESSAGES_PER_READ) {
    throw new ProviderError('validation_failed', 'Quantidade de mensagens fora do limite.');
  }
  for (const message of messages) assertMessageKey(message);
}

export function assertPresence(presence: Presence): void {
  if (presence.kind !== 'typing' && presence.kind !== 'recording') {
    throw new ProviderError('validation_failed', 'Presença desconhecida.');
  }
  if (
    !Number.isInteger(presence.durationMs) ||
    presence.durationMs < MIN_PRESENCE_MS ||
    presence.durationMs > MAX_PRESENCE_MS
  ) {
    throw new ProviderError('validation_failed', 'Duração da presença fora do limite.');
  }
}

export function assertPhones(phones: readonly string[]): void {
  if (phones.length === 0 || phones.length > MAX_NUMBERS_PER_CHECK) {
    throw new ProviderError('validation_failed', 'Quantidade de números fora do limite.');
  }
  for (const phone of phones) {
    if (!isE164(phone)) throw new ProviderError('invalid_phone', 'Número fora do formato E.164.');
  }
}

export function assertOptions(options: Partial<InstanceOptions>): void {
  const message = options.rejectCallMessage;
  if (
    message !== undefined &&
    message !== null &&
    (message.trim() === '' || message.length > MAX_REJECT_CALL_MESSAGE)
  ) {
    throw new ProviderError('validation_failed', 'Mensagem de ligação recusada fora do limite.');
  }
}

// Sem `URL` de propósito: o pacote compila só com a lib ES2023 (roda em Worker e em Node).
const HTTPS_URL = /^https:\/\/[^\s/?#@]+(?:[/?#]\S*)?$/i;

function assertMediaUrl(url: string): void {
  if (!HTTPS_URL.test(url)) {
    throw new ProviderError('validation_failed', 'URL de mídia inválida: precisa ser https.');
  }
}
