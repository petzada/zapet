// Servidor falso da Inbox, para os testes e para olhar a tela no `pnpm dev` sem API. Os nomes e
// as mensagens são os dos quadros de design (pessoas e empresas inventadas). As regras que a tela
// vê são as da API: prazo da instância (D-140), busca de 3 a 100 caracteres sem diferenciar
// maiúsculas, apagar os dados some com a conversa, Inbox desligada não guarda.
import type { InboxMessage, InstanceStatus } from '@zapet/contracts';
import type {
  AgentPause,
  ChatDetail,
  ChatPage,
  ExportFormat,
  InboxApi,
  InboxInstance,
  InboxMode,
  MessagePage,
  MessageQuery,
  PanelChat,
  PanelMessage,
} from '../api';
import { SEARCH_MAX, SEARCH_MIN } from '../api';
import { InboxRequestError } from '../http';

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

export interface FakeInstanceSeed extends InboxInstance {
  readonly mode?: InboxMode;
  readonly inboxEnabled?: boolean;
  readonly retentionDays?: number;
}

export interface FakeInboxOptions {
  readonly instances?: readonly FakeInstanceSeed[];
  readonly chats?: readonly PanelChat[];
  readonly messages?: readonly PanelMessage[];
  /** Pausa do agente por `chat_id`. */
  readonly pauses?: Readonly<Record<string, AgentPause>>;
  /** Tamanho da página (para ver "Carregar mais"). */
  readonly pageSize?: number;
  readonly now?: () => Date;
}

export interface FakeInbox extends InboxApi {
  /** A próxima chamada falha com este erro. */
  failNext(error: Error): void;
  readonly calls: { readonly method: string; readonly args: readonly unknown[] }[];
  chatsOf(instanceId: string): readonly PanelChat[];
  inboxEnabled(instanceId: string): boolean;
}

