// Envio da API pública (F2-07): `POST /v1/instances/:id/messages`, pela key do projeto (D-18).
// Contrato em `@zapet/contracts/openapi.yaml` (`sendMessage`).
//
// Ordem: key → instância (outro projeto `404`, outro modo `409`) → conta suspensa (só
// produção para, D-93.13) → corpo (D-22) → `to` (D-19) → idempotência e dedupe (D-47, D-93.4,
// F2-08) → rate limit (D-49, F2-09) → envio híbrido (D-78). A idempotência vem antes do limite:
// repetição ou duplicata devolve o guardado sem gastar ficha, e um `429` libera a guarda (não
// fica guardado como resultado da key; o SDK repete com a mesma key). Envio de produção aceito
// passa pelo kill-switch (F6-05, D-142): sinais e, passou do limiar, a conta pausa sozinha e o
// próximo envio de produção já recebe `403 account_suspended`.
// Erros em problem+json pelo `onError` do app (D-21).
//
// Operações além do envio (F3-11, D-120), no mesmo app (montado em `/v1/instances`):
// - `PATCH  /:id/messages/:message_id`     → edita o texto de uma mensagem enviada.
// - `DELETE /:id/messages/:message_id`     → apaga para todos.
// - `POST   /:id/chats/:chat_id/read`      → marca a conversa como lida.
// - `POST   /:id/chats/:chat_id/presence`  → "digitando…/gravando…".
// - `GET    /:id/chats/:chat_id/picture`   → foto de perfil (leitura: o limite de leitura vale).
// Produção atrás da flag `instances.operations` (D-109) e parada com a conta suspensa (F6-05).
import { connectionStringFromEnv, createDb, type DbEnv, openSql } from '@zapet/db';
import { type Context, Hono } from 'hono';
import { createKillSwitch, type KillSwitch } from '../abuse/killswitch.js';
import { executionContext } from '../dashboard/session.js';
import { ApiError } from '../errors.js';
import { fromPublicId, toPublicId } from '../ids.js';
import type { LiveEnv } from '../instances/live.js';
import { callProvider, liveOperation, type OperationsOptions } from '../instances/operations.js';
import { type ApiKeyAuthOptions, type ApiKeyEnv, apiKeyAuth } from '../keys/middleware.js';
import { baseUrlFor, type MediaConfig, mediaConfigFromEnv } from '../media/config.js';
import { resolveOutgoingMedia } from '../media/outgoing.js';
import { trackFunnel } from '../metrics/track.js';
import { limitSend } from '../ratelimit/http.js';
import { type SandboxClient, sandboxFromEnv } from '../sandbox/client.js';
import { requestSandboxPump, type WebhookQueue, webhookQueueFromEnv } from '../webhooks/queue.js';
import { parseSendBody } from './content.js';
import { DUPLICATE_OF_HEADER, openGuard } from './idempotency.js';
import { type IdempotencyClient, idempotencyFromEnv } from './idempotency-store.js';
import { liveSenderFromEnv } from './live.js';
import {
  assertDeletableKey,
  assertEditable,
  chatNotFound,
  findLiveChat,
  findLiveMessage,
  findSandboxMessage,
  messageNotFound,
  parseEditBody,
  parsePresenceBody,
  receivedMessages,
  receivedNotDeletable,
  recordDelete,
  recordEdit,
  sandboxChatExists,
} from './operations.js';
import { normalizeRecipient } from './recipient.js';
import {
  findChat,
  type LateFailure,
  type LiveSender,
  SEND_WAIT_MS,
  type SendSource,
  sendMessage,
} from './send.js';
import { findInstanceForSend, type SendTarget } from './store.js';

