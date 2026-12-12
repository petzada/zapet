// `InboxApi` de verdade: rotas de sessão do painel em `/dashboard/inbox` (F3-21) e, para a lista
// de instâncias, `/dashboard/instances`, com o cookie de sessão (nunca uma API key: a `/v1` é da
// key do projeto e recusa navegador). Formato das rotas em `@zapet/contracts`
// (`dashboard-inbox.ts`). Erros em problem+json (D-21): `hint` e `detail` chegam prontos.
import {
  DASHBOARD_INBOX_PATH,
  DASHBOARD_INSTANCES_PATH,
  type DashboardInboxChat,
  type DashboardInboxChatDetail,
  type DashboardInboxChatList,
  type DashboardInboxMessage,
  type DashboardInboxMessageList,
  type DashboardInstance,
  type InboxChat,
  type InboxSettingsUpdateRequest,
} from '@zapet/contracts';
import { formatPhone } from '../inicio';
import type {
  ChatDetail,
  ChatPage,
  ChatPreview,
  InboxApi,
  InboxInstance,
  InboxMode,
  MessagePage,
  PanelChat,
  PanelMessage,
} from './api';

export { DASHBOARD_INBOX_PATH };

export interface InboxApiOptions {
  /** Origem da API, sem barra no fim. */
  readonly baseUrl: string;
  readonly fetch?: typeof fetch;
}

/** Resposta de erro da API (problem+json): `status`, `code` e o texto pronto para a tela. */
export class InboxRequestError extends Error {
  readonly status: number;
  readonly code: string | null;
  readonly detail: string | null;
  readonly hint: string | null;

