// Configuração da mídia (F3-07): o R2 `MEDIA_BUCKET` e o segredo das URLs assinadas. Sem os dois,
// `/v1/media` responde 404 (como as outras rotas sem configuração) e o envio por `base64` ou
// `media_id` responde `422` dizendo que não está disponível; `url` segue funcionando.
import type { Env } from '../env.js';
import { MIN_SECRET_LENGTH } from './signing.js';

/** O pedaço do R2 que a mídia usa (em teste, um fake em memória). */
export interface MediaBucket {
  put(
    key: string,
    value: ReadableStream | ArrayBuffer | ArrayBufferView | Blob,
    options?: {
      httpMetadata?: { contentType?: string };
      customMetadata?: Record<string, string>;
    },
  ): Promise<unknown>;
  get(key: string): Promise<MediaObject | null>;
  head(key: string): Promise<{ readonly size: number } | null>;
  delete(keys: string | string[]): Promise<void>;
}

export interface MediaObject {
  readonly body: ReadableStream;
  readonly size: number;
  readonly httpMetadata?: { contentType?: string } | undefined;
  readonly customMetadata?: Record<string, string> | undefined;
}

export interface MediaConfig {
  readonly bucket: MediaBucket;
  readonly secret: string;
  /** Origem das URLs assinadas; `null` usa a origem da requisição. */
  readonly baseUrl: string | null;
}

export function mediaConfigFromEnv(env: Env | undefined): MediaConfig | null {
  const bucket = env?.MEDIA_BUCKET;
  const secret = env?.MEDIA_URL_SECRET;
  if (!bucket || !secret || secret.length < MIN_SECRET_LENGTH) return null;
  const base = env.MEDIA_BASE_URL?.trim();
  return {
    bucket: bucket as unknown as MediaBucket,
    secret,
    baseUrl: base ? base.replace(/\/+$/, '') : null,
  };
}

/** Base das URLs: a configurada ou a origem de quem chamou (ex.: `https://api.zapet.dev`). */
export function baseUrlFor(config: MediaConfig, requestUrl: string): string {
  return config.baseUrl ?? new URL(requestUrl).origin;
}
