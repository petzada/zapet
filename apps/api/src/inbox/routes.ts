// Rotas da Inbox na API pública (F3-06, D-15), pela key do projeto (D-18). Contrato em
// `@zapet/contracts/openapi.yaml` (`listChats`, `listContacts`, `listMessages`).
//
// - `GET /v1/instances/:id/chats`     → conversas com mensagem nos 90 dias (D-20).
// - `GET /v1/instances/:id/contacts`  → contatos (pessoas) da instância.
// - `GET /v1/instances/:id/messages`  → mensagens; `?chat_id=` filtra por conversa.
//
// Paginação por cursor da D-50/D-93.14. Montada sob `/v1/instances` depois das instâncias: a key
// e o rate limit de leitura (D-49) já passaram pelo middleware delas. A instância é conferida
// como nas outras rotas: outro projeto `404`, outro modo `409 instance_mode_mismatch`.
// Erros em problem+json pelo `onError` do app (D-21).
import { type Context, Hono } from 'hono';
import { fromPublicId } from '../ids.js';
import { getInstance } from '../instances/store.js';
import { type ApiKeyAuthOptions, type ApiKeyEnv, apiKeyAuth } from '../keys/middleware.js';
import { type InboxScope, listChats, listContacts, listMessages } from './store.js';

export function inboxRoutes(options: ApiKeyAuthOptions = {}): Hono<ApiKeyEnv> {
  const app = new Hono<ApiKeyEnv>();
  const auth = apiKeyAuth(options);

  // Montada sob `/v1/instances`, a key já foi resolvida pelo middleware das instâncias: não
  // abre um segundo banco para a mesma requisição. Montada sozinha (testes), autentica aqui.
  for (const path of ['/:id/chats', '/:id/contacts', '/:id/messages']) {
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
    });
    return send(c, { data: page.data, has_more: page.hasMore });
  });

  return app;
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
