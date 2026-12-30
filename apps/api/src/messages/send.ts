// Envio híbrido (D-78): espera o WhatsApp até `SEND_WAIT_MS`. Respondeu a tempo: `201 sent`
// (ou o erro na hora, em problem+json). Passou do limite: `202 queued`, e o envio segue em
// segundo plano (`waitUntil`); o resultado chega por `message.sent` ou `message.failed`.
//
// - Instância de teste: Durable Object do sandbox (F2-06). O `msg_...` nasce aqui e vai junto,
//   então o `message.sent` que o DO grava depois do timeout leva o mesmo id da resposta `202`.
//   O final `0500` volta `queued` na hora (falha assíncrona simulada) e também vira `202`.
// - Instância de produção: interface `Provider` (D-02). Nunca reenvia sozinho (D-122.3).
//
// Nada aqui loga telefone ou conteúdo (PLANO §1.2 regra 5): falha tardia sai só com o `code`.
import type { Chat, MessageStatus, MessageType } from '@zapet/contracts';
import {
  type OutgoingContent,
  type Provider,
  ProviderError,
  type Recipient,
} from '@zapet/provider';
import { ApiError } from '../errors.js';
import { toPublicId } from '../ids.js';
import { sandboxPhone } from '../instances/store.js';
import type { ApiKeyAuth } from '../keys/middleware.js';
import type { SandboxClient } from '../sandbox/client.js';
import { randomId, type SandboxTarget } from '../sandbox/engine.js';
import { userChat } from './chat.js';
import type { NormalizedRecipient } from './recipient.js';
import type { SendTarget } from './store.js';

/** Quanto o envio espera o WhatsApp antes de virar `202 queued` (D-78). Constante (D-110). */
export const SEND_WAIT_MS = 8_000;

/** Envio de instância de produção. Em teste, `FakeProvider`; nada de chamada real. */
export interface LiveSender {
  /** Provider da instância, ou `null` se a produção ainda não está ligada para ela. */
  provider(instance: SendTarget, auth: ApiKeyAuth): Provider | null;
  /** `chat_id` → destino no provider (Inbox, F3-06). Sem ele, `chat_id` dá `404`. */
  resolveChat?(auth: ApiKeyAuth, instance: SendTarget, chatId: string): Promise<LiveChat | null>;
  /** `msg_...` → id da mensagem no provider, para `reaction` (Inbox, F3-06). */
  resolveMessage?(
    auth: ApiKeyAuth,
    instance: SendTarget,
    messageId: string,
  ): Promise<string | null>;
  /**
   * Depois do 2xx do fornecedor: registra o `msg_...` da resposta junto do id do fornecedor,
   * para o eco `fromMe` virar `message.sent` com o mesmo id (F3-03, D-122.3). Implementação:
   * `outgoingRecorder` de `events/outgoing.ts`. Falha aqui não muda a resposta (o envio já
   * aconteceu e nunca é repetido); o eco sai então como mensagem do celular.
   */
  registerOutgoing?(
    auth: ApiKeyAuth,
    instance: SendTarget,
    registration: {
      messageId: string;
      providerMessageId: string;
      chatId: string;
      source?: SendSource;
      /** O que foi enviado (`reaction` com o `msg_...` público), para a Inbox. */
      content?: OutgoingContent;
      /** Destino em E.164, se o envio foi para um número (não para um `chat_id`). */
      phone?: string;
    },
  ): Promise<void>;
}

export interface LiveChat {
  readonly recipient: Recipient;
  readonly chat: Chat;
}

/** Falha que chegou depois do `202` (só o `code`, nunca o conteúdo). */
export interface LateFailure {
  /** `request_id` do envio que respondeu `202`, para casar o aviso com a requisição. */
  readonly requestId: string;
  readonly mode: 'test' | 'live';
  readonly code: string;
}

export interface SendDeps {
  readonly sandbox: SandboxClient | null;
  readonly live: LiveSender | null;
  readonly waitMs: number;
  /** Para o envio continuar depois da resposta `202` (o `executionCtx` do Worker). */
  readonly waitUntil: (promise: Promise<unknown>) => void;
  readonly onLateFailure: (failure: Omit<LateFailure, 'requestId'>) => void;
}

export interface SendInput {
  readonly auth: ApiKeyAuth;
  readonly instance: SendTarget;
  readonly type: MessageType;
  readonly to: NormalizedRecipient;
  readonly content: OutgoingContent;
  /** Origem do envio nos eventos (`message.sent`, eco). Padrão: `api`; o MCP manda `mcp` (F5-04). */
  readonly source?: SendSource;
}

