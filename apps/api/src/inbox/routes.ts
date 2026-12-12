// Rotas da Inbox na API pública (F3-06, D-15), pela key do projeto (D-18). Contrato em
// `@zapet/contracts/openapi.yaml` (`listChats`, `listContacts`, `listMessages`).
//
// - `GET /v1/instances/:id/chats`     → conversas com mensagem na retenção da instância (D-140).
// - `GET /v1/instances/:id/contacts`  → contatos (pessoas) da instância.
// - `GET /v1/instances/:id/messages`  → mensagens; `?chat_id=` filtra por conversa e `?q=` busca
//   por trecho no texto e na legenda (F8-02).
//
// LGPD (F3-08, D-63, D-93.11), em `lgpd.ts`:
// - `GET    /v1/instances/:id/chats/:chat_id/data` → exporta (JSON ou `?format=csv`).
// - `DELETE /v1/instances/:id/chats/:chat_id/data` → apaga de vez.
// - `GET    /v1/instances/:id/inbox`                → `{ enabled }`.
// - `PATCH  /v1/instances/:id/inbox`                → liga/desliga (modo "só relay").
//
// Paginação por cursor da D-50/D-93.14. Montada sob `/v1/instances` depois das instâncias: a key
// e o rate limit de leitura (D-49) já passaram pelo middleware delas. A instância é conferida
// como nas outras rotas: outro projeto `404`, outro modo `409 instance_mode_mismatch`.
// Erros em problem+json pelo `onError` do app (D-21).
import { type Context, Hono } from 'hono';
import { ApiError } from '../errors.js';
import { fromPublicId } from '../ids.js';
import { getInstance } from '../instances/store.js';
import { type ApiKeyAuthOptions, type ApiKeyEnv, apiKeyAuth } from '../keys/middleware.js';
import { type MediaConfig, mediaConfigFromEnv } from '../media/config.js';
import {
  chatExportCsv,
  deleteChatData,
  exportChatData,
  getInboxSettings,
  type LgpdMediaBucket,
  parseInboxSettingsUpdate,
  updateInboxSettings,
} from './lgpd.js';
import { type InboxScope, listChats, listContacts, listMessages } from './store.js';

export interface InboxRoutesOptions extends ApiKeyAuthOptions {
  /** Mídia (F3-07): apagar dados tira os objetos do R2. Padrão: a do env (`MEDIA_BUCKET`). */
  readonly media?: MediaConfig | null;
}

export function inboxRoutes(options: InboxRoutesOptions = {}): Hono<ApiKeyEnv> {
  const app = new Hono<ApiKeyEnv>();
  const auth = apiKeyAuth(options);

  // Montada sob `/v1/instances`, a key já foi resolvida pelo middleware das instâncias: não
  // abre um segundo banco para a mesma requisição. Montada sozinha (testes), autentica aqui.
  for (const path of [
    '/:id/chats',
    '/:id/contacts',
    '/:id/messages',
    '/:id/chats/:chat_id/data',
    '/:id/inbox',
  ]) {
    app.use(path, async (c, next) => {
      if (c.get('apiKey') && c.get('db')) return next();
      return auth(c, next);
    });
  }

  app.get('/:id/chats', async (c) => {
    const page = await listChats(c.get('db'), await scope(c), paging(c));
    return send(c, { data: page.data, has_more: page.hasMore });
  });

  app.get('/:id/contacts', async (c) => {
    const page = await listContacts(c.get('db'), await scope(c), paging(c));
    return send(c, { data: page.data, has_more: page.hasMore });
  });

  app.get('/:id/messages', async (c) => {
    const page = await listMessages(c.get('db'), await scope(c), {
      ...paging(c),
      chatId: c.req.query('chat_id') ?? null,
      q: c.req.query('q') ?? null,
    });
    return send(c, { data: page.data, has_more: page.hasMore });
  });

  app.get('/:id/chats/:chat_id/data', async (c) => {
    const format = c.req.query('format') ?? 'json';
    if (format !== 'json' && format !== 'csv') {
      throw new ApiError('validation_failed', {
        detail: '`format` precisa ser `json` ou `csv`.',
        hint: 'Omita `format` para receber JSON.',
      });
    }
    const chatId = c.req.param('chat_id');
    const data = await exportChatData(c.get('db'), await scope(c), chatId);
    if (format === 'json') return send(c, data);
    c.header('Cache-Control', 'no-store');
    c.header('Content-Type', 'text/csv; charset=utf-8');
    c.header('Content-Disposition', `attachment; filename="${data.chat.id}.csv"`);
    return c.body(chatExportCsv(data));
  });

  app.delete('/:id/chats/:chat_id/data', async (c) => {
    const result = await deleteChatData(
      c.get('db'),
      await scope(c),
      c.req.param('chat_id'),
      mediaBucket(c),
    );
    return send(c, result);
  });

  app.get('/:id/inbox', async (c) => {
    return send(c, await getInboxSettings(c.get('db'), await scope(c)));
  });

  app.patch('/:id/inbox', async (c) => {
    const update = parseInboxSettingsUpdate(await readJson(c.req.raw));
    return send(c, await updateInboxSettings(c.get('db'), await scope(c), update, mediaBucket(c)));
  });

  /** O R2 da mídia, ou `null` sem configuração (o Cron diário tira os objetos). */
  function mediaBucket(c: Context<ApiKeyEnv>): LgpdMediaBucket {
    const config = options.media !== undefined ? options.media : mediaConfigFromEnv(c.env);
    return config?.bucket ?? null;
  }

  return app;
}

async function readJson(request: Request): Promise<Record<string, unknown>> {
  const text = await request.text().catch(() => '');
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    body = undefined;
  }
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw new ApiError('invalid_request', {
      detail: 'O corpo da requisição precisa ser um objeto JSON.',
      hint: 'Envie `Content-Type: application/json` com um objeto, ex.: {"enabled": false}.',
    });
  }
  return body as Record<string, unknown>;
}

/** A instância do path, conferida contra a key (projeto e modo). */
async function scope(c: Context<ApiKeyEnv>): Promise<InboxScope> {
  const key = c.get('apiKey');
  const instance = await getInstance(
    c.get('db'),
    key,
    fromPublicId('inst', c.req.param('id')) ?? '',
  );
  return { tenantId: key.tenantId, instanceId: instance.id };
}

function paging(c: Context<ApiKeyEnv>) {
  return {
    limit: c.req.query('limit') ?? null,
    startingAfter: c.req.query('starting_after') ?? null,
    endingBefore: c.req.query('ending_before') ?? null,
    since: c.req.query('since') ?? null,
  };
}

function send(c: Context<ApiKeyEnv>, body: unknown): Response {
  c.header('Cache-Control', 'no-store');
  return c.json(body);
}
