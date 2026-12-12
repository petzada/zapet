// Sandbox do Playground em memória, para os testes e para olhar a tela no `pnpm dev` sem API.
// Segue o sandbox da API (F2-06, F2-07): telefone em qualquer formato (D-19), os números mágicos
// (`0400`, `0409`, `0429`, `0500`), a duplicata de 10 s (D-47) e o status que avança sozinho.
// Os nomes são os dos quadros de design (pessoas e empresas inventadas).
import type {
  ApiExchange,
  ChatMessage,
  Conversation,
  PlaygroundApi,
  PlaygroundInstance,
  PlaygroundMode,
  PlaygroundSetup,
  SendBody,
  SimulatedInbound,
} from '../api';
import { messagesPath } from '../compose';

export const FAKE_OWN_PHONE = '+5511999990000';
export const FAKE_CONTACT_NAME = 'Rafaela Cristina Albuquerque';

export const fakeTestInstance: PlaygroundInstance = {
  id: 'inst_7Kx2aP9',
  name: 'Atendimento da Clínica Sorriso Odontologia Integrada',
  connected: true,
  phone: '+5511900000001',
  disconnectedAt: null,
};

export const fakeDisconnectedInstance: PlaygroundInstance = {
  id: 'inst_Bt4eR2',
  name: 'Bot de Teste do Agente de IA',
  connected: false,
  phone: '+5511900000002',
  disconnectedAt: '2026-12-10T17:30:00.000Z',
};

export const fakeLiveInstance: PlaygroundInstance = {
  id: 'inst_Lc4n7R',
  name: 'Loja Centro',
  connected: true,
  phone: '+5511987654321',
  disconnectedAt: null,
};

/** Uma conversa já andando (quadro 01): enviadas e simuladas. */
export function fakeHistory(now: Date): ChatMessage[] {
  const at = (minutesAgo: number): string =>
    new Date(now.getTime() - minutesAgo * 60_000).toISOString();
  return [
    {
      id: 'msg_h1',
      direction: 'out',
      simulated: false,
      text: 'Oi! Teste do Zapet funcionando? 🚀',
      status: 'read',
      at: at(5),
    },
    {
      id: 'msg_h2',
      direction: 'in',
      simulated: true,
      text: 'Funcionando! Recebi aqui.',
      status: null,
      at: at(5),
    },
    {
      id: 'msg_h3',
      direction: 'out',
      simulated: false,
      text: 'Perfeito. Agora vou mandar uma foto.',
      status: 'delivered',
      at: at(4),
    },
  ];
}

export interface FakePlaygroundOptions {
  readonly now?: () => Date;
  readonly testInstances?: readonly PlaygroundInstance[];
  readonly liveInstances?: readonly PlaygroundInstance[];
  readonly ownPhone?: string | null;
  /** `null`: a conta ainda não mandou a 1ª mensagem (quadro 02). */
  readonly firstMessageAt?: string | null;
  readonly startedAt?: string;
  /** Conversa inicial com o WhatsApp do cadastro, por instância. */
  readonly history?: Readonly<Record<string, readonly ChatMessage[]>>;
  /** Segura o `load` até `release()` (quadro 05). */
  readonly holdLoad?: boolean;
  /** Segura cada envio até `release()` (envio lento). */
  readonly holdSend?: boolean;
  readonly failLoad?: boolean;
  /** Webhook do projeto configurado (muda a linha do evento simulado). */
  readonly webhookStatus?: number | null;
  /** Força a resposta do próximo envio (por exemplo um `503` ou `402`). */
  readonly nextResponse?: { readonly status: number; readonly body: unknown };
}

export interface FakePlayground extends PlaygroundApi {
  readonly sent: SendBody[];
  /** Solta o `load` ou o envio segurado. */
  release(): void;
  /** Muda o status de uma mensagem, como o evento do sandbox. */
  setStatus(id: string, status: ChatMessage['status'], failure?: string): void;
  respondNext(status: number, body: unknown): void;
}

const DEDUPE_MS = 10_000;

function problem(code: string, title: string, status: number, detail: string, hint: string) {
  return {
    type: `https://docs.zapet.dev/errors/${code}`,
    title,
    status,
    detail,
    code,
    hint,
    request_id: `req_fake${status}`,
  };
}

