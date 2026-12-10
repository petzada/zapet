// Sandbox simulado de uma instância de teste (D-26): a lógica que roda dentro do Durable Object
// `SandboxInstance`, separada do runtime para ser testada em Node com storage em memória.
//
// - A instância "conecta" na hora (primeiro toque) e gera `instance.connected`.
// - Aceita todos os envios: `message.sent` na hora, depois `message.status` `delivered` e
//   `read` (pelo alarme do DO). Os números mágicos (D-93.10, `magic.ts`) mudam o desfecho.
// - "Simular mensagem recebida" gera `message.received`, como faria um contato no celular.
// - Os eventos ficam guardados no próprio DO (os últimos `MAX_STORED_EVENTS`), já no envelope
//   público do webhook (D-93.6). A entrega por Queue (F2-10) e o inspetor (F2-12) leem daqui.
//
// Isolamento (PLANO §1.2 regra 3): cada DO é de uma instância de um tenant (o nome do DO leva
// os dois) e guarda os dois; um alvo diferente do gravado responde `404`, como id inexistente.
// Nada aqui escreve log: conteúdo de mensagem nunca sai do storage do DO (D-40, D-73).
import type { WebhookEvent, WebhookEventSource, WebhookEventType } from '@zapet/contracts';
import {
  assertOutgoingMessage,
  isE164,
  type OutgoingMessage,
  ProviderError,
} from '@zapet/provider';
import { ApiError } from '../errors.js';
import { toPublicId } from '../ids.js';
import { MAGIC_RATE_LIMIT_RETRY_AFTER, magicOutcome } from './magic.js';

/** Eventos guardados por instância; os mais antigos saem primeiro. Constante (D-110). */
export const MAX_STORED_EVENTS = 100;
/** Atrasos simulados depois do envio aceito. */
export const DELIVERED_AFTER_MS = 1_000;
export const READ_AFTER_MS = 3_000;
export const FAILED_AFTER_MS = 1_000;
/** Tamanho máximo do texto de uma mensagem recebida simulada. */
export const MAX_INBOUND_TEXT_LENGTH = 4_096;
export const SANDBOX_API_VERSION = 'v1';

/** A instância de teste que o DO simula, já autorizada pela key (store de instâncias). */
export interface SandboxTarget {
  readonly tenantId: string;
  readonly projectId: string;
  /** Uuid interno da instância. */
  readonly instanceId: string;
  /** Número simulado da instância (`sandboxPhone`), em E.164. */
  readonly phone: string;
}

export type SandboxStatus = 'connected' | 'disconnected';

export type DisconnectReason =
  | 'logged_out'
  | 'replaced'
  | 'session_terminated'
  | 'account_suspended'
  | 'provider_error'
  | 'unknown';

export const DISCONNECT_REASONS: readonly DisconnectReason[] = [
  'logged_out',
  'replaced',
  'session_terminated',
  'account_suspended',
  'provider_error',
  'unknown',
];

export interface SandboxSendInput {
  readonly message: OutgoingMessage;
  /** Id público da mensagem (`msg_...`), se quem chama já tem um. Sem ele, o sandbox gera. */
  readonly messageId?: string;
  readonly source?: Exclude<WebhookEventSource, 'phone'>;
}

export interface SandboxSendResult {
  readonly messageId: string;
  /** `sent` no envio normal; `queued` no final `0500`, que falha depois. */
  readonly status: 'sent' | 'queued';
  readonly acceptedAt: string;
}

export interface SandboxInboundInput {
  /** Quem "mandou", em E.164. */
  readonly from: string;
  readonly text: string;
  /** Nome do contato, opcional. */
  readonly name?: string;
}

export interface SandboxInboundResult {
  readonly messageId: string;
  readonly eventId: string;
}

export interface SandboxStatusResult {
  readonly status: SandboxStatus;
  readonly phone: string | null;
}

/** Storage do DO, só no que o sandbox usa. Em teste, `MemorySandboxStorage`. */
export interface SandboxStorage {
  get<T>(key: string): Promise<T | undefined>;
  put<T>(key: string, value: T): Promise<void>;
  delete(keys: string[]): Promise<void>;
  deleteAll(): Promise<void>;
  list<T>(prefix: string): Promise<Map<string, T>>;
  setAlarm(time: number): Promise<void>;
  deleteAlarm(): Promise<void>;
}

