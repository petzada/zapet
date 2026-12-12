// Falsos da página: API (fetch) e WebSocket. Nenhum dado real: nomes e números de exemplo.
import type {
  ConnectLiveMessage,
  ConnectPageBody,
  ConnectPairingBody,
  ConnectQrBody,
} from '@zapet/contracts';
import { vi } from 'vitest';
import type { SocketFactory } from '../live';

export const FAKE_API = 'https://api.example.test';
export const FAKE_TOKEN = 'tok_exemplo0000000000000000000001';
/** QR de mentira: um PNG de 1 pixel. */
export const FAKE_QR =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAA6fptVAAAACklEQVR4nGNgAAAAAgABc3UBGAAAAABJRU5ErkJggg==';
export const MASKED = '+55 11 •••••-0000';

export function pageBody(overrides: Partial<ConnectPageBody> = {}): ConnectPageBody {
  return {
    status: 'waiting',
    expires_at: new Date(Date.now() + 23.5 * 3600_000).toISOString(),
    inviter_name: 'Agência Exemplo',
    instance_name: 'Clínica Exemplo',
    mode: 'live',
    connected_phone_masked: null,
    connected_at: null,
    brand: null,
    ...overrides,
  };
}

export const qrBody = (overrides: Partial<ConnectQrBody> = {}): ConnectQrBody => ({
  status: 'waiting',
  qr_code: FAKE_QR,
  refresh_in: 20,
  connected_phone_masked: null,
  ...overrides,
});

export const pairingBody = (overrides: Partial<ConnectPairingBody> = {}): ConnectPairingBody => ({
  status: 'waiting',
  pairing_code: 'K7QM-2XPA',
  refresh_in: 60,
  connected_phone_masked: null,
  ...overrides,
});

export function json(
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': status >= 400 ? 'application/problem+json' : 'application/json',
      ...headers,
    },
  });
}

export const problem = (status: number, code: string, headers: Record<string, string> = {}) =>
  json(
    status,
    { type: `https://docs.example.test/erros/${code}`, title: code, status, code },
    headers,
  );

type Reply = Response | (() => Response);
type Route = 'page' | 'qr' | 'pairing';

/** API falsa: cada rota responde a próxima resposta da fila (a última se repete). */
export function createFakeApi(replies: Partial<Record<Route, Reply[]>>) {
  const queues: Record<Route, Reply[]> = {
    page: [...(replies.page ?? [json(200, pageBody())])],
    qr: [...(replies.qr ?? [json(200, qrBody())])],
    pairing: [...(replies.pairing ?? [json(200, pairingBody())])],
  };
  const calls: { route: Route; body: unknown }[] = [];
  const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const route: Route = url.endsWith('/qr')
      ? 'qr'
      : url.endsWith('/pairing-code')
        ? 'pairing'
        : 'page';
    calls.push({ route, body: init?.body ? JSON.parse(String(init.body)) : null });
    const queue = queues[route];
    const next = (queue.length > 1 ? queue.shift() : queue[0]) as Reply;
    return typeof next === 'function' ? next() : next.clone();
  });
  return {
    fetch,
    calls,
    count: (route: Route) => calls.filter((call) => call.route === route).length,
    push: (route: Route, ...more: Reply[]) => {
      queues[route].push(...more);
    },
  };
}

/** WebSocket falso: o teste abre, manda mensagens e derruba. */
export class FakeSocket extends EventTarget {
  static all: FakeSocket[] = [];
  readyState = 0;
  readonly sent: string[] = [];
  closedWith: number | null = null;

  constructor(readonly url: string) {
    super();
    FakeSocket.all.push(this);
  }

  static last(): FakeSocket {
    const socket = FakeSocket.all.at(-1);
    if (!socket) throw new Error('Nenhum WebSocket aberto.');
    return socket;
  }

  open(): void {
    this.readyState = 1;
    this.dispatchEvent(new Event('open'));
  }

  emit(message: Partial<ConnectLiveMessage>): void {
    const full: ConnectLiveMessage = {
      type: 'status',
      status: 'waiting',
      connected_phone_masked: null,
      at: new Date().toISOString(),
      ...message,
    };
    this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(full) }));
  }

  send(data: string): void {
    this.sent.push(data);
  }

  /** Fechamento vindo do servidor (ou da rede). */
  drop(code: number): void {
    this.readyState = 3;
    this.dispatchEvent(new CloseEvent('close', { code }));
  }

  close(code = 1000): void {
    this.closedWith = code;
    this.drop(code);
  }
}

export const fakeSocketFactory: SocketFactory = (url) =>
  new FakeSocket(url) as unknown as WebSocket;