export function createFakeInbox(options: FakeInboxOptions = {}): FakeInbox {
  const now = options.now ?? (() => new Date());
  const pageSize = options.pageSize ?? 50;
  const instances = (options.instances ?? fakeInstances()).map((i) => ({
    ...i,
    mode: i.mode ?? 'live',
    inboxEnabled: i.inboxEnabled ?? true,
    retentionDays: i.retentionDays ?? 30,
  }));
  let chats = [...(options.chats ?? [])];
  const messages = [...(options.messages ?? [])];
  const pauses = new Map(Object.entries(options.pauses ?? {}));
  const calls: { method: string; args: readonly unknown[] }[] = [];
  let pending: Error | null = null;

  const instanceOf = (id: string) => {
    const found = instances.find((i) => i.id === id);
    if (!found) throw new InboxRequestError(404, { code: 'not_found', hint: 'Confira o ID.' });
    return found;
  };
  const cutoff = (id: string) => now().getTime() - instanceOf(id).retentionDays * DAY;
  const inWindow = (m: PanelMessage) => new Date(m.createdAt).getTime() >= cutoff(m.instanceId);

  async function step<T>(method: string, args: readonly unknown[], run: () => T): Promise<T> {
    calls.push({ method, args });
    await Promise.resolve();
    if (pending) {
      const error = pending;
      pending = null;
      throw error;
    }
    return run();
  }

  function page<T extends { id: string }>(list: readonly T[], after?: string) {
    const start = after ? list.findIndex((item) => item.id === after) + 1 : 0;
    return { data: list.slice(start, start + pageSize), hasMore: start + pageSize < list.length };
  }

  function detail(instanceId: string, chatId: string): ChatDetail {
    const chat = chats.find((c) => c.id === chatId && c.instanceId === instanceId);
    if (!chat) throw new InboxRequestError(404, { code: 'not_found', hint: 'A conversa sumiu.' });
    const own = messages.filter((m) => m.chatId === chatId && inWindow(m));
    const pause = pauses.get(chatId) ?? null;
    return {
      chat,
      messages: own.length,
      received: own.filter((m) => !m.fromMe).length,
      agentPausedUntil: pause ? new Date(now().getTime() + DAY).toISOString() : null,
      agentPauseReason: pause,
      retentionDays: instanceOf(instanceId).retentionDays,
    };
  }

  return {
    calls,
    failNext(error) {
      pending = error;
    },
    chatsOf: (id) => chats.filter((c) => c.instanceId === id),
    inboxEnabled: (id) => instanceOf(id).inboxEnabled,
    instances: (projectId, mode) =>
      step('instances', [projectId, mode], () =>
        instances
          .filter((i) => i.projectId === projectId && i.mode === mode)
          .map(({ mode: _m, inboxEnabled: _e, retentionDays: _r, ...rest }) => rest),
      ),
    chats: (instanceId, startingAfter) =>
      step('chats', [instanceId, startingAfter], (): ChatPage => {
        const instance = instanceOf(instanceId);
        const visible = chats
          .filter((c) => c.instanceId === instanceId)
          .filter((c) => messages.some((m) => m.chatId === c.id && inWindow(m)))
          .sort((a, b) => b.lastMessageAt.localeCompare(a.lastMessageAt));
        const { data, hasMore } = page(visible, startingAfter);
        return {
          chats: data,
          hasMore,
          inboxEnabled: instance.inboxEnabled,
          retentionDays: instance.retentionDays,
        };
      }),
    messages: (instanceId, query: MessageQuery) =>
      step('messages', [instanceId, query], (): MessagePage => {
        const instance = instanceOf(instanceId);
        const q = query.q?.trim();
        if (q !== undefined && ([...q].length < SEARCH_MIN || [...q].length > SEARCH_MAX)) {
          throw new InboxRequestError(422, { code: 'validation_failed' });
        }
        const list = messages
          .filter((m) => m.instanceId === instanceId && inWindow(m))
          .filter((m) => !query.chatId || m.chatId === query.chatId)
          .filter((m) => !q || (m.text ?? '').toLowerCase().includes(q.toLowerCase()))
          .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
        const { data, hasMore } = page(list, query.startingAfter);
        const ids = new Set(data.map((m) => m.chatId));
        return {
          messages: data,
          hasMore,
          chats: chats.filter((c) => c.instanceId === instanceId && ids.has(c.id)),
          retentionDays: instance.retentionDays,
        };
      }),
    chat: (instanceId, chatId) =>
      step('chat', [instanceId, chatId], () => detail(instanceId, chatId)),
    resumeAgent: (instanceId, chatId) =>
      step('resumeAgent', [instanceId, chatId], () => {
        pauses.delete(chatId);
        return detail(instanceId, chatId);
      }),
    exportChat: (instanceId, chatId, format: ExportFormat) =>
      step('exportChat', [instanceId, chatId, format], () => {
        const own = messages.filter((m) => m.chatId === chatId).map((m) => m.raw);
        const text =
          format === 'json'
            ? JSON.stringify({ chat: { id: chatId }, messages: own })
            : `message_id,created_at\n${own.map((m) => `${m.id},${m.created_at}`).join('\n')}`;
        return new Blob([text], { type: format === 'json' ? 'application/json' : 'text/csv' });
      }),
    deleteChat: (instanceId, chatId) =>
      step('deleteChat', [instanceId, chatId], () => {
        detail(instanceId, chatId);
        let deletedMessages = 0;
        for (let i = messages.length - 1; i >= 0; i -= 1) {
          if (messages[i]?.chatId === chatId) {
            messages.splice(i, 1);
            deletedMessages += 1;
          }
        }
        chats = chats.filter((c) => c.id !== chatId);
        return { deletedMessages };
      }),
    setInbox: (instanceId, enabled) =>
      step('setInbox', [instanceId, enabled], () => {
        const instance = instanceOf(instanceId);
        Object.assign(instance, { inboxEnabled: enabled });
        return enabled;
      }),
  };
}

// ── Dados dos quadros ─────────────────────────────────────────────────────────────────────────

export const FAKE_PROJECT = 'proj_fake_padrao';
export const LOJA = 'inst_fake_loja_centro';
export const PEDIDOS = 'inst_fake_pedidos';
export const AGENDA = 'inst_fake_agendamentos';
export const COBRANCA = 'inst_fake_cobranca';
export const RECEPCAO = 'inst_fake_recepcao';

const inst = (
  id: string,
  name: string,
  phone: string,
  status: InstanceStatus = 'connected',
  extra: Partial<FakeInstanceSeed> = {},
): FakeInstanceSeed => ({ id, projectId: FAKE_PROJECT, name, phone, status, ...extra });

export function fakeInstances(): FakeInstanceSeed[] {
  return [
    inst(LOJA, 'Loja Centro', '+55 11 98000-1000'),
    inst(PEDIDOS, 'Pedidos', '+55 11 98000-2000'),
    inst(AGENDA, 'Agendamentos', '+55 11 98000-3000', 'disconnected'),
    inst(COBRANCA, 'Cobrança', '+55 11 98000-4000'),
    inst(RECEPCAO, 'Clínica Sorriso · Recepção', '+55 11 98000-5000', 'connected', {
      inboxEnabled: false,
    }),
  ];
}

