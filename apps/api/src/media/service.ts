// O que a rota de upload e o envio dividem: guardar um arquivo como upload de 24 h e assinar a
// URL de uma mídia guardada.
import type { MediaType } from '@zapet/contracts';
import type { Db } from '@zapet/db';
import { ApiError } from '../errors.js';
import type { ApiKeyAuth } from '../keys/middleware.js';
import type { MediaConfig } from './config.js';
import { formatLimit, maxBytesFor, SIGNED_URL_TTL_MS, UPLOAD_TTL_MS } from './limits.js';
import { mediaUrl, signMediaToken } from './signing.js';
import { expiresAtMs, insertUpload, type MediaRow, UPLOAD_PREFIX } from './store.js';

export interface SignedMediaUrl {
  readonly url: string;
  /** Validade da URL (ms): 24 h ou o prazo da mídia, o que vier antes. */
  readonly expiresAt: number;
}

/** URL assinada nova para a mídia. */
export async function signRow(
  config: MediaConfig,
  base: string,
  row: MediaRow,
  now: number = Date.now(),
): Promise<SignedMediaUrl> {
  const expiresAt = Math.min(now + SIGNED_URL_TTL_MS, expiresAtMs(row));
  const token = await signMediaToken(config.secret, {
    mediaId: row.id,
    key: row.r2_key,
    expiresAt,
  });
  return { url: mediaUrl(base, token), expiresAt: Math.floor(expiresAt / 1000) * 1000 };
}

export interface StoreUploadInput {
  readonly kind: MediaType;
  readonly mimeType: string;
  readonly filename: string | null;
  readonly sizeBytes: number;
  readonly body: Blob | ArrayBuffer | ArrayBufferView;
}

/** Guarda o arquivo no R2 e grava a linha (24 h). O tamanho já foi conferido por quem chama. */
export async function storeUpload(
  config: MediaConfig,
  db: Db,
  auth: ApiKeyAuth,
  input: StoreUploadInput,
  now: number = Date.now(),
): Promise<MediaRow> {
  const id = crypto.randomUUID();
  const key = `${UPLOAD_PREFIX}${auth.tenantId}/${id}`;
  await config.bucket.put(key, input.body, {
    httpMetadata: { contentType: input.mimeType },
    customMetadata: {
      media_id: id,
      tenant_id: auth.tenantId,
      ...(input.filename !== null && { filename: input.filename }),
    },
  });
  try {
    return await insertUpload(db, auth, {
      id,
      kind: input.kind,
      key,
      mimeType: input.mimeType,
      sizeBytes: input.sizeBytes,
      filename: input.filename,
      expiresAt: new Date(now + UPLOAD_TTL_MS),
    });
  } catch (error) {
    // Sem linha, ninguém alcança nem expurga o objeto: apaga agora (melhor esforço).
    await config.bucket.delete(key).catch(() => undefined);
    throw error;
  }
}

/** `422` de arquivo grande demais para o tipo. Nunca cita o conteúdo. */
export function tooLarge(type: MediaType, field: string): ApiError {
  const limit = formatLimit(maxBytesFor(type));
  return new ApiError('validation_failed', {
    detail: `\`${field}\` passou do limite de ${limit} para ${type === 'document' ? 'documento' : 'esse tipo de mídia'}.`,
    hint: 'Até 16 MB para foto, vídeo, áudio e figurinha; até 100 MB para documento. Comprima o arquivo ou mande como `document`.',
  });
}

export function mediaUnavailable(field: string): ApiError {
  return new ApiError('validation_failed', {
    detail: `\`${field}\` com \`base64\` ou \`media_id\` não está disponível agora.`,
    hint: `Envie a mídia por URL pública https em \`${field}.url\`.`,
  });
}