export interface MessagesRoutesOptions extends ApiKeyAuthOptions {
  /** Sandbox das instâncias de teste. Padrão: o binding `SANDBOX` do Worker. */
  readonly sandbox?: SandboxClient;
  /** Envio de produção. Padrão: o fornecedor real pelos secrets, atrás da flag (`live.ts`). */
  readonly live?: LiveSender;
  /** Espera do envio antes do `202` (D-78). Padrão: `SEND_WAIT_MS`. */
  readonly waitMs?: number;
  /**
   * Fila dos webhooks (F2-10): depois de um envio de teste, pede a releitura do sandbox para o
   * `message.sent` (e o `delivered`/`read` simulados) virar entrega. Padrão: a fila do Worker,
   * se `WEBHOOK_SECRETS_KEY` estiver gravado; `null` desliga.
   */
  readonly webhookQueue?: WebhookQueue | null;
  /** Guarda da `Idempotency-Key` e do dedupe. Padrão: o binding `IDEMPOTENCY` do Worker. */
  readonly idempotency?: IdempotencyClient;
  /** Falha que chegou depois do `202`. Só o `code`; nunca telefone ou conteúdo. */
  readonly onLateFailure?: (failure: LateFailure) => void;
  /**
   * Kill-switch (F6-05): sinais do envio de produção e pausa automática. Padrão: limiares de
   * `abuse/config.ts` e alerta pelo Sentry (D-74); `null` desliga.
   */
  readonly killSwitch?: KillSwitch | null;
  /** Mídia por `base64`/`media_id` (F3-07). Padrão: `MEDIA_BUCKET` e `MEDIA_URL_SECRET` do env. */
  readonly media?: MediaConfig | null;
  /**
   * Quem pede o envio (F5-04): `api` (padrão) ou `mcp`, quando o MCP passa por esta mesma rota.
   * Vai nos eventos, nos sinais do kill-switch (D-142) e no funil. Nenhuma regra muda.
   */
  readonly source?: SendSource;
  /** Operações além do envio (F3-11). Padrão: o adapter real pelos secrets, atrás da flag. */
  readonly operations?: OperationsOptions;
  /** Relógio da janela de edição. Padrão: `Date`. */
  readonly now?: () => Date;
}

/** Kill-switch padrão do Worker: um por isolate, sem estado além da config. */
const defaultKillSwitch = createKillSwitch();