/** Quem pediu o envio pela rota pública: o app (key) ou uma ferramenta de IA (MCP, D-141). */
export type SendSource = 'api' | 'mcp';

export interface SentMessage {
  readonly httpStatus: 201 | 202;
  readonly body: {
    id: string;
    instance_id: string;
    status: Extract<MessageStatus, 'sent' | 'queued'>;
    type: MessageType;
    chat: Chat;
    created_at: string;
  };
}

type Attempt = { readonly status: 'sent' | 'queued' };

export async function sendMessage(deps: SendDeps, input: SendInput): Promise<SentMessage> {
  const createdAt = new Date().toISOString();
  const messageId = randomId('msg');
  const { chat, attempt } =
    input.instance.mode === 'test'
      ? await startSandbox(deps, input, messageId)
      : await startLive(deps, input, messageId);

  const outcome = await withDeadline(attempt, deps.waitMs);
  let status: Attempt['status'];
  if (outcome === TIMED_OUT) {
    deps.waitUntil(
      attempt.then(
        () => undefined,
        (error: unknown) =>
          deps.onLateFailure({ mode: input.instance.mode, code: lateCode(error) }),
      ),
    );
    status = 'queued';
  } else {
    status = outcome.status;
  }
  return {
    httpStatus: status === 'sent' ? 201 : 202,
    body: {
      id: messageId,
      instance_id: toPublicId('inst', input.instance.id),
      status,
      type: input.type,
      chat,
      created_at: createdAt,
    },
  };
}

async function startSandbox(
  deps: SendDeps,
  input: SendInput,
  messageId: string,
): Promise<{ chat: Chat; attempt: Promise<Attempt> }> {
  const sandbox = deps.sandbox;
  if (!sandbox) throw new Error('messages: binding SANDBOX ausente');
  const target: SandboxTarget = {
    tenantId: input.auth.tenantId,
    projectId: input.instance.projectId,
    instanceId: input.instance.id,
    phone: sandboxPhone(input.instance.id),
  };
  const chat =
    input.to.kind === 'phone'
      ? await userChat(input.instance.id, input.to.phone)
      : await sandboxChat(sandbox, target, input.to.chatId);
  if (chat.phone === null) throw chatNotFound();
  const attempt = sandbox
    .send(target, {
      message: { to: { phone: chat.phone }, content: input.content },
      messageId,
      source: input.source ?? 'api',
    })
    .then((result) => ({ status: result.status }));
  return { chat, attempt };
}

/**
 * Contato de um `chat_id`, sem enviar nada: usado na repetição da idempotência (F2-08), que não
 * guarda telefone nem nome. `null` se o contato não existe mais (ou a consulta falhou).
 */
export async function findChat(
  deps: Pick<SendDeps, 'sandbox' | 'live'>,
  input: { readonly auth: ApiKeyAuth; readonly instance: SendTarget; readonly chatId: string },
): Promise<Chat | null> {
  try {
    if (input.instance.mode === 'test') {
      const sandbox = deps.sandbox;
      if (!sandbox) return null;
      const target: SandboxTarget = {
        tenantId: input.auth.tenantId,
        projectId: input.instance.projectId,
        instanceId: input.instance.id,
        phone: sandboxPhone(input.instance.id),
      };
      return await sandboxChat(sandbox, target, input.chatId);
    }
    const found = await deps.live?.resolveChat?.(input.auth, input.instance, input.chatId);
    return found?.chat ?? null;
  } catch {
    return null;
  }
}

/** No sandbox, o `chat_id` sai dos eventos já gravados (envios e mensagens recebidas). */
async function sandboxChat(sandbox: SandboxClient, target: SandboxTarget, chatId: string) {
  const events = await sandbox.events(target);
  for (const event of [...events].reverse()) {
    const chat = (event.data as { chat?: Partial<Chat> }).chat;
    if (chat?.chat_id === chatId && typeof chat.phone === 'string') {
      return { chat_id: chatId, type: 'user', phone: chat.phone, name: chat.name ?? null } as Chat;
    }
  }
  throw chatNotFound();
}