interface PendingEvent {
  readonly at: number;
  readonly type: Extract<WebhookEventType, 'message.status' | 'message.failed'>;
  readonly source: WebhookEventSource | null;
  readonly data: Record<string, unknown>;
}

interface SandboxMeta {
  readonly tenantId: string;
  readonly projectId: string;
  readonly instanceId: string;
  readonly phone: string;
  status: SandboxStatus;
  /** Contador de eventos gravados (a chave de cada evento). */
  seq: number;
  pending: PendingEvent[];
}

const META_KEY = 'meta';
const EVENT_PREFIX = 'evt:';

/** Avisado de cada evento gravado (o inspetor ao vivo da F2-12). Não pode lançar. */
export type SandboxEventListener = (tenantId: string, event: WebhookEvent) => void;

export class SandboxEngine {
  readonly #storage: SandboxStorage;
  readonly #now: () => number;
  readonly #onEvent: SandboxEventListener | undefined;

  constructor(
    storage: SandboxStorage,
    now: () => number = Date.now,
    onEvent?: SandboxEventListener,
  ) {
    this.#storage = storage;
    this.#now = now;
    this.#onEvent = onEvent;
  }

  /** Conecta na hora (D-26). Idempotente; reconecta depois de `disconnect`. */
  async connect(target: SandboxTarget): Promise<SandboxStatusResult> {
    const meta = await this.#ensure(target);
    if (meta.status !== 'connected') {
      meta.status = 'connected';
      await this.#emit(meta, 'instance.connected', null, { phone: meta.phone });
      await this.#save(meta);
    }
    return statusOf(meta);
  }

