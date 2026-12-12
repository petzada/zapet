// `PlaygroundApi` de verdade: rotas de sessão do painel em `/dashboard/playground`, com o
// cookie do painel (a pessoa não precisa colar uma key para testar).
//
//   GET  /dashboard/playground/{project}?mode=test|live         → setup
//   POST /dashboard/playground/{project}/instances/{id}/conversation      { to } → conversa
//   POST /dashboard/playground/{project}/instances/{id}/messages          corpo da API pública
//   POST /dashboard/playground/{project}/instances/{id}/simulate-inbound  { to } (só teste)
//
// O envio é transparente: a rota faz o mesmo que `POST /v1/instances/{id}/messages` (com
// `source: playground` nos eventos) e devolve o status, o corpo e os cabeçalhos `Retry-After` e
// `Zapet-Duplicate-Of` como a API pública. Erro da API não lança: vira a "Resposta da API".
// Só o que é do painel lança (`401` de sessão, rede, corpo fora do formato).
//
// As respostas vêm em snake_case e são lidas com defesa: corpo fora do formato vira erro.
import type { MessageStatus } from '@zapet/contracts';
import type {
  ApiExchange,
  ChatMessage,
  Conversation,
  PlaygroundApi,
  PlaygroundInstance,
  PlaygroundSetup,
  SimulatedInbound,
} from './api';
import { messagesPath } from './compose';

export const DASHBOARD_PLAYGROUND_PATH = '/dashboard/playground';

export interface PlaygroundApiOptions {
  /** Origem da API, sem barra no fim. */
  readonly baseUrl: string;
  readonly fetch?: typeof fetch;
  /** Relógio do tempo de resposta (ms). Padrão: `performance.now`. */
  readonly clock?: () => number;
}

/** Erro do painel (não da API pública): `status`, `code` e o texto pronto para a tela. */
export class PlaygroundRequestError extends Error {
  readonly status: number;
  readonly code: string | null;
  readonly detail: string | null;
  readonly hint: string | null;

  constructor(status: number, problem: Record<string, unknown> | null) {
    super(`A API do Playground respondeu ${status}.`);
    this.name = 'PlaygroundRequestError';
    this.status = status;
    this.code = typeof problem?.code === 'string' ? problem.code : null;
    this.detail = typeof problem?.detail === 'string' ? problem.detail : null;
    this.hint = typeof problem?.hint === 'string' ? problem.hint : null;
  }
}

type Json = Record<string, unknown>;

const isObject = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const textOrNull = (value: unknown): string | null => (typeof value === 'string' ? value : null);
const STATUSES: readonly MessageStatus[] = ['queued', 'sent', 'delivered', 'read', 'failed'];
const isStatus = (value: unknown): value is MessageStatus =>
  typeof value === 'string' && (STATUSES as readonly string[]).includes(value);

function toInstance(body: unknown): PlaygroundInstance | null {
  if (!isObject(body) || typeof body.id !== 'string' || typeof body.name !== 'string') return null;
  return {
    id: body.id,
    name: body.name,
    connected: body.status === 'connected',
    phone: textOrNull(body.phone),
    disconnectedAt: textOrNull(body.disconnected_at),
  };
}

/** Corpo do setup → setup da tela. `null` fora do formato. */
export function toSetup(body: unknown): PlaygroundSetup | null {
  if (!isObject(body) || !Array.isArray(body.instances) || typeof body.started_at !== 'string') {
    return null;
  }
  return {
    instances: body.instances.flatMap((item) => toInstance(item) ?? []),
    ownPhone: textOrNull(body.own_phone),
    firstMessageAt: textOrNull(body.first_message_at),
    startedAt: body.started_at,
  };
}