let seq = 0;
function nextMsg(): string {
  seq += 1;
  return `msg_fake${String(seq).padStart(18, '0')}`;
}

export interface MessageSeed {
  readonly chat: PanelChat;
  readonly minutesAgo: number;
  readonly fromMe?: boolean;
  readonly type?: string;
  readonly text?: string | null;
  readonly filename?: string | null;
  readonly seconds?: number | null;
  readonly mediaUrl?: string | null;
  readonly status?: InboxMessage['status'];
  readonly source?: InboxMessage['source'];
  readonly edited?: boolean;
  readonly deleted?: boolean;
  readonly agentName?: string | null;
}

export function fakeMessage(seed: MessageSeed, now: Date = new Date()): PanelMessage {
  const id = nextMsg();
  const createdAt = new Date(now.getTime() - seed.minutesAgo * MINUTE).toISOString();
  const type = seed.type ?? 'text';
  const fromMe = seed.fromMe ?? false;
  const text = seed.text ?? null;
  const raw = {
    id,
    instance_id: seed.chat.instanceId,
    chat_id: seed.chat.id,
    sender_chat_id: null,
    from_me: fromMe,
    source: seed.source ?? (fromMe ? 'api' : 'phone'),
    status: fromMe ? (seed.status ?? 'read') : null,
    type,
    ...(type === 'text'
      ? text !== null && !seed.deleted && { text }
      : {
          [type]: {
            ...(text && { caption: text }),
            ...(seed.filename && { filename: seed.filename }),
            ...(seed.seconds != null && { seconds: seed.seconds }),
          },
        }),
    created_at: createdAt,
    edited_at: seed.edited ? createdAt : null,
    deleted_at: seed.deleted ? createdAt : null,
  } as InboxMessage;
  return {
    id,
    chatId: seed.chat.id,
    instanceId: seed.chat.instanceId,
    fromMe,
    source: raw.source,
    status: raw.status,
    type,
    text: seed.deleted ? null : text,
    filename: seed.filename ?? null,
    seconds: seed.seconds ?? null,
    mediaUrl: seed.mediaUrl ?? null,
    createdAt,
    editedAt: raw.edited_at,
    deletedAt: raw.deleted_at,
    agentName: seed.agentName ?? null,
    raw,
  };
}

let chatSeq = 0;
function chat(
  instanceId: string,
  name: string | null,
  phone: string | null,
  type: 'user' | 'group' = 'user',
): PanelChat {
  chatSeq += 1;
  return {
    id: `chat_fake${String(chatSeq).padStart(17, '0')}`,
    instanceId,
    type,
    phone,
    name,
    lastMessageAt: '',
    createdAt: '2026-10-02T12:00:00.000Z',
    preview: null,
  };
}