  async status(target: SandboxTarget): Promise<SandboxStatusResult> {
    return statusOf(await this.#ensure(target));
  }

  /** Envia (simulado). Os números mágicos (D-93.10) mudam o desfecho. */
  async send(target: SandboxTarget, input: SandboxSendInput): Promise<SandboxSendResult> {
    const meta = await this.#ensure(target);
    const message = input.message;
    if (!isMessageShape(message)) {
      throw new ApiError('validation_failed', {
        detail: 'A mensagem precisa de `to` e `content` com `type`.',
      });
    }
    try {
      assertOutgoingMessage(message);
    } catch (error) {
      if (error instanceof ProviderError) throw fromProviderError(error);
      // Campo do tipo ausente ou de outro tipo (ex.: `text` sem texto): corpo malformado.
      if (error instanceof TypeError) {
        throw new ApiError('validation_failed', {
          detail: 'O conteúdo da mensagem está incompleto para o tipo informado.',
        });
      }
      throw error;
    }

    const phone = 'phone' in message.to ? message.to.phone : null;
    const magic = phone === null ? null : magicOutcome(phone);
    if (magic === 'no_whatsapp') {
      throw new ApiError('invalid_phone', {
        detail: `O número ${phone} não tem WhatsApp (número mágico do sandbox, final 0400).`,
        hint: 'No sandbox, finais 0400, 0409, 0429 e 0500 simulam erros. Use outro final para um envio que dá certo.',
      });
    }
    if (magic === 'disconnected' || meta.status !== 'connected') {
      throw new ApiError('instance_disconnected', {
        detail:
          magic === 'disconnected'
            ? 'A instância está desconectada (número mágico do sandbox, final 0409).'
            : `A instância ${toPublicId('inst', meta.instanceId)} está desconectada.`,
        hint:
          magic === 'disconnected'
            ? 'Trate este erro avisando que o WhatsApp precisa ser reconectado. Use outro final para um envio que dá certo.'
            : 'Reconecte a instância de teste no painel e envie de novo.',
      });
    }
    if (magic === 'rate_limited') {
      throw new ApiError('rate_limited', {
        detail: 'Limite de envio atingido (número mágico do sandbox, final 0429).',
        hint: 'Espere o tempo do header Retry-After e tente de novo, sem repetir em laço.',
        retryAfter: MAGIC_RATE_LIMIT_RETRY_AFTER,
      });
    }

    const messageId = input.messageId ?? randomId('msg');
    const source = input.source ?? 'api';
    const now = this.#now();
    const acceptedAt = new Date(now).toISOString();
    const chat = await chatOf(meta.instanceId, message);

    if (magic === 'async_failure') {
      meta.pending.push({
        at: now + FAILED_AFTER_MS,
        type: 'message.failed',
        source,
        data: {
          message_id: messageId,
          status: 'failed',
          chat,
          error: {
            code: 'provider_unavailable',
            detail: 'Falha simulada na entrega (número mágico do sandbox, final 0500).',
          },
        },
      });
      await this.#save(meta);
      await this.#schedule(meta);
      return { messageId, status: 'queued', acceptedAt };
    }

    await this.#emit(meta, 'message.sent', source, {
      message_id: messageId,
      status: 'sent',
      type: message.content.type,
      chat,
    });
    meta.pending.push(
      {
        at: now + DELIVERED_AFTER_MS,
        type: 'message.status',
        source,
        data: { message_id: messageId, status: 'delivered' },
      },
      {
        at: now + READ_AFTER_MS,
        type: 'message.status',
        source,
        data: { message_id: messageId, status: 'read' },
      },
    );
    await this.#save(meta);
    await this.#schedule(meta);
    return { messageId, status: 'sent', acceptedAt };
  }

  /** "Simular mensagem recebida" (D-26): um contato manda texto para a instância. */
  async simulateInbound(
    target: SandboxTarget,
    input: SandboxInboundInput,
  ): Promise<SandboxInboundResult> {
    const meta = await this.#ensure(target);
    if (typeof input.from !== 'string' || !isE164(input.from)) {
      throw new ApiError('invalid_phone', {
        detail: 'O número de quem manda precisa estar no formato E.164.',
        hint: 'Exemplo: +5511988887777.',
      });
    }
    const text = typeof input.text === 'string' ? input.text : '';
    if (text.trim() === '' || [...text].length > MAX_INBOUND_TEXT_LENGTH) {
      throw new ApiError('validation_failed', {
        detail: `O texto da mensagem simulada precisa ter de 1 a ${MAX_INBOUND_TEXT_LENGTH} caracteres.`,
        hint: 'Escreva a mensagem que o contato mandaria.',
      });
    }
    const name =
      typeof input.name === 'string' && input.name.trim() !== '' ? input.name.trim() : null;
    if (meta.status !== 'connected') {
      throw new ApiError('instance_disconnected', {
        detail: `A instância ${toPublicId('inst', meta.instanceId)} está desconectada.`,
        hint: 'Reconecte a instância de teste no painel e simule de novo.',
      });
    }

    const messageId = randomId('msg');
    const event = await this.#emit(meta, 'message.received', 'phone', {
      chat: {
        chat_id: await phoneChatId(meta.instanceId, input.from),
        type: 'user',
        phone: input.from,
        name,
      },
      message: { id: messageId, type: 'text', text },
    });
    await this.#save(meta);
    return { messageId, eventId: event.id };
  }

  /** Simula a queda da sessão (D-93.7): `instance.disconnected` com o `reason` dado. */
  async disconnect(
    target: SandboxTarget,
    reason: DisconnectReason = 'logged_out',
  ): Promise<SandboxStatusResult> {
    if (!DISCONNECT_REASONS.includes(reason)) {
      throw new ApiError('validation_failed', {
        detail: `\`reason\` precisa ser um destes: ${DISCONNECT_REASONS.join(', ')}.`,
      });
    }
    const meta = await this.#ensure(target);
    if (meta.status === 'connected') {
      meta.status = 'disconnected';
      // Status pendentes de mensagens não chegam mais: a sessão caiu.
      meta.pending = [];
      await this.#emit(meta, 'instance.disconnected', null, { reason });
      await this.#save(meta);
      await this.#schedule(meta);
    }
    return statusOf(meta);
  }

  /** Eventos gravados, do mais antigo ao mais novo; com `after`, só os posteriores a ele. */
  async events(target: SandboxTarget, after?: string): Promise<WebhookEvent[]> {
    const meta = await this.#storage.get<SandboxMeta>(META_KEY);
    if (meta === undefined) return [];
    assertSameTarget(meta, target);
    const stored = await this.#storage.list<WebhookEvent>(EVENT_PREFIX);
    const events = [...stored.entries()]
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([, event]) => event);
    if (after === undefined) return events;
    const index = events.findIndex((event) => event.id === after);
    return index === -1 ? events : events.slice(index + 1);
  }

  /** Apaga o sandbox da instância (a instância de teste foi excluída). Idempotente. */
  async delete(target: SandboxTarget): Promise<void> {
    const meta = await this.#storage.get<SandboxMeta>(META_KEY);
    if (meta !== undefined) assertSameTarget(meta, target);
    await this.#storage.deleteAlarm();
    await this.#storage.deleteAll();
  }

  /** Alarme do DO: emite os eventos que venceram e agenda o próximo. */
  async alarm(): Promise<void> {
    const meta = await this.#storage.get<SandboxMeta>(META_KEY);
    if (meta === undefined) return;
    const now = this.#now();
    const due = meta.pending.filter((p) => p.at <= now).sort((a, b) => a.at - b.at);
    meta.pending = meta.pending.filter((p) => p.at > now);
    for (const pending of due) {
      await this.#emit(meta, pending.type, pending.source, pending.data, pending.at);
    }
    await this.#save(meta);
    await this.#schedule(meta);
  }

  async #ensure(target: SandboxTarget): Promise<SandboxMeta> {
    const existing = await this.#storage.get<SandboxMeta>(META_KEY);
    if (existing !== undefined) {
      assertSameTarget(existing, target);
      return existing;
    }
    if (!isE164(target.phone)) throw new Error('sandbox: número da instância fora de E.164');
    // Primeiro toque: a instância de teste "conecta" na hora (D-26).
    const meta: SandboxMeta = {
      tenantId: target.tenantId,
      projectId: target.projectId,
      instanceId: target.instanceId,
      phone: target.phone,
      status: 'connected',
      seq: 0,
      pending: [],
    };
    await this.#emit(meta, 'instance.connected', null, { phone: meta.phone });
    await this.#save(meta);
    return meta;
  }

  async #emit(
    meta: SandboxMeta,
    type: WebhookEventType,
    source: WebhookEventSource | null,
    data: Record<string, unknown>,
    at: number = this.#now(),
  ): Promise<WebhookEvent> {
    const isMessage = type.startsWith('message.');
    const event: WebhookEvent = {
      id: randomId('evt'),
      type,
      created_at: new Date(at).toISOString(),
      livemode: false,
      project_id: toPublicId('proj', meta.projectId),
      instance_id: toPublicId('inst', meta.instanceId),
      connected_phone: meta.status === 'connected' ? meta.phone : null,
      api_version: SANDBOX_API_VERSION,
      from_me: isMessage ? type !== 'message.received' : null,
      source,
      redelivered: false,
      data,
    };
    meta.seq += 1;
    await this.#storage.put(eventKey(meta.seq), event);
    if (meta.seq > MAX_STORED_EVENTS) {
      await this.#storage.delete([eventKey(meta.seq - MAX_STORED_EVENTS)]);
    }
    this.#onEvent?.(meta.tenantId, event);
    return event;
  }

  async #save(meta: SandboxMeta): Promise<void> {
    await this.#storage.put(META_KEY, meta);
  }

  async #schedule(meta: SandboxMeta): Promise<void> {
    if (meta.pending.length === 0) {
      await this.#storage.deleteAlarm();
      return;
    }
    await this.#storage.setAlarm(Math.min(...meta.pending.map((p) => p.at)));
  }
}

