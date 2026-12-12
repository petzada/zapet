// Mídia da API pública (F3-07, D-23, D-93.17, D-129, D-140). Contrato em
// `@zapet/contracts/openapi.yaml` (`uploadMedia`, `getMedia`).
//
// - `POST /v1/media`      → multipart com `file` (e `type` opcional); guarda 24 h no R2.
// - `GET  /v1/media/:id`  → dados e URL assinada nova, enquanto a mídia estiver no prazo.
// - `GET  /media/:token`  → o arquivo, pela URL assinada (sem key, fora de `/v1`): quem baixa é o
//   fornecedor do WhatsApp ou o cliente do cliente, às vezes num navegador.
//
// A mídia é do projeto e do modo da key (outro projeto, outro modo ou vencida: `404`). Sem o R2
// ou o segredo das URLs configurados, as rotas respondem 404, como as outras sem configuração.
// Nada aqui loga nome de arquivo, conteúdo ou token (D-40).
import type { MediaType } from '@zapet/contracts';
import { type Context, Hono } from 'hono';
import type { AppEnv } from '../app.js';
import { ApiError } from '../errors.js';
import { fromPublicId } from '../ids.js';
import { type ApiKeyAuthOptions, type ApiKeyEnv, apiKeyAuth } from '../keys/middleware.js';
import { type RateLimitOptions, readRateLimit } from '../ratelimit/http.js';
import { baseUrlFor, type MediaConfig, mediaConfigFromEnv } from './config.js';
import {
  isMediaType,
  MAX_DOCUMENT_BYTES,
  MEDIA_TYPES,
  MULTIPART_OVERHEAD_BYTES,
  maxBytesFor,
  mediaTypeFromMime,
} from './limits.js';
import { signRow, storeUpload, tooLarge } from './service.js';
import { verifyMediaToken } from './signing.js';
import { cleanFilename, findMedia, mediaBody, rowSize } from './store.js';

export interface MediaRoutesOptions extends ApiKeyAuthOptions {
  /** Configuração da mídia. Padrão: a do env (`MEDIA_BUCKET` e `MEDIA_URL_SECRET`). */
  readonly config?: MediaConfig | null;
  readonly rateLimit?: RateLimitOptions;
  readonly now?: () => number;
}

