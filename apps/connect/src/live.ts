// Status ao vivo da página (`GET /connect/:token/live`, WebSocket). A primeira mensagem traz o
// estado atual; depois de um estado final o servidor fecha com 4002. Caiu sem estado final:
// reconecta com espera crescente. `ping` a cada 25 s mantém a conexão aberta.
import {
  CONNECT_LIVE_CLOSE_DONE,
  CONNECT_LIVE_PING,
  type ConnectLiveMessage,
  type ConnectPageStatus,
} from '@zapet/contracts';

export type { ConnectLiveMessage };

const PING_MS = 25_000;
const BACKOFF_MS = [1_000, 2_000, 4_000, 8_000, 15_000, 30_000] as const;
const FINAL: readonly ConnectPageStatus[] = ['connected', 'expired', 'revoked'];

/** O mínimo de `WebSocket` que a página usa (o teste passa um falso). */
export type SocketFactory = (url: string) => WebSocket;

export interface LiveOptions {
  readonly url: string;
  readonly onStatus: (message: ConnectLiveMessage) => void;
  readonly socket?: SocketFactory;
}

function parse(data: unknown): ConnectLiveMessage | null {
  if (typeof data !== 'string') return null;
  try {
    const value: unknown = JSON.parse(data);
    if (
      typeof value === 'object' &&
      value !== null &&
      (value as { type?: unknown }).type === 'status' &&
      typeof (value as { status?: unknown }).status === 'string'
    ) {
      return value as ConnectLiveMessage;
    }
  } catch {
    // `pong` e qualquer outra coisa que não é JSON.
  }
  return null;
}

/** Abre o status ao vivo. Devolve a função que fecha e para de reconectar. */
export function openLive(options: LiveOptions): () => void {
  const create = options.socket ?? ((url: string) => new WebSocket(url));
  let socket: WebSocket | null = null;
  let ping: ReturnType<typeof setInterval> | undefined;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let attempt = 0;
  let stopped = false;

  const connect = (): void => {
    if (stopped) return;
    let finished = false;
    let current: WebSocket;
    try {
      current = create(options.url);
    } catch {
      schedule();
      return;
    }
    socket = current;
    current.addEventListener('open', () => {
      attempt = 0;
      ping = setInterval(() => {
        if (current.readyState === 1) current.send(CONNECT_LIVE_PING);
      }, PING_MS);
    });
    current.addEventListener('message', (event: MessageEvent) => {
      const message = parse(event.data);
      if (!message) return;
      if (FINAL.includes(message.status)) finished = true;
      options.onStatus(message);
    });
    current.addEventListener('close', (event: CloseEvent) => {
      clearInterval(ping);
      if (socket === current) socket = null;
      if (finished || event.code === CONNECT_LIVE_CLOSE_DONE) {
        stopped = true;
        return;
      }
      schedule();
    });
  };

  const schedule = (): void => {
    if (stopped) return;
    const wait = BACKOFF_MS[Math.min(attempt, BACKOFF_MS.length - 1)];
    attempt += 1;
    retry = setTimeout(connect, wait);
  };

  connect();
  return () => {
    stopped = true;
    clearTimeout(retry);
    clearInterval(ping);
    socket?.close(1000);
    socket = null;
  };
}