export function toChatMessage(body: unknown): ChatMessage | null {
  if (
    !isObject(body) ||
    typeof body.id !== 'string' ||
    (body.direction !== 'in' && body.direction !== 'out') ||
    typeof body.text !== 'string' ||
    typeof body.created_at !== 'string'
  ) {
    return null;
  }
  return {
    id: body.id,
    direction: body.direction,
    simulated: body.simulated === true,
    text: body.text,
    status: isStatus(body.status) ? body.status : null,
    at: body.created_at,
    failure: textOrNull(body.failure),
  };
}

export function toConversation(body: unknown): Conversation | null {
  if (!isObject(body) || !isObject(body.contact) || !Array.isArray(body.messages)) return null;
  const phone = textOrNull(body.contact.phone);
  if (phone === null) return null;
  return {
    contact: { name: textOrNull(body.contact.name), phone },
    messages: body.messages.flatMap((item) => toChatMessage(item) ?? []),
  };
}

export function createPlaygroundApi(options: PlaygroundApiOptions): PlaygroundApi {
  const baseUrl = options.baseUrl.replace(/\/+$/, '');
  const doFetch = options.fetch ?? ((input, init) => globalThis.fetch(input, init));
  const clock = options.clock ?? (() => performance.now());

  const url = (projectId: string, path = ''): string =>
    `${baseUrl}${DASHBOARD_PLAYGROUND_PATH}/${encodeURIComponent(projectId)}${path}`;
  const instancePath = (instanceId: string, action: string): string =>
    `/instances/${encodeURIComponent(instanceId)}/${action}`;

  function request(target: string, method: 'GET' | 'POST', body?: unknown): Promise<Response> {
    return doFetch(target, {
      method,
      credentials: 'include',
      // Conteúdo de mensagem: nada de cache.
      cache: 'no-store',
      headers: {
        Accept: 'application/json',
        ...(body !== undefined && { 'Content-Type': 'application/json' }),
      },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });
  }

  async function call<T>(
    target: string,
    method: 'GET' | 'POST',
    read: (body: unknown) => T | null,
    body?: unknown,
  ): Promise<T> {
    const response = await request(target, method, body);
    const parsed: unknown = await response.json().catch(() => null);
    if (!response.ok) {
      throw new PlaygroundRequestError(response.status, isObject(parsed) ? parsed : null);
    }
    const value = read(parsed);
    if (value === null) throw new PlaygroundRequestError(response.status, null);
    return value;
  }

  return {
    load(projectId, mode) {
      return call(url(projectId, `?${new URLSearchParams({ mode }).toString()}`), 'GET', toSetup);
    },
    conversation(projectId, instanceId, to) {
      return call(
        url(projectId, instancePath(instanceId, 'conversation')),
        'POST',
        toConversation,
        { to },
      );
    },
    async send(projectId, instanceId, body): Promise<ApiExchange> {
      const started = clock();
      const response = await request(
        url(projectId, instancePath(instanceId, 'messages')),
        'POST',
        body,
      );
      const parsed: unknown = await response.json().catch(() => null);
      const durationMs = clock() - started;
      // Sessão do painel caiu: não é resposta da API pública, é do painel.
      if (response.status === 401) {
        throw new PlaygroundRequestError(401, isObject(parsed) ? parsed : null);
      }
      const retry = Number(response.headers.get('Retry-After'));
      return {
        path: messagesPath(instanceId),
        status: response.status,
        durationMs,
        body: parsed,
        retryAfter: Number.isFinite(retry) && retry > 0 ? retry : null,
        duplicateOf: response.headers.get('Zapet-Duplicate-Of'),
      };
    },
    simulateInbound(projectId, instanceId, to) {
      return call(
        url(projectId, instancePath(instanceId, 'simulate-inbound')),
        'POST',
        (body): SimulatedInbound | null => {
          if (!isObject(body)) return null;
          const message = toChatMessage(body.message);
          if (!message) return null;
          return {
            message,
            event: body.event ?? null,
            deliveryStatus: typeof body.delivery_status === 'number' ? body.delivery_status : null,
          };
        },
        { to },
      );
    },
  };
}
