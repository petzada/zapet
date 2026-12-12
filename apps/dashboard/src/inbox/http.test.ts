import type {
  DashboardInboxChatDetail,
  DashboardInboxChatList,
  DashboardInboxMessageList,
} from '@zapet/contracts';
import { describe, expect, it } from 'vitest';
import { createInboxApi, InboxRequestError } from './http';

const BASE = 'https://api.exemplo.test';
const INSTANCE = 'inst_0123456789abcdefghijkl';
const CHAT = 'chat_0123456789abcdefghijkl';
const AT = '2026-12-12T17:22:05.000Z';

const chat = {
  id: CHAT,
  type: 'user' as const,
  phone: '+5511981234567',
  name: 'Mariana',
  last_message_at: AT,
  created_at: '2026-10-02T12:00:00.000Z',
};

const json = (value: unknown, status = 200) =>
  new Response(JSON.stringify(value), {
    status,
    headers: { 'Content-Type': status >= 400 ? 'application/problem+json' : 'application/json' },
  });

function recorder(respond: (method: string, url: string) => Response) {
  const calls: { method: string; url: string; init: RequestInit | undefined }[] = [];
  const fetch = async (url: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ method: init?.method ?? 'GET', url: String(url), init });
    return respond(init?.method ?? 'GET', String(url));
  };
  return { calls, fetch: fetch as typeof globalThis.fetch };
}

describe('createInboxApi (F3-21)', () => {
  it('lista as conversas pela sessão, com a prévia e o prazo', async () => {
    const body: DashboardInboxChatList = {
      data: [
        {
          ...chat,
          last_message: { type: 'audio', text: null, from_me: false, deleted: false, seconds: 42 },
        },
      ],
      has_more: true,
      inbox_enabled: true,
      retention_days: 30,
    };
    const { calls, fetch } = recorder(() => json(body));
    const api = createInboxApi({ baseUrl: `${BASE}/`, fetch });
    const page = await api.chats(INSTANCE, 'chat_anterior');
    expect(calls[0]?.url).toBe(
      `${BASE}/dashboard/inbox/instances/${INSTANCE}/chats?limit=50&starting_after=chat_anterior`,
    );
    expect(calls[0]?.init?.credentials).toBe('include');
    expect(page).toMatchObject({ hasMore: true, inboxEnabled: true, retentionDays: 30 });
    expect(page.chats[0]).toMatchObject({
      id: CHAT,
      instanceId: INSTANCE,
      phone: '+55 11 98123-4567',
      preview: { type: 'audio', seconds: 42, fromMe: false },
    });
  });

  it('busca com `q` e converte a mensagem sem mexer no conteúdo', async () => {
    const body: DashboardInboxMessageList = {
      data: [
        {
          message: {
            id: 'msg_0123456789abcdefghijkl',
            instance_id: INSTANCE,
            chat_id: CHAT,
            sender_chat_id: null,
            from_me: false,
            source: 'phone',
            status: null,
            type: 'image',
            image: { media_id: 'med_x', caption: '<b>boleto</b>' },
            created_at: AT,
            edited_at: null,
            deleted_at: null,
          } as DashboardInboxMessageList['data'][number]['message'],
          media: { url: `${BASE}/media/tok`, expires_at: AT },
          agent_name: null,
        },
      ],
      has_more: false,
      chats: [chat],
      retention_days: 7,
    };
    const { calls, fetch } = recorder(() => json(body));
    const page = await createInboxApi({ baseUrl: BASE, fetch }).messages(INSTANCE, {
      q: 'boleto & cia',
    });
    expect(new URL(calls[0]?.url ?? '').searchParams.get('q')).toBe('boleto & cia');
    expect(page.messages[0]).toMatchObject({
      type: 'image',
      text: '<b>boleto</b>',
      mediaUrl: `${BASE}/media/tok`,
    });
    expect(page.chats[0]?.name).toBe('Mariana');
    expect(page.retentionDays).toBe(7);
  });

  it('contato, devolver ao agente, exportar, apagar e ligar a Inbox', async () => {
    const detail: DashboardInboxChatDetail = {
      chat,
      messages: 47,
      received: 31,
      agent_paused_until: null,
      agent_pause_reason: null,
      retention_days: 30,
    };
    const { calls, fetch } = recorder((method, url) => {
      if (url.endsWith('/data?format=csv')) return new Response('a,b\n1,2', { status: 200 });
      if (method === 'DELETE') return json({ chat_id: CHAT, deleted: true, deleted_messages: 47 });
      if (method === 'PATCH') return json({ instance_id: INSTANCE, enabled: true });
      return json(detail);
    });
    const api = createInboxApi({ baseUrl: BASE, fetch });
    expect((await api.chat(INSTANCE, CHAT)).messages).toBe(47);
    await api.resumeAgent(INSTANCE, CHAT);
    expect(await (await api.exportChat(INSTANCE, CHAT, 'csv')).text()).toBe('a,b\n1,2');
    expect(await api.deleteChat(INSTANCE, CHAT)).toEqual({ deletedMessages: 47 });
    expect(await api.setInbox(INSTANCE, true)).toBe(true);
    expect(calls.map((c) => `${c.method} ${c.url.replace(BASE, '')}`)).toEqual([
      `GET /dashboard/inbox/instances/${INSTANCE}/chats/${CHAT}`,
      `POST /dashboard/inbox/instances/${INSTANCE}/chats/${CHAT}/agent/resume`,
      `GET /dashboard/inbox/instances/${INSTANCE}/chats/${CHAT}/data?format=csv`,
      `DELETE /dashboard/inbox/instances/${INSTANCE}/chats/${CHAT}/data`,
      `PATCH /dashboard/inbox/instances/${INSTANCE}/inbox`,
    ]);
    expect(JSON.parse(String(calls[4]?.init?.body))).toEqual({ enabled: true });
  });

  it('erro em problem+json vira InboxRequestError com o hint', async () => {
    const { fetch } = recorder(() =>
      json({ code: 'not_found', detail: 'Não existe.', hint: 'Confira o ID.' }, 404),
    );
    const failure = await createInboxApi({ baseUrl: BASE, fetch })
      .chats(INSTANCE)
      .catch((e: unknown) => e);
    expect(failure).toBeInstanceOf(InboxRequestError);
    expect(failure).toMatchObject({ status: 404, code: 'not_found', hint: 'Confira o ID.' });
  });
});