export function mediaRoutes(options: MediaRoutesOptions = {}): Hono<ApiKeyEnv> {
  const app = new Hono<ApiKeyEnv>();
  const now = options.now ?? Date.now;
  const configOf = (c: Context<ApiKeyEnv>): MediaConfig => {
    const config = options.config !== undefined ? options.config : mediaConfigFromEnv(c.env);
    if (!config) throw routeNotFound(c);
    return config;
  };

  // A configuração vem antes da key: sem ela, a rota não existe para ninguém.
  app.use(async (c, next) => {
    configOf(c);
    await next();
  });
  app.use(apiKeyAuth(options));
  const readLimit = readRateLimit(options.rateLimit);
  app.use((c, next) => (c.req.method === 'GET' ? readLimit(c, next) : next()));

  app.post('/', async (c) => {
    const config = configOf(c);
    const declared = Number(c.req.header('Content-Length') ?? Number.NaN);
    if (Number.isFinite(declared) && declared > MAX_DOCUMENT_BYTES + MULTIPART_OVERHEAD_BYTES) {
      throw tooLarge('document', 'file');
    }
    const form = await readForm(c.req.raw);
    const file = form.get('file');
    if (!(file instanceof Blob)) {
      throw new ApiError('validation_failed', {
        detail: 'O campo `file` precisa ser um arquivo.',
        hint: 'Envie `multipart/form-data` com o arquivo no campo `file`. Ex.: curl -F file=@foto.jpg',
      });
    }
    const rawType = form.get('type');
    let type: MediaType;
    if (rawType === null || rawType === '') {
      type = mediaTypeFromMime(file.type);
    } else if (isMediaType(rawType)) {
      type = rawType;
    } else {
      throw new ApiError('validation_failed', {
        detail: '`type` precisa ser um tipo de mídia.',
        hint: `Use um destes: ${MEDIA_TYPES.map((t) => `\`${t}\``).join(', ')}, ou omita.`,
      });
    }
    if (file.size === 0) {
      throw new ApiError('validation_failed', { detail: 'O arquivo em `file` está vazio.' });
    }
    if (file.size > maxBytesFor(type)) throw tooLarge(type, 'file');

    const auth = c.get('apiKey');
    const at = now();
    const row = await storeUpload(
      config,
      c.get('db'),
      auth,
      {
        kind: type,
        mimeType: file.type.trim() || 'application/octet-stream',
        filename: cleanFilename((file as Blob & { name?: string }).name),
        sizeBytes: file.size,
        body: file,
      },
      at,
    );
    const signed = await signRow(config, baseUrlFor(config, c.req.url), row, at);
    c.header('Cache-Control', 'no-store');
    return c.json(mediaBody(row, signed, rowSize(row)), 201);
  });

  app.get('/:id', async (c) => {
    const config = configOf(c);
    const id = fromPublicId('med', c.req.param('id'));
    const row = id ? await findMedia(c.get('db'), c.get('apiKey'), id) : null;
    if (!row) throw mediaNotFound(c.req.param('id'));
    // Mídia recebida: o tamanho só se sabe depois que o ingress terminou a cópia.
    let size = rowSize(row);
    if (size === null) size = (await config.bucket.head(row.r2_key))?.size ?? null;
    const signed = await signRow(config, baseUrlFor(config, c.req.url), row, now());
    c.header('Cache-Control', 'no-store');
    return c.json(mediaBody(row, signed, size));
  });

  return app;
}

export interface MediaDownloadOptions {
  readonly config?: MediaConfig | null;
  readonly now?: () => number;
}

/** `GET /media/:token`: o arquivo pela URL assinada. Montada fora de `/v1`. */
export function mediaDownloadRoutes(options: MediaDownloadOptions = {}): Hono<AppEnv> {
  const app = new Hono<AppEnv>();
  const now = options.now ?? Date.now;

  app.get('/:token', async (c) => {
    const config = options.config !== undefined ? options.config : mediaConfigFromEnv(c.env);
    if (!config) throw new ApiError('not_found', { detail: 'Mídia não encontrada.' });
    const verified = await verifyMediaToken(config.secret, c.req.param('token'), now());
    if (!verified.ok) {
      throw new ApiError('not_found', {
        detail:
          verified.reason === 'expired'
            ? 'O link desta mídia expirou.'
            : 'O link desta mídia não é válido.',
        hint: 'Peça uma URL nova em GET /v1/media/{media_id}, enquanto a mídia estiver guardada.',
      });
    }
    const object = await config.bucket.get(verified.token.key);
    if (!object) {
      throw new ApiError('not_found', {
        detail: 'A mídia não está disponível.',
        hint: 'A mídia recebida pode ainda estar sendo copiada do WhatsApp; tente de novo em instantes.',
      });
    }
    const stored = (object.httpMetadata?.contentType ?? '').split(';')[0]?.trim().toLowerCase();
    const contentType = stored && SAFE_TYPE_RE.test(stored) ? stored : 'application/octet-stream';
    // Só imagem, áudio e vídeo abrem no navegador; o resto (e `?download=1`, o "Baixar" do
    // painel) vai como anexo. Conteúdo de terceiro nunca roda na origem da API.
    const inline = INLINE_TYPE_RE.test(contentType) && c.req.query('download') !== '1';
    const headers = new Headers({
      'Content-Type': contentType,
      'Content-Length': String(object.size),
      // Privado: a URL é a credencial. Nada de cache compartilhado além da validade dela.
      'Cache-Control': `private, max-age=${Math.max(0, Math.floor((verified.token.expiresAt - now()) / 1000))}`,
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; sandbox",
      'Referrer-Policy': 'no-referrer',
    });
    headers.set(
      'Content-Disposition',
      contentDisposition(inline ? 'inline' : 'attachment', object.customMetadata?.filename),
    );
    return new Response(c.req.method === 'HEAD' ? null : object.body, { status: 200, headers });
  });

  return app;
}

async function readForm(request: Request): Promise<FormData> {
  const contentType = request.headers.get('Content-Type') ?? '';
  if (!/^multipart\/form-data\b/i.test(contentType)) {
    throw invalidMultipart();
  }
  try {
    return await request.formData();
  } catch {
    throw invalidMultipart();
  }
}

function invalidMultipart(): ApiError {
  return new ApiError('invalid_request', {
    detail: 'O corpo precisa ser `multipart/form-data` com o arquivo no campo `file`.',
    hint: 'Ex.: curl -H "Authorization: Bearer $ZAPET_API_KEY" -F file=@foto.jpg https://api.zapet.dev/v1/media',
  });
}

function mediaNotFound(raw: string): ApiError {
  return new ApiError('not_found', {
    detail: `A mídia ${raw.slice(0, 64)} não existe, já expirou ou é de outro projeto ou modo.`,
    hint: 'Upload fica 24 h; mídia recebida fica pelo prazo de retenção da instância.',
  });
}

function routeNotFound(c: Context<ApiKeyEnv>): ApiError {
  return new ApiError('not_found', {
    detail: `A rota ${c.req.method} ${c.req.path} não existe.`,
    hint: 'Confira o método e o caminho na referência da API: https://docs.zapet.dev',
  });
}

/** Tipos que a rota repassa como vieram; qualquer outro (HTML, SVG, XML, script) vira binário. */
const SAFE_TYPE_RE =
  /^(image\/(jpeg|png|gif|webp)|audio\/[a-z0-9.+-]+|video\/[a-z0-9.+-]+|application\/(pdf|zip|msword|vnd\.[a-z0-9.+-]+)|text\/(plain|csv))$/;
/** Tipos que abrem no navegador (`inline`); o resto vai como anexo. */
const INLINE_TYPE_RE = /^(image|audio|video)\//;

/** Com o nome em UTF-8 (RFC 6266/5987), sem aspas nem quebras que vazem do header. */
function contentDisposition(kind: 'inline' | 'attachment', filename: string | undefined): string {
  if (!filename) return kind;
  const ascii = filename.replace(/[^\x20-\x7e]|["\\;]/g, '_');
  return `${kind}; filename="${ascii}"; filename*=UTF-8''${encodeRfc5987(filename)}`;
}

function encodeRfc5987(value: string): string {
  return encodeURIComponent(value).replace(
    /['()*]/g,
    (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}