/** Telefone em qualquer formato → E.164, como a API (D-19); `null` se ambíguo. */
export function fakeNormalize(raw: string): string | null {
  const value = raw.trim();
  const only = value.replace(/\D/g, '');
  if (value.startsWith('+')) return only.length >= 8 && only.length <= 15 ? `+${only}` : null;
  if (only.startsWith('55') && (only.length === 12 || only.length === 13)) return `+${only}`;
  const local = only.startsWith('0') ? only.slice(1) : only;
  if (local.length === 10 || local.length === 11) return `+55${local}`;
  return null;
}

function summary(body: SendBody): string {
  if (body.text !== undefined) return body.text;
  if (body.image) return body.image.caption ?? '📷 Imagem';
  if (body.video) return body.video.caption ?? '🎬 Vídeo';
  if (body.audio) return '🎤 Áudio';
  if (body.document) return `📄 ${body.document.filename ?? 'Documento'}`;
  if (body.sticker) return 'Figurinha';
  if (body.location) return `📍 ${body.location.name ?? 'Localização'}`;
  if (body.contact) return `👤 ${body.contact.name}`;
  if (body.reaction) return body.reaction.emoji || 'Reação removida';
  return '';
}

export function createFakePlayground(options: FakePlaygroundOptions = {}): FakePlayground {
  const now = options.now ?? (() => new Date());
  const testInstances = [...(options.testInstances ?? [fakeTestInstance])];
  const liveInstances = [...(options.liveInstances ?? [fakeLiveInstance])];
  let firstMessageAt = options.firstMessageAt === undefined ? null : options.firstMessageAt;
  const startedAt = options.startedAt ?? new Date(now().getTime() - 108_000).toISOString();
  const ownPhone = options.ownPhone === undefined ? FAKE_OWN_PHONE : options.ownPhone;
  const chats = new Map<string, ChatMessage[]>();
  const lastSend = new Map<string, { id: string; at: number }>();
  const sent: SendBody[] = [];
  let forced = options.nextResponse ?? null;
  let waiting: (() => void)[] = [];
  let holdLoad = options.holdLoad ?? false;
  const holdSend = options.holdSend ?? false;
  let counter = 0;

  if (ownPhone) {
    for (const [instanceId, history] of Object.entries(options.history ?? {})) {
      chats.set(`${instanceId}|${ownPhone}`, [...history]);
    }
  }

  const hold = (): Promise<void> => new Promise((resolve) => waiting.push(resolve));
  const chatOf = (instanceId: string, phone: string): ChatMessage[] => {
    const key = `${instanceId}|${phone}`;
    let list = chats.get(key);
    if (!list) {
      list = [];
      chats.set(key, list);
    }
    return list;
  };
  const instance = (id: string): PlaygroundInstance | undefined =>
    [...testInstances, ...liveInstances].find((item) => item.id === id);

  function exchange(instanceId: string, status: number, body: unknown, extra = {}): ApiExchange {
    return {
      path: messagesPath(instanceId),
      status,
      durationMs: status >= 400 ? 41 : 184,
      body,
      retryAfter: null,
      duplicateOf: null,
      ...extra,
    };
  }

  return {
    sent,
    release() {
      holdLoad = false;
      const list = waiting;
      waiting = [];
      for (const resolve of list) resolve();
    },
    setStatus(id, status, failure) {
      for (const list of chats.values()) {
        const index = list.findIndex((message) => message.id === id);
        const current = list[index];
        if (current) list[index] = { ...current, status, failure: failure ?? null };
      }
    },
    respondNext(status, body) {
      forced = { status, body };
    },

    async load(_projectId, mode: PlaygroundMode): Promise<PlaygroundSetup> {
      if (holdLoad) await hold();
      if (options.failLoad) throw new Error('falha simulada ao carregar');
      return {
        instances: mode === 'live' ? liveInstances : testInstances,
        ownPhone,
        firstMessageAt,
        startedAt,
      };
    },

    async conversation(_projectId, instanceId, to): Promise<Conversation> {
      const phone = fakeNormalize(to) ?? to;
      return {
        contact: { name: phone === ownPhone ? FAKE_CONTACT_NAME : null, phone },
        messages: [...chatOf(instanceId, phone)],
      };
    },

    async send(_projectId, instanceId, body): Promise<ApiExchange> {
      sent.push(body);
      if (holdSend) await hold();
      if (forced) {
        const { status, body: response } = forced;
        forced = null;
        const retryAfter =
          typeof (response as { retry_after?: unknown })?.retry_after === 'number'
            ? (response as { retry_after: number }).retry_after
            : null;
        return exchange(instanceId, status, response, { retryAfter });
      }
      const target = instance(instanceId);
      if (!target) {
        return exchange(
          instanceId,
          404,
          problem(
            'instance_not_found',
            'Instância não encontrada',
            404,
            'Instância não encontrada.',
            'Confira o id.',
          ),
        );
      }
      const phone = fakeNormalize(body.to);
      if (!phone) {
        return exchange(
          instanceId,
          422,
          problem(
            'invalid_phone',
            'Número inválido',
            422,
            `"${body.to}" não parece um telefone.`,
            'Use DDD + número, ex.: 11 99999-9999, ou +DDI para outros países.',
          ),
        );
      }
      const ending = phone.slice(-4);
      if (ending === '0400') {
        return exchange(
          instanceId,
          422,
          problem(
            'invalid_phone',
            'Número inválido',
            422,
            'Este número não tem WhatsApp.',
            'Confira o número com a pessoa.',
          ),
        );
      }
      if (ending === '0409' || !target.connected) {
        return exchange(
          instanceId,
          409,
          problem(
            'instance_disconnected',
            'Instância desconectada',
            409,
            'A instância está desconectada.',
            'Reconecte em Instâncias e tente de novo.',
          ),
        );
      }
      if (ending === '0429') {
        return exchange(
          instanceId,
          429,
          {
            ...problem(
              'rate_limited',
              'Muitas mensagens por segundo',
              429,
              'Passou do limite de envio.',
              'Até 10 mensagens por segundo por instância. O SDK espera e tenta de novo sozinho.',
            ),
            retry_after: 1,
          },
          { retryAfter: 1, durationMs: 12 },
        );
      }
      const fingerprint = `${instanceId}|${phone}|${JSON.stringify({ ...body, to: phone })}`;
      const previous = lastSend.get(fingerprint);
      const at = now();
      const list = chatOf(instanceId, phone);
      const chat = {
        chat_id: `chat_${phone.slice(-6)}`,
        type: 'user',
        phone,
        name: phone === ownPhone ? FAKE_CONTACT_NAME : null,
      };
      if (previous && at.getTime() - previous.at < DEDUPE_MS) {
        const original = list.find((message) => message.id === previous.id);
        return exchange(
          instanceId,
          200,
          {
            id: previous.id,
            instance_id: instanceId,
            status: original?.status ?? 'sent',
            type: Object.keys(body).find((key) => key !== 'to') ?? 'text',
            chat,
            created_at: new Date(previous.at).toISOString(),
          },
          { duplicateOf: previous.id },
        );
      }
      counter += 1;
      const id = `msg_fake${counter}`;
      const queued = ending === '0500';
      list.push({
        id,
        direction: 'out',
        simulated: false,
        text: summary(body),
        status: queued ? 'queued' : 'sent',
        at: at.toISOString(),
      });
      lastSend.set(fingerprint, { id, at: at.getTime() });
      if (firstMessageAt === null) firstMessageAt = at.toISOString();
      return exchange(instanceId, queued ? 202 : 201, {
        id,
        instance_id: instanceId,
        status: queued ? 'queued' : 'sent',
        type: Object.keys(body).find((key) => key !== 'to') ?? 'text',
        chat,
        created_at: at.toISOString(),
      });
    },

    async simulateInbound(_projectId, instanceId, to): Promise<SimulatedInbound> {
      const phone = fakeNormalize(to) ?? to;
      counter += 1;
      const message: ChatMessage = {
        id: `msg_fakein${counter}`,
        direction: 'in',
        simulated: true,
        text: 'Quero remarcar para sexta',
        status: null,
        at: now().toISOString(),
      };
      chatOf(instanceId, phone).push(message);
      return {
        message,
        event: {
          event: 'message.received',
          source: 'playground',
          chat: {
            chat_id: `chat_${phone.slice(-6)}`,
            name: phone === ownPhone ? FAKE_CONTACT_NAME : null,
          },
          message: { id: message.id, text: message.text },
        },
        deliveryStatus: options.webhookStatus === undefined ? 200 : options.webhookStatus,
      };
    },
  };
}