/** Storage em memória com o mesmo comportamento do DO, para os testes em Node. */
export class MemorySandboxStorage implements SandboxStorage {
  readonly data = new Map<string, unknown>();
  alarmAt: number | null = null;

  async get<T>(key: string): Promise<T | undefined> {
    const value = this.data.get(key);
    return value === undefined ? undefined : (structuredClone(value) as T);
  }
  async put<T>(key: string, value: T): Promise<void> {
    this.data.set(key, structuredClone(value));
  }
  async delete(keys: string[]): Promise<void> {
    for (const key of keys) this.data.delete(key);
  }
  async deleteAll(): Promise<void> {
    this.data.clear();
  }
  async list<T>(prefix: string): Promise<Map<string, T>> {
    const out = new Map<string, T>();
    for (const [key, value] of this.data) {
      if (key.startsWith(prefix)) out.set(key, structuredClone(value) as T);
    }
    return out;
  }
  async setAlarm(time: number): Promise<void> {
    this.alarmAt = time;
  }
  async deleteAlarm(): Promise<void> {
    this.alarmAt = null;
  }
}

function statusOf(meta: SandboxMeta): SandboxStatusResult {
  return { status: meta.status, phone: meta.status === 'connected' ? meta.phone : null };
}

/** O DO pertence a um tenant e a uma instância; qualquer outro alvo é `404` (D-76). */
function assertSameTarget(meta: SandboxMeta, target: SandboxTarget): void {
  if (
    meta.tenantId !== target.tenantId ||
    meta.instanceId !== target.instanceId ||
    meta.projectId !== target.projectId
  ) {
    throw new ApiError('not_found', {
      detail: 'Instância não encontrada.',
      hint: 'Confira o id da instância e se a key é do mesmo projeto.',
    });
  }
}