/** Quadros 01 e 06: as conversas da lista, com a última mensagem de cada uma. */
export function fakeConversations(now: Date = new Date()): {
  chats: PanelChat[];
  messages: PanelMessage[];
  mariana: PanelChat;
  fernanda: PanelChat;
} {
  const mariana = chat(LOJA, 'Mariana Figueiredo de Albuquerque Santos', '+55 11 98123-4567');
  const anon = chat(LOJA, null, '+55 21 98877-1100');
  const joao = chat(PEDIDOS, 'João Pedro', '+55 11 97777-0001');
  const ana = chat(LOJA, 'Ana Clara · Studio de Unhas Glamour Express', '+55 11 97777-0002');
  const roberto = chat(AGENDA, 'Roberto Nascimento', '+55 11 97777-0003');
  const fernanda = chat(COBRANCA, 'Fernanda Lima', '+55 11 97012-3344');
  const carlos = chat(LOJA, 'Carlos Eduardo', '+55 11 97777-0004');
  const patricia = chat(PEDIDOS, 'Patrícia Gomes', '+55 11 97777-0005');
  const equipe = chat(LOJA, 'Equipe Loja Centro — Vendas e Estoque', null, 'group');
  const m = (seed: MessageSeed) => fakeMessage(seed, now);
  const messages = [
    m({ chat: mariana, minutesAgo: 60 * 26, text: 'Oi, vocês fazem entrega em Osasco?' }),
    m({
      chat: mariana,
      minutesAgo: 42,
      text: 'Boa tarde! Comprei ontem um vestido na loja do centro',
    }),
    m({
      chat: mariana,
      minutesAgo: 41,
      fromMe: true,
      text: 'Oi, Mariana! Recebemos seu pedido #4821. Ele sai para entrega hoje à tarde.',
    }),
    m({ chat: mariana, minutesAgo: 30, type: 'image', text: 'Esse aqui, tamanho M' }),
    m({
      chat: mariana,
      minutesAgo: 25,
      fromMe: true,
      status: 'failed',
      text: 'Seu pedido está na rota 3, previsão 16h.',
    }),
    m({ chat: mariana, minutesAgo: 17, deleted: true }),
    m({
      chat: mariana,
      minutesAgo: 1,
      edited: true,
      text: 'Oi! Meu pedido #4821 ainda não chegou, consegue ver pra mim? https://exemplo.test/rastreio',
    }),
    m({ chat: anon, minutesAgo: 13, type: 'image' }),
    m({ chat: joao, minutesAgo: 25, fromMe: true, text: 'Seu pedido saiu para entrega' }),
    m({ chat: ana, minutesAgo: 112, type: 'audio', seconds: 42 }),
    m({ chat: roberto, minutesAgo: 198, fromMe: true, text: 'Confirmado para amanhã às 9h' }),
    m({
      chat: roberto,
      minutesAgo: 60 * 24,
      fromMe: true,
      agentName: 'Agendamentos',
      text: 'Posso mandar o boleto da avaliação por aqui mesmo.',
    }),
    m({
      chat: fernanda,
      minutesAgo: 60 * 20,
      text: 'O boleto de dezembro venceu ontem, ainda dá pra pagar?',
    }),
    m({
      chat: fernanda,
      minutesAgo: 60 * 20 - 1,
      fromMe: true,
      agentName: 'Cobrança',
      text: 'Dá sim, Fernanda! Gerei um novo com vencimento para amanhã. Te mando aqui em seguida.',
    }),
    m({ chat: fernanda, minutesAgo: 60 * 20 - 2, text: 'Mas me cobraram juros, isso tá certo?' }),
    m({
      chat: fernanda,
      minutesAgo: 60 * 20 - 8,
      fromMe: true,
      source: 'phone',
      text: 'Fernanda, tiramos os juros desta vez. Já mando o novo.',
    }),
    m({
      chat: fernanda,
      minutesAgo: 60 * 20 - 9,
      fromMe: true,
      type: 'document',
      filename: 'comprovante-pix-dezembro.pdf',
      status: 'delivered',
    }),
    m({ chat: carlos, minutesAgo: 60 * 28, deleted: true }),
    m({
      chat: patricia,
      minutesAgo: 60 * 24 * 3,
      text: 'Prefiro boleto em vez de Pix. Quero 2 pizzas grandes, uma de calabresa.',
    }),
    m({ chat: equipe, minutesAgo: 70, text: 'Carla: alguém viu a nota do fornecedor?' }),
  ];
  const chats = [mariana, anon, joao, ana, roberto, fernanda, carlos, patricia, equipe].map((c) => {
    const own = messages.filter((msg) => msg.chatId === c.id);
    const last = own.reduce((a, b) => (a.createdAt > b.createdAt ? a : b));
    return {
      ...c,
      lastMessageAt: last.createdAt,
      preview: {
        type: last.type,
        text: last.type === 'document' ? last.filename : last.text,
        fromMe: last.fromMe,
        deleted: last.deletedAt !== null,
        seconds: last.seconds,
      },
    };
  });
  const byId = new Map(chats.map((c) => [c.id, c]));
  return {
    chats,
    messages,
    mariana: byId.get(mariana.id) as PanelChat,
    fernanda: byId.get(fernanda.id) as PanelChat,
  };
}

/** Cenário do `pnpm dev` e dos testes: quadro 01 com a pausa do agente na conversa da Fernanda. */
export function fakeScenario(name?: string, now: Date = new Date()): FakeInbox {
  const data = fakeConversations(now);
  if (name === 'vazio')
    return createFakeInbox({ instances: [inst(LOJA, 'Meu WhatsApp', '+55 11 98000-1000')] });
  const sevenDays = name === '7';
  return createFakeInbox({
    instances: fakeInstances().map((i) => ({ ...i, ...(sevenDays && { retentionDays: 7 }) })),
    chats: data.chats,
    messages: data.messages,
    pauses: { [data.fernanda.id]: 'phone' },
    now: () => now,
  });
}
