// Números da mídia (F3-07). Constantes no código (D-110): mudam por PR, não por configuração.
import type { MediaType } from '@zapet/contracts';

export const MB = 1024 * 1024;

/** Teto de foto, vídeo, áudio e figurinha (D-129). */
export const MAX_MEDIA_BYTES = 16 * MB;
/** Teto de documento (D-129); também o teto de corpo dos Workers pagos. */
export const MAX_DOCUMENT_BYTES = 100 * MB;
/** Folga do multipart (cabeçalhos das partes e o campo `type`) sobre o teto do arquivo. */
export const MULTIPART_OVERHEAD_BYTES = 64 * 1024;

/** Upload (`POST /v1/media` ou `base64` no envio) fica 24 h (D-23). */
export const UPLOAD_TTL_MS = 24 * 60 * 60 * 1000;
/** Validade máxima de uma URL assinada (D-93.17). Nunca passa do prazo da mídia. */
export const SIGNED_URL_TTL_MS = 24 * 60 * 60 * 1000;

/**
 * Retenção da mídia recebida, em dias, quando a instância não diz outra (D-140: 7 dias de base;
 * 30 e 90 com add-on). Desde a F8-02 vale a da instância (`instances.retention_days`); esta é a
 * base, para instância sem retenção legível.
 */
export const DEFAULT_RECEIVED_MEDIA_RETENTION_DAYS = 7;
export const DAY_MS = 24 * 60 * 60 * 1000;

export const MEDIA_TYPES = [
  'image',
  'video',
  'audio',
  'document',
  'sticker',
] as const satisfies readonly MediaType[];

export function isMediaType(value: unknown): value is MediaType {
  return typeof value === 'string' && (MEDIA_TYPES as readonly string[]).includes(value);
}

/** Maior arquivo aceito para o tipo. */
export function maxBytesFor(type: MediaType): number {
  return type === 'document' ? MAX_DOCUMENT_BYTES : MAX_MEDIA_BYTES;
}

/** Tipo pelo `Content-Type` do arquivo: `image/*`, `video/*`, `audio/*`; o resto é documento. */
export function mediaTypeFromMime(mime: string): MediaType {
  const major = mime.split('/')[0]?.trim().toLowerCase();
  if (major === 'image' || major === 'video' || major === 'audio') return major;
  return 'document';
}

/** "16 MB" para as mensagens de erro. */
export function formatLimit(bytes: number): string {
  return `${Math.round(bytes / MB)} MB`;
}
