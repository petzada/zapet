// Cópia da mídia recebida para o R2 (W12): o `mediaUrl` aponta para o storage do fornecedor,
// com prazo não documentado. O ingress enfileira uma cópia por mídia e este consumidor baixa e
// grava na chave que o evento já anunciou. Falha passageira volta para a fila com espera
// crescente; depois de `max_retries`, a mensagem vai para a DLQ (wrangler.jsonc).
//
// A URL da mídia nunca vai para log nem para o Sentry (pode identificar a conversa).
import type { MediaJob } from '@zapet/contracts';
import { errorName, type Logger } from './log.js';
import type { Reporter } from './sentry.js';

/** Maior mídia aceita: 100 MB, o teto de documento (D-129). */
export const MAX_MEDIA_BYTES = 100 * 1024 * 1024;
/** Tempo máximo de um download (o consumidor tem 15 min por lote). */
export const MEDIA_FETCH_TIMEOUT_MS = 5 * 60 * 1000;
/** Espera da 1ª nova tentativa; dobra a cada tentativa até o teto. */
export const RETRY_BASE_SECONDS = 30;
export const RETRY_MAX_SECONDS = 6 * 60 * 60;

export type CopyOutcome = 'copied' | 'exists' | 'gone' | 'too_large' | 'invalid';

/** Falha que vale tentar de novo (rede, 5xx, 429, R2). */
export class RetryableMediaError extends Error {
  readonly status: number | undefined;
  constructor(message: string, status?: number) {
    super(message);
    this.name = 'RetryableMediaError';
    this.status = status;
  }
}

/** O pedaço do R2 que a cópia usa (em teste, um fake). */
export interface MediaBucket {
  head(key: string): Promise<unknown>;
  put(
    key: string,
    value: ReadableStream | ArrayBuffer,
    options?: {
      httpMetadata?: { contentType?: string };
      customMetadata?: Record<string, string>;
    },
  ): Promise<unknown>;
}

export interface MediaDeps {
  readonly fetch: typeof fetch;
  readonly logger: Logger;
  readonly reporter: Reporter;
}

export async function copyMedia(
  job: MediaJob,
  bucket: MediaBucket,
  deps: MediaDeps,
): Promise<CopyOutcome> {
  if (!isHttpsUrl(job.url)) return 'invalid';
  // Idempotente: a Queue entrega pelo menos uma vez.
  if (await bucket.head(job.key)) return 'exists';

  let response: Response;
  try {
    response = await deps.fetch(job.url, {
      redirect: 'follow',
      signal: AbortSignal.timeout(MEDIA_FETCH_TIMEOUT_MS),
    });
  } catch (error) {
    throw new RetryableMediaError(`download falhou (${errorName(error)})`);
  }

  if (response.status === 404 || response.status === 410) {
    await response.body?.cancel();
    return 'gone';
  }
  if (!response.ok) {
    await response.body?.cancel();
    if (response.status === 429 || response.status >= 500) {
      throw new RetryableMediaError('download recusado', response.status);
    }
    return 'invalid';
  }

  const declared = Number(response.headers.get('content-length') ?? Number.NaN);
  if (Number.isFinite(declared) && declared > MAX_MEDIA_BYTES) {
    await response.body?.cancel();
    return 'too_large';
  }

  const contentType =
    response.headers.get('content-type') ?? job.mime_type ?? 'application/octet-stream';
  const options = {
    httpMetadata: { contentType },
    customMetadata: { ingress_id: job.event_id, instance_ref: job.instance_ref },
  };

  // Com Content-Length, o corpo vai em stream (o R2 exige tamanho conhecido). Sem ele, lê até o
  // teto em memória.
  let value: ReadableStream | ArrayBuffer;
  if (Number.isFinite(declared) && response.body) {
    value = response.body;
  } else {
    const buffered = await readCapped(response, MAX_MEDIA_BYTES);
    if (!buffered) return 'too_large';
    value = buffered;
  }

  try {
    await bucket.put(job.key, value, options);
  } catch (error) {
    throw new RetryableMediaError(`gravação no R2 falhou (${errorName(error)})`);
  }
  return 'copied';
}

/** Só baixa de `https` com URL de tamanho razoável. */
export function isHttpsUrl(value: string): boolean {
  if (value.length > 2048) return false;
  try {
    return new URL(value).protocol === 'https:';
  } catch {
    return false;
  }
}

async function readCapped(response: Response, max: number): Promise<ArrayBuffer | null> {
  if (!response.body) return new ArrayBuffer(0);
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out.buffer;
}

/** Espera da próxima tentativa: 30 s, 60 s, 120 s... até 6 h. */
export function retryDelaySeconds(attempts: number): number {
  const exponent = Math.max(0, attempts - 1);
  return Math.min(RETRY_MAX_SECONDS, RETRY_BASE_SECONDS * 2 ** exponent);
}

/** Consumidor da fila de mídia: `ack` ou `retry` mensagem a mensagem. */
export async function handleMediaBatch(
  batch: MessageBatch<MediaJob>,
  bucket: MediaBucket,
  deps: MediaDeps,
): Promise<void> {
  for (const message of batch.messages) {
    const job = message.body;
    const context = { ingress_id: job.event_id, instance_ref: job.instance_ref };
    try {
      const outcome = await copyMedia(job, bucket, deps);
      if (outcome !== 'copied' && outcome !== 'exists') {
        deps.logger({ level: 'warn', event: `ingress_media_${outcome}`, ...context });
      }
      message.ack();
    } catch (error) {
      const status = error instanceof RetryableMediaError ? error.status : undefined;
      deps.logger({
        level: 'warn',
        event: 'ingress_media_retry',
        ...context,
        count: message.attempts,
        ...(status !== undefined && { status }),
        error_name: errorName(error),
      });
      if (!(error instanceof RetryableMediaError)) {
        deps.reporter.capture(error, {
          where: 'ingress_media_copy',
          ingressId: job.event_id,
          instanceRef: job.instance_ref,
        });
      }
      message.retry({ delaySeconds: retryDelaySeconds(message.attempts) });
    }
  }
}