function fromProviderError(error: ProviderError): ApiError {
  // A mensagem do provider já é em pt-BR e nunca carrega conteúdo (D-40).
  return new ApiError(error.code, {
    detail: error.message,
    ...(error.code === 'invalid_phone' && {
      hint: 'Envie o número em E.164, com + e DDI, ex.: +5511988887777.',
    }),
  });
}

/** Forma mínima antes da validação do provider (o corpo chega por JSON ao DO). */
function isMessageShape(value: unknown): value is OutgoingMessage {
  if (typeof value !== 'object' || value === null) return false;
  const { to, content } = value as { to?: unknown; content?: unknown };
  const toOk =
    typeof to === 'object' &&
    to !== null &&
    (typeof (to as { phone?: unknown }).phone === 'string' ||
      typeof (to as { address?: unknown }).address === 'string');
  return (
    toOk &&
    typeof content === 'object' &&
    content !== null &&
    typeof (content as { type?: unknown }).type === 'string'
  );
}

/**
 * O `chat` do evento de envio, no mesmo formato do `message.received` (D-93.2): `chat_id` opaco
 * e estável, igual ao do mesmo contato nos eventos recebidos. O `address` do provider é interno
 * (pode ser um JID) e nunca aparece no evento; só o `chat_id` derivado dele.
 */
async function chatOf(
  instanceId: string,
  message: OutgoingMessage,
): Promise<Record<string, unknown>> {
  if ('phone' in message.to) {
    const phone = message.to.phone;
    return { chat_id: await phoneChatId(instanceId, phone), type: 'user', phone };
  }
  return { chat_id: await chatId(instanceId, `address:${message.to.address}`) };
}

/** Chave ordenável do evento `seq` (ordem lexicográfica = ordem de chegada). */
function eventKey(seq: number): string {
  return `${EVENT_PREFIX}${String(seq).padStart(12, '0')}`;
}

const ALPHABET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';

/** Id aleatório `<prefixo>_<22 caracteres base62>` (D-18). */
export function randomId(prefix: 'msg' | 'evt'): string {
  return `${prefix}_${base62(crypto.getRandomValues(new Uint8Array(22)))}`;
}

function base62(bytes: Uint8Array): string {
  let out = '';
  for (const byte of bytes) out += ALPHABET[byte % 62];
  return out;
}

/**
 * `chat_id` do contato `phone` (E.164) na instância `instanceId` (uuid interno). Fonte única:
 * o envio da API (`messages/chat.ts`) usa esta mesma função, então a resposta do envio e os
 * eventos `message.sent`/`message.received` do mesmo contato sempre trazem o mesmo id.
 */
export function phoneChatId(instanceId: string, phone: string): Promise<string> {
  return chatId(instanceId, `phone:${phone}`);
}

/**
 * `chat_id` opaco e estável do contato nesta instância (D-93.2): o JID nunca aparece. Sai do
 * SHA-256 de instância + número (ou `address`), então o mesmo contato tem sempre o mesmo id,
 * no envio e no recebimento.
 */
async function chatId(instanceId: string, key: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(`${instanceId}:${key}`),
  );
  return `chat_${base62(new Uint8Array(digest).slice(0, 22))}`;
}