export function messagesRoutes(options: MessagesRoutesOptions = {}): Hono<ApiKeyEnv> {
  const app = new Hono<ApiKeyEnv>();
  const auth = apiKeyAuth(options);
  const source: SendSource = options.source ?? 'api';

  // Montada sob `/v1/instances`, a key já pode ter sido resolvida pelo middleware das
  // instâncias: não abre um segundo banco para a mesma requisição.
  const reuseAuth = async (c: Context<ApiKeyEnv>, next: () => Promise<void>) => {
    if (c.get('apiKey') && c.get('db')) return next();
    return auth(c, next);
  };
  app.use('/:id/messages', reuseAuth);
  app.use('/:id/messages/:messageId', reuseAuth);
  app.use('/:id/chats/:chatId/*', reuseAuth);

  app.post('/:id/messages', async (c) => {
    const key = c.get('apiKey');
    const instance = await findInstanceForSend(c.get('db'), key, instanceIdParam(c));
    if (instance.mode === 'live' && key.tenantStatus === 'suspended') {
      // Faixa neutra (D-87): não acusa nem explica o gatilho; o caminho é o suporte.
      throw new ApiError('account_suspended', {
        detail: 'A conta está suspensa: o envio por instâncias de produção está parado.',
        hint: 'Fale com o suporte pelo painel para revisar a conta. Keys de teste continuam funcionando.',
      });
    }
    const body = await readJson(c.req.raw);
    const parsed = parseSendBody(body);
    const to = normalizeRecipient(parsed.to);
    const sandbox = options.sandbox ?? sandboxFromEnv(c.env);
    const live =
      options.live ??
      liveSenderFromEnv(c.env ?? {}, {
        db: c.get('db'),
        provider: options.operations?.provider,
        onProviderAlert: options.operations?.onProviderAlert,
        queue: options.webhookQueue,
      });
    const guard = await openGuard(
      {
        store: options.idempotency ?? idempotencyFromEnv(c.env),
        findChat: (chatId) => findChat({ sandbox, live }, { auth: key, instance, chatId }),
      },
      {
        tenantId: key.tenantId,
        instanceId: instance.id,
        idempotencyKey: c.req.header('Idempotency-Key'),
        dedupeHeader: c.req.header('Zapet-Dedupe'),
        body,
        to,
        // `media` (base64/media_id) entra na impressão: o dedupe compara o pedido, não a URL.
        content: { type: parsed.type, content: parsed.content, media: parsed.media },
      },
    );
    c.header('Cache-Control', 'no-store');
    if (guard.replay) {
      if (guard.replay.duplicateOf !== null) {
        c.header(DUPLICATE_OF_HEADER, guard.replay.duplicateOf);
      }
      return c.json(guard.replay.body, guard.replay.status);
    }
    const ctx = executionContext(c);
    // Posto pelo app antes de qualquer rota; fora dele (teste da rota solta), `none`.
    const requestId = (c.var as { requestId?: string }).requestId ?? 'none';
    // Rate limit (F2-09, D-49): 10 msg/s por instância, logo antes do sandbox ou do fornecedor.
    const limited = await limitSend(c, instance.id);
    if (limited) {
      await guard.release();
      return limited;
    }

    let sent: Awaited<ReturnType<typeof sendMessage>>;
    try {
      // Mídia por `base64`/`media_id` (F3-07): só agora vira URL assinada, depois da guarda.
      const mediaConfig = options.media !== undefined ? options.media : mediaConfigFromEnv(c.env);
      const content = await resolveOutgoingMedia(
        {
          config: mediaConfig,
          db: c.get('db'),
          auth: key,
          baseUrl: mediaConfig ? baseUrlFor(mediaConfig, c.req.url) : '',
        },
        parsed.content,
        parsed.media,
      );
      sent = await sendMessage(
        {
          sandbox,
          live,
          waitMs: options.waitMs ?? SEND_WAIT_MS,
          waitUntil: (promise) => ctx?.waitUntil(promise),
          onLateFailure: (failure) => options.onLateFailure?.({ ...failure, requestId }),
        },
        { auth: key, instance, type: parsed.type, to, content, source },
      );
    } catch (error) {
      await guard.release();
      throw error;
    }
    await guard.complete(sent);
    const killSwitch = options.killSwitch === undefined ? defaultKillSwitch : options.killSwitch;
    if (instance.mode === 'live' && killSwitch) {
      // Nunca lança: o envio já aconteceu e a resposta não muda (D-142). No Worker roda depois
      // da resposta (`waitUntil`), com conexão própria e curta: a da requisição fecha quando a
      // resposta sai. Fora do Worker (testes), roda antes, no banco da requisição.
      const signal = {
        tenantId: key.tenantId,
        instanceId: instance.id,
        chat: sent.body.chat,
        content: parsed.content,
        source,
      } as const;
      if (ctx) {
        const env = (c.env ?? {}) as DbEnv;
        ctx.waitUntil(
          (async () => {
            const db = createDb({ sql: openSql(connectionStringFromEnv(env), 1) });
            try {
              await killSwitch.afterSend(db, signal);
            } finally {
              await db.end().catch(() => undefined);
            }
          })().catch(() => undefined),
        );
      } else {
        await killSwitch.afterSend(c.get('db'), signal);
      }
    }
    if (instance.mode === 'test') {
      const queue =
        options.webhookQueue === undefined ? webhookQueueFromEnv(c.env) : options.webhookQueue;
      if (queue) {
        // Melhor esforço: o envio já aconteceu; falha da fila não muda a resposta.
        const pump = requestSandboxPump(queue, key.tenantId, instance.id).catch(() => undefined);
        if (ctx) ctx.waitUntil(pump);
        else await pump;
      }
    }
    // Funil (F2-13): 1ª mensagem pelo sandbox ou 1ª por instância de produção (replay não conta).
    const step = instance.mode === 'test' ? 'first_message' : 'live_message';
    await trackFunnel(c, { tenantId: key.tenantId, projectId: key.projectId, step, via: source });
    return c.json(sent.body, sent.httpStatus);
  });

  // ---- Operações além do envio (F3-11, D-120) ----

  const operations = options.operations ?? {};
  const now = options.now ?? (() => new Date());
  const sandboxOf = (c: Context<ApiKeyEnv>) => options.sandbox ?? sandboxFromEnv(c.env);
  const liveOf = (c: Context<ApiKeyEnv>, instance: SendTarget) =>
    liveOperation(operations, c.env as LiveEnv | undefined, c.get('apiKey'), instance.providerRef);
  const target = (c: Context<ApiKeyEnv>) =>
    findInstanceForSend(c.get('db'), c.get('apiKey'), instanceIdParam(c));

  app.patch('/:id/messages/:messageId', async (c) => {
    const key = c.get('apiKey');
    const instance = await target(c);
    const messageId = messageIdParam(c);
    const text = parseEditBody(await readJson(c.req.raw));
    let editedAt: Date;
    if (instance.mode === 'test') {
      const found = await findSandboxMessage(sandboxOf(c), key, instance, messageId);
      if (!found) throw messageNotFound(messageId);
      assertEditable(found, now());
      editedAt = now();
    } else {
      const live = liveOf(c, instance);
      const found = await findLiveMessage(c.get('db'), key, instance, messageId);
      if (!found) throw messageNotFound(messageId);
      assertEditable({ ...found, fromMe: found.key.fromMe }, now());
      const limited = await limitSend(c, instance.id);
      if (limited) return limited;
      await callProvider(() => live.provider.editText(live.ref, found.key, text));
      editedAt = now();
      await recordEdit(c.get('db'), key, instance, messageId, text, editedAt);
    }
    c.header('Cache-Control', 'no-store');
    return c.json({
      id: messageId,
      instance_id: toPublicId('inst', instance.id),
      edited_at: editedAt.toISOString(),
    });
  });

  app.delete('/:id/messages/:messageId', async (c) => {
    const key = c.get('apiKey');
    const instance = await target(c);
    const messageId = messageIdParam(c);
    if (instance.mode === 'test') {
      const found = await findSandboxMessage(sandboxOf(c), key, instance, messageId);
      if (!found) throw messageNotFound(messageId);
      // No sandbox, toda conversa é individual: a recebida nunca é apagada para todos.
      if (!found.fromMe) throw receivedNotDeletable();
    } else {
      const live = liveOf(c, instance);
      const found = await findLiveMessage(c.get('db'), key, instance, messageId);
      if (!found) throw messageNotFound(messageId);
      assertDeletableKey(found.key);
      // Já apagada: nada a fazer (repetir o DELETE é seguro).
      if (!found.deleted) {
        const limited = await limitSend(c, instance.id);
        if (limited) return limited;
        await callProvider(() => live.provider.deleteForEveryone(live.ref, found.key));
        await recordDelete(c.get('db'), key, instance, messageId, now());
      }
    }
    c.header('Cache-Control', 'no-store');
    return c.body(null, 204);
  });

  app.post('/:id/chats/:chatId/read', async (c) => {
    const key = c.get('apiKey');
    const instance = await target(c);
    const chatId = chatIdParam(c);
    if (instance.mode === 'test') {
      if (!(await sandboxChatExists(sandboxOf(c), key, instance, chatId))) {
        throw chatNotFound(chatId);
      }
    } else {
      const live = liveOf(c, instance);
      const chat = await findLiveChat(c.get('db'), key, instance, chatId);
      if (!chat) throw chatNotFound(chatId);
      const messages = await receivedMessages(c.get('db'), key, instance, chat);
      if (messages.length > 0) {
        await callProvider(() => live.provider.markRead(live.ref, messages));
      }
    }
    c.header('Cache-Control', 'no-store');
    return c.body(null, 204);
  });

  app.post('/:id/chats/:chatId/presence', async (c) => {
    const key = c.get('apiKey');
    const instance = await target(c);
    const chatId = chatIdParam(c);
    const presence = parsePresenceBody(await readJson(c.req.raw));
    if (instance.mode === 'test') {
      if (!(await sandboxChatExists(sandboxOf(c), key, instance, chatId))) {
        throw chatNotFound(chatId);
      }
    } else {
      const live = liveOf(c, instance);
      const chat = await findLiveChat(c.get('db'), key, instance, chatId);
      if (!chat) throw chatNotFound(chatId);
      // Presença fala com o contato: gasta ficha do limite de envio (D-49).
      const limited = await limitSend(c, instance.id);
      if (limited) return limited;
      await callProvider(() => live.provider.sendPresence(live.ref, chat.recipient, presence));
    }
    c.header('Cache-Control', 'no-store');
    return c.body(null, 204);
  });

  app.get('/:id/chats/:chatId/picture', async (c) => {
    const key = c.get('apiKey');
    const instance = await target(c);
    const chatId = chatIdParam(c);
    let url: string | null = null;
    if (instance.mode === 'test') {
      if (!(await sandboxChatExists(sandboxOf(c), key, instance, chatId))) {
        throw chatNotFound(chatId);
      }
    } else {
      const live = liveOf(c, instance);
      const chat = await findLiveChat(c.get('db'), key, instance, chatId);
      if (!chat) throw chatNotFound(chatId);
      url = await callProvider(() => live.provider.profilePicture(live.ref, chat.recipient));
    }
    c.header('Cache-Control', 'no-store');
    return c.json({ chat_id: chatId, url });
  });

  return app;
}

/** `msg_...` do path. Malformado vira `404`, como uma mensagem que não existe. */
function messageIdParam(c: Context<ApiKeyEnv>): string {
  const id = c.req.param('messageId') ?? '';
  if (!/^msg_[A-Za-z0-9]{1,64}$/.test(id)) throw messageNotFound(id.slice(0, 64));
  return id;
}

/** `chat_...` do path. Malformado vira `404`, como uma conversa que não existe. */
function chatIdParam(c: Context<ApiKeyEnv>): string {
  const id = c.req.param('chatId') ?? '';
  if (!/^chat_[A-Za-z0-9]{1,64}$/.test(id)) throw chatNotFound(id.slice(0, 64));
  return id;
}

/** Id do path: só `inst_...` (D-18). Malformado vira `404`, como id de outro projeto. */
function instanceIdParam(c: Context<ApiKeyEnv>): string {
  return fromPublicId('inst', c.req.param('id')) ?? '';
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
      hint: 'Envie `Content-Type: application/json` com um objeto, ex.: {"to": "11 99999-9999", "text": "Olá"}.',
    });
  }
  return body as Record<string, unknown>;
}
