// Mídia de saída por `base64` ou `media_id` (F3-07, D-23): no envio, vira uma URL assinada do
// Zapet, que o fornecedor (ou o sandbox) baixa. `url` segue direto, sem passar por aqui.
//
// A leitura do corpo (`parseMediaRequest`) é síncrona e só valida o formato; a resolução
// (`resolveOutgoingMedia`) roda depois da idempotência e do rate limit, para repetição e
// duplicata não subirem o arquivo de novo. O conteúdo nunca vai para mensagem de erro (D-40).
import type { MediaType } from '@zapet/contracts';
import type { Db } from '@zapet/db';
import type { MediaSource, OutgoingContent } from '@zapet/provider';
import { ApiError } from '../errors.js';
import { fromPublicId } from '../ids.js';
import type { ApiKeyAuth } from '../keys/middleware.js';
import type { MediaConfig } from './config.js';
import { maxBytesFor } from './limits.js';
import { mediaUnavailable, signRow, storeUpload, tooLarge } from './service.js';
import { findMedia, rowSize } from './store.js';

export type MediaRequest =
  | { readonly kind: 'media_id'; readonly id: string }
  | { readonly kind: 'base64'; readonly data: string; readonly mimeType: string };

const MEDIA_ID_RE = /^med_[A-Za-z0-9]+$/;
const DATA_URL_RE = /^data:([^;,]{3,255})(?:;[^;,]*)*;base64,/i;
const MIME_RE = /^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+(?:\s*;.*)?$/i;
const BASE64_RE = /^[A-Za-z0-9+/]*={0,2}$/;

/** Origens aceitas numa mídia de saída (exatamente uma). */
export const MEDIA_SOURCES = ['url', 'base64', 'media_id'] as const;

/**
 * Lê `base64`/`media_id` de uma mídia do corpo. `null` quando a origem é `url`. Quem chama já
 * conferiu que há exatamente uma origem.
 */
export function parseMediaRequest(
  obj: Record<string, unknown>,
  field: MediaType,
): MediaRequest | null {
  if (obj.media_id !== undefined) {
    if (typeof obj.media_id !== 'string' || !MEDIA_ID_RE.test(obj.media_id)) {
      throw invalid(
        `\`${field}.media_id\` precisa ser o id de uma mídia (\`med_...\`).`,
        'Use o `id` devolvido por POST /v1/media ou o `media_id` de um evento recebido.',
      );
    }
    return { kind: 'media_id', id: obj.media_id };
  }
  if (obj.base64 !== undefined) {
    if (typeof obj.base64 !== 'string' || obj.base64.length === 0) {
      throw invalid(`\`${field}.base64\` precisa ser o arquivo em Base64.`);
    }
    let data = obj.base64;
    let mimeType: string | null = null;
    const dataUrl = DATA_URL_RE.exec(data);
    if (dataUrl) {
      mimeType = dataUrl[1] ?? null;
      data = data.slice(dataUrl[0].length);
    }
    if (obj.mime_type !== undefined) {
      if (typeof obj.mime_type !== 'string' || !MIME_RE.test(obj.mime_type)) {
        throw invalid(
          `\`${field}.mime_type\` precisa ser um tipo de arquivo (ex.: \`image/png\`).`,
        );
      }
      mimeType = obj.mime_type;
    }
    if (mimeType === null || !MIME_RE.test(mimeType)) {
      throw invalid(
        `\`${field}.base64\` precisa dizer o tipo do arquivo.`,
        `Mande uma data URL (\`data:image/png;base64,...\`) ou \`${field}.mime_type\`.`,
      );
    }
    data = data.replace(/\s+/g, '');
    if (data.length === 0 || data.length % 4 === 1 || !BASE64_RE.test(data)) {
      throw invalid(`\`${field}.base64\` não é Base64 válido.`);
    }
    // Conferência barata antes de decodificar: Base64 tem 4 caracteres a cada 3 bytes.
    if (Math.floor((data.length * 3) / 4) - padding(data) > maxBytesFor(field)) {
      throw tooLarge(field, `${field}.base64`);
    }
    return { kind: 'base64', data, mimeType };
  }
  return null;
}

export interface ResolveContext {
  /** `null` quando o R2 ou o segredo das URLs não está configurado. */
  readonly config: MediaConfig | null;
  readonly db: Db;
  readonly auth: ApiKeyAuth;
  /** Origem das URLs assinadas. */
  readonly baseUrl: string;
  readonly now?: number;
}

/** Troca a origem `base64`/`media_id` por uma URL assinada. Sem pedido, devolve o conteúdo igual. */
export async function resolveOutgoingMedia(
  ctx: ResolveContext,
  content: OutgoingContent,
  request: MediaRequest | null,
): Promise<OutgoingContent> {
  if (request === null || !('media' in content)) return content;
  const field = content.type as MediaType;
  if (!ctx.config) throw mediaUnavailable(field);
  const config = ctx.config;
  const now = ctx.now ?? Date.now();

  let row: Awaited<ReturnType<typeof findMedia>>;
  if (request.kind === 'media_id') {
    const id = fromPublicId('med', request.id);
    row = id ? await findMedia(ctx.db, ctx.auth, id) : null;
    if (!row) {
      throw new ApiError('not_found', {
        detail: `A mídia ${request.id} não existe, já expirou ou é de outro projeto ou modo.`,
        hint: 'Upload fica 24 h. Suba de novo em POST /v1/media ou mande `url` ou `base64`.',
      });
    }
    const size = rowSize(row);
    if (size !== null && size > maxBytesFor(field)) throw tooLarge(field, `${field}.media_id`);
  } else {
    const bytes = decodeBase64(request.data);
    if (bytes.byteLength === 0) throw invalid(`\`${field}.base64\` está vazio.`);
    if (bytes.byteLength > maxBytesFor(field)) throw tooLarge(field, `${field}.base64`);
    row = await storeUpload(
      config,
      ctx.db,
      ctx.auth,
      {
        kind: field,
        mimeType: request.mimeType,
        filename: content.type === 'document' ? content.filename : null,
        sizeBytes: bytes.byteLength,
        body: bytes,
      },
      now,
    );
  }

  const signed = await signRow(config, ctx.baseUrl, row, now);
  const media: MediaSource = {
    url: signed.url,
    ...(row.mime_type !== null && { mimeType: row.mime_type }),
  };
  return { ...content, media } as OutgoingContent;
}

/** Decodifica em blocos (o `atob` de uma vez só dobraria a memória de um arquivo grande). */
function decodeBase64(data: string): Uint8Array {
  const out = new Uint8Array(Math.floor((data.length * 3) / 4) - padding(data));
  const CHUNK = 4 * 16 * 1024;
  let offset = 0;
  for (let i = 0; i < data.length; i += CHUNK) {
    const binary = atob(data.slice(i, i + CHUNK));
    for (let j = 0; j < binary.length; j++) out[offset + j] = binary.charCodeAt(j);
    offset += binary.length;
  }
  return out.subarray(0, offset);
}

function padding(data: string): number {
  return data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0;
}

function invalid(detail: string, hint?: string): ApiError {
  return new ApiError('validation_failed', { detail, ...(hint !== undefined && { hint }) });
}
