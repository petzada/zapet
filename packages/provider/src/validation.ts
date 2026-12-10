// Validações que toda implementação faz antes de chamar o fornecedor.
import { ProviderError } from './errors.js';
import type { OutgoingMessage, Recipient } from './types.js';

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

// Sem `URL` de propósito: o pacote compila só com a lib ES2023 (roda em Worker e em Node).
const HTTPS_URL = /^https:\/\/[^\s/?#@]+(?:[/?#]\S*)?$/i;

function assertMediaUrl(url: string): void {
  if (!HTTPS_URL.test(url)) {
    throw new ProviderError('validation_failed', 'URL de mídia inválida: precisa ser https.');
  }
}