async function startLive(
  deps: SendDeps,
  input: SendInput,
  messageId: string,
): Promise<{ chat: Chat; attempt: Promise<Attempt> }> {
  const provider = deps.live?.provider(input.instance, input.auth) ?? null;
  const ref = input.instance.providerRef;
  if (!provider || ref === null) {
    throw new ApiError('provider_unavailable', {
      detail: 'O envio por instância de produção ainda não está disponível nesta conta.',
      hint: 'Use uma key zp_test_ com uma instância de teste enquanto isso.',
    });
  }

  let recipient: Recipient;
  let chat: Chat;
  if (input.to.kind === 'phone') {
    recipient = { phone: input.to.phone };
    chat = await userChat(input.instance.id, input.to.phone);
  } else {
    const found =
      (await deps.live?.resolveChat?.(input.auth, input.instance, input.to.chatId)) ?? null;
    if (!found) throw chatNotFound();
    recipient = found.recipient;
    chat = found.chat;
  }

  let content = input.content;
  if (content.type === 'reaction') {
    const providerId =
      (await deps.live?.resolveMessage?.(input.auth, input.instance, content.messageId)) ?? null;
    if (providerId === null) {
      throw new ApiError('not_found', {
        detail: `A mensagem ${content.messageId} não existe nesta instância.`,
        hint: 'Use o `id` de uma mensagem desta instância em `reaction.message_id`.',
      });
    }
    content = { ...content, messageId: providerId };
  }

  const register = deps.live?.registerOutgoing;
  const attempt = provider
    .send(ref, { to: recipient, content })
    .catch((error: unknown) => {
      throw error instanceof ProviderError ? fromProviderError(error) : error;
    })
    .then(async (result): Promise<Attempt> => {
      if (register) {
        await register(input.auth, input.instance, {
          messageId,
          providerMessageId: result.providerMessageId,
          chatId: chat.chat_id,
          source: input.source ?? 'api',
          content: input.content,
          ...(input.to.kind === 'phone' && { phone: input.to.phone }),
        }).catch(() => undefined);
      }
      return { status: 'sent' };
    });
  return { chat, attempt };
}

const TIMED_OUT = Symbol('timed_out');

/** O resultado do envio, ou `TIMED_OUT` se ele não chegou em `ms`. Erro a tempo é relançado. */
async function withDeadline<T>(promise: Promise<T>, ms: number): Promise<T | typeof TIMED_OUT> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<typeof TIMED_OUT>((resolve) => {
    timer = setTimeout(() => resolve(TIMED_OUT), ms);
  });
  try {
    return await Promise.race([promise, deadline]);
  } finally {
    clearTimeout(timer);
  }
}

function fromProviderError(error: ProviderError): ApiError {
  // A mensagem do provider é interna; o cliente recebe um texto nosso, sem nada do fornecedor.
  switch (error.code) {
    case 'invalid_phone':
      return new ApiError('invalid_phone', {
        detail: 'O número de destino não é válido no WhatsApp.',
        hint: 'Use DDD + número, ex.: 11 99999-9999, ou +DDI para outros países.',
      });
    case 'instance_disconnected':
      return new ApiError('instance_disconnected', {
        detail: 'O WhatsApp desta instância está desconectado.',
        hint: 'Reconecte a instância pelo link de conexão do painel e envie de novo.',
      });
    case 'rate_limited':
      return new ApiError('rate_limited', {
        detail: 'Limite de envio do WhatsApp atingido.',
        hint: 'Espere o tempo do header Retry-After e tente de novo, sem repetir em laço.',
        ...(error.retryAfter !== undefined && { retryAfter: error.retryAfter }),
      });
    case 'not_found':
      return new ApiError('provider_unavailable', {
        detail: 'A instância não foi encontrada no fornecedor do WhatsApp.',
        hint: 'Não é o seu código. Se repetir, mande o request_id ao suporte.',
      });
    case 'validation_failed':
      return new ApiError('validation_failed', {
        detail: 'O WhatsApp recusou o conteúdo da mensagem.',
        hint: 'Confira os campos do tipo enviado (URL https, nome do arquivo, coordenadas).',
      });
    case 'provider_unavailable':
      return new ApiError('provider_unavailable', {
        detail: 'Instabilidade no fornecedor do WhatsApp, não é o seu código.',
        hint: 'O estado do envio é desconhecido. Repita com a mesma Idempotency-Key.',
        ...(error.retryAfter !== undefined && { retryAfter: error.retryAfter }),
      });
  }
}

function lateCode(error: unknown): string {
  if (error instanceof ApiError) return error.code;
  if (error instanceof ProviderError) return error.code;
  return 'internal_error';
}

function chatNotFound(): ApiError {
  return new ApiError('not_found', {
    detail: 'O `chat_id` em `to` não é uma conversa desta instância.',
    hint: 'Use o `chat_id` de um evento desta instância, ou mande o telefone em `to`.',
  });
}