  constructor(status: number, problem: Record<string, unknown> | null) {
    super(`A API da Inbox respondeu ${status}.`);
    this.name = 'InboxRequestError';
    this.status = status;
    this.code = typeof problem?.code === 'string' ? problem.code : null;
    this.detail = typeof problem?.detail === 'string' ? problem.detail : null;
    this.hint = typeof problem?.hint === 'string' ? problem.hint : null;
  }
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const str = (value: unknown): string | null =>
  typeof value === 'string' && value !== '' ? value : null;

function isChat(value: unknown): value is InboxChat {
  return (
    isObject(value) &&
    typeof value.id === 'string' &&
    (value.type === 'user' || value.type === 'group') &&
    typeof value.last_message_at === 'string' &&
    typeof value.created_at === 'string'
  );
}

function isMessage(value: unknown): value is DashboardInboxMessage {
  return (
    isObject(value) &&
    isObject(value.message) &&
    typeof value.message.id === 'string' &&
    typeof value.message.chat_id === 'string' &&
    typeof value.message.type === 'string' &&
    typeof value.message.created_at === 'string'
  );
}

/** Conversa da API → conversa da tela. */
export function toChat(instanceId: string, body: InboxChat | DashboardInboxChat): PanelChat {
  const preview = 'last_message' in body ? body.last_message : null;
  return {
    id: body.id,
    instanceId,
    type: body.type,
    phone: body.phone === null ? null : formatPhone(body.phone),
    name: str(body.name),
    lastMessageAt: body.last_message_at,
    createdAt: body.created_at,
    preview:
      preview &&
      ({
        type: preview.type,
        text: preview.text,
        fromMe: preview.from_me,
        deleted: preview.deleted,
        seconds: preview.seconds,
      } satisfies ChatPreview),
  };
}

/** Mensagem da API → mensagem da tela. O conteúdo fica como texto; nada vira HTML. */
export function toMessage(body: DashboardInboxMessage): PanelMessage {
  const message = body.message;
  const content = message as unknown as Record<string, unknown>;
  const inner = isObject(content[message.type])
    ? (content[message.type] as Record<string, unknown>)
    : {};
  return {
    id: message.id,
    chatId: message.chat_id,
    instanceId: message.instance_id,
    fromMe: message.from_me,
    source: message.source,
    status: message.status,
    type: message.type,
    text: message.type === 'text' ? str(message.text) : str(inner.caption),
    filename: str(inner.filename),
    seconds: typeof inner.seconds === 'number' ? inner.seconds : null,
    mediaUrl: body.media?.url ?? null,
    createdAt: message.created_at,
    editedAt: message.edited_at,
    deletedAt: message.deleted_at,
    agentName: body.agent_name,
    raw: message,
  };
}

function toDetail(instanceId: string, body: DashboardInboxChatDetail): ChatDetail {
  return {
    chat: toChat(instanceId, body.chat),
    messages: body.messages,
    received: body.received,
    agentPausedUntil: body.agent_paused_until,
    agentPauseReason: body.agent_pause_reason,
    retentionDays: body.retention_days,
  };
}

function toInstance(body: DashboardInstance): InboxInstance {
  return {
    id: body.id,
    projectId: body.project_id,
    name: body.name,
    phone: body.connected_phone === null ? null : formatPhone(body.connected_phone),
    status: body.status,
  };
}

export function createInboxApi(options: InboxApiOptions): InboxApi {
  const base = options.baseUrl.replace(/\/+$/, '');
  const doFetch = options.fetch ?? ((input, init) => fetch(input, init));

  async function raw(method: string, path: string, body?: unknown): Promise<Response> {
    const response = await doFetch(`${base}${path}`, {
      method,
      credentials: 'include',
      headers: {
        Accept: 'application/json',
        ...(body !== undefined && { 'Content-Type': 'application/json' }),
      },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });
    if (!response.ok) {
      const parsed: unknown = await response.json().catch(() => null);
      throw new InboxRequestError(response.status, isObject(parsed) ? parsed : null);
    }
    return response;
  }

  async function call(method: string, path: string, body?: unknown): Promise<unknown> {
    const response = await raw(method, path, body);
    return response.json().catch(() => null);
  }

  const instance = (id: string) => `${DASHBOARD_INBOX_PATH}/instances/${encodeURIComponent(id)}`;
  const chatPath = (id: string, chatId: string) =>
    `${instance(id)}/chats/${encodeURIComponent(chatId)}`;

  async function detail(instanceId: string, method: string, path: string): Promise<ChatDetail> {
    const parsed = await call(method, path);
    if (!isObject(parsed) || !isChat(parsed.chat)) throw new InboxRequestError(502, null);
    return toDetail(instanceId, parsed as unknown as DashboardInboxChatDetail);
  }

  return {
    async instances(projectId: string, mode: InboxMode) {
      const query = new URLSearchParams({ project_id: projectId, mode, limit: '100' });
      const parsed = await call('GET', `${DASHBOARD_INSTANCES_PATH}?${query}`);
      if (!isObject(parsed) || !Array.isArray(parsed.data)) throw new InboxRequestError(502, null);
      return (parsed.data as DashboardInstance[]).map(toInstance);
    },
    async chats(instanceId, startingAfter) {
      const query = new URLSearchParams({ limit: '50' });
      if (startingAfter) query.set('starting_after', startingAfter);
      const parsed = await call('GET', `${instance(instanceId)}/chats?${query}`);
      if (!isObject(parsed) || !Array.isArray(parsed.data) || !parsed.data.every(isChat)) {
        throw new InboxRequestError(502, null);
      }
      const body = parsed as unknown as DashboardInboxChatList;
      return {
        chats: body.data.map((chat) => toChat(instanceId, chat)),
        hasMore: body.has_more === true,
        inboxEnabled: body.inbox_enabled !== false,
        retentionDays: body.retention_days,
      } satisfies ChatPage;
    },
    async messages(instanceId, { chatId, q, startingAfter }) {
      const query = new URLSearchParams({ limit: '50' });
      if (chatId) query.set('chat_id', chatId);
      if (q) query.set('q', q);
      if (startingAfter) query.set('starting_after', startingAfter);
      const parsed = await call('GET', `${instance(instanceId)}/messages?${query}`);
      if (!isObject(parsed) || !Array.isArray(parsed.data) || !parsed.data.every(isMessage)) {
        throw new InboxRequestError(502, null);
      }
      const body = parsed as unknown as DashboardInboxMessageList;
      return {
        messages: body.data.map(toMessage),
        hasMore: body.has_more === true,
        chats: (Array.isArray(body.chats) ? body.chats.filter(isChat) : []).map((chat) =>
          toChat(instanceId, chat),
        ),
        retentionDays: body.retention_days,
      } satisfies MessagePage;
    },
    chat: (instanceId, chatId) => detail(instanceId, 'GET', chatPath(instanceId, chatId)),
    resumeAgent: (instanceId, chatId) =>
      detail(instanceId, 'POST', `${chatPath(instanceId, chatId)}/agent/resume`),
    async exportChat(instanceId, chatId, format) {
      const response = await raw('GET', `${chatPath(instanceId, chatId)}/data?format=${format}`);
      return response.blob();
    },
    async deleteChat(instanceId, chatId) {
      const parsed = await call('DELETE', `${chatPath(instanceId, chatId)}/data`);
      if (!isObject(parsed) || typeof parsed.deleted_messages !== 'number') {
        throw new InboxRequestError(502, null);
      }
      return { deletedMessages: parsed.deleted_messages };
    },
    async setInbox(instanceId, enabled) {
      const parsed = await call('PATCH', `${instance(instanceId)}/inbox`, {
        enabled,
        ...(!enabled && { existing_data: 'expire' }),
      } satisfies InboxSettingsUpdateRequest);
      if (!isObject(parsed) || typeof parsed.enabled !== 'boolean') {
        throw new InboxRequestError(502, null);
      }
      return parsed.enabled;
    },
  };
}
