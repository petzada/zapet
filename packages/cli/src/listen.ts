// `npx zapet listen --forward localhost:3000/api/webhook` (D-27): túnel como o `stripe listen`.
//
// O CLI abre um WebSocket com a API (`/cli/listen`, key do login no `Authorization`) e recebe os
// eventos do projeto e do modo da key, no mesmo envelope do webhook. Cada evento é entregue no
// endereço local por um POST assinado com o segredo local (`Zapet-Signature`, o mesmo formato das
// entregas reais), então o `zapet.webhooks.verify(req)` do endpoint funciona igual: basta pôr o
// segredo que o `listen` mostra em `ZAPET_WEBHOOK_SECRET`.
//
// Na tela: hora, tipo, id do evento e a resposta do endpoint. Nunca o conteúdo da mensagem.
// A conexão caiu: reconecta com espera crescente (1 s a 30 s); key revogada encerra.
import { type CliConfig, configPath, readConfig } from './config.js';
import { apiRequest, CliError } from './http.js';
import type { CliIO } from './io.js';
import { modeLabel } from './login.js';
import {
  CLI_LISTEN_CLOSE_EXPIRED,
  CLI_LISTEN_PATH,
  CLI_LISTEN_PING,
  CLI_WHOAMI_PATH,
  type CliListenMessage,
  type CliWhoamiBody,
  FORWARD_TIMEOUT_MS,
  USER_AGENT,
  WEBHOOK_SIGNATURE_HEADER,
} from './protocol.js';
import { signPayload } from './sign.js';

/** O CLI manda `ping` a cada 30 s para a conexão não ficar ociosa. */
const PING_INTERVAL_MS = 30_000;
const MAX_BACKOFF_MS = 30_000;

export interface ListenOptions {
  /** Endereço local, ex.: `localhost:3000/api/webhook`. Sem ele, só mostra os eventos. */
  readonly forward?: string | undefined;
  /** `--events a,b`: só estes tipos. Vazio: todos. */
  readonly events?: readonly string[] | undefined;
  /** Sobrescreve a API salva no login (`--api-url`). */
  readonly apiUrl?: string | undefined;
}

export interface ForwardResult {
  readonly status: number | null;
  readonly ms: number;
  readonly error?: string;
}

export interface ListenHandle {
  /** Resolve quando o túnel está aberto pela primeira vez. */
  readonly ready: Promise<void>;
  /** Resolve quando o `listen` termina (`stop` ou key revogada; neste caso, rejeita). */
  readonly done: Promise<void>;
  stop(): void;
}

/** Endereço do `--forward` com `http://` quando vier sem esquema. Só http e https. */
export function forwardUrl(raw: string): string {
  const value = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `http://${raw}`;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new CliError(`Endereço inválido em --forward: ${raw}`);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new CliError('O --forward precisa ser um endereço http ou https.');
  }
  return url.toString();
}

/** Entrega um evento no endereço local, assinado como uma entrega real. Nunca lança. */
export async function forwardEvent(
  io: Pick<CliIO, 'fetch'>,
  url: string,
  secret: string,
  body: string,
): Promise<ForwardResult> {
  const started = performance.now();
  const signature = await signPayload(secret, body, Math.floor(Date.now() / 1000));
  try {
    const response = await io.fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': USER_AGENT,
        [WEBHOOK_SIGNATURE_HEADER]: signature,
      },
      body,
      redirect: 'manual',
      signal: AbortSignal.timeout(FORWARD_TIMEOUT_MS),
    });
    await response.body?.cancel();
    return { status: response.status, ms: Math.round(performance.now() - started) };
  } catch (error) {
    const timeout = error instanceof Error && error.name === 'TimeoutError';
    return {
      status: null,
      ms: Math.round(performance.now() - started),
      error: timeout ? 'sem resposta em 8 s' : 'não conectou',
    };
  }
}

export async function listen(io: CliIO, options: ListenOptions): Promise<ListenHandle> {
  const config = await readConfig(configPath(io.env));
  if (!config) throw new CliError('Você ainda não entrou. Rode npx zapet login.');
  const apiUrl = options.apiUrl ?? config.api_url;
  const target = options.forward ? forwardUrl(options.forward) : null;
  const only = new Set(options.events ?? []);

  const who = await whoami(io, apiUrl, config);
  io.out(`● Ouvindo eventos de ${who.project_name} (modo ${modeLabel(who.mode)})…`);
  if (target) {
    io.out(`  Entregando em ${target}`);
    io.out(`  Segredo das assinaturas (ZAPET_WEBHOOK_SECRET): ${config.webhook_secret}`);
  }
  io.out('  Ctrl+C para parar.');

  let stopped = false;
  let socket: WebSocket | null = null;
  let pinger: ReturnType<typeof setInterval> | null = null;
  let markReady: () => void = () => {};
  const ready = new Promise<void>((resolve) => {
    markReady = resolve;
  });
  let finish: (error?: unknown) => void = () => {};
  const done = new Promise<void>((resolve, reject) => {
    finish = (error) => (error ? reject(error) : resolve());
  });
  // Quem não espera o `done` não recebe aviso de promessa rejeitada sem tratamento.
  done.catch(() => {});

  const handle = async (raw: string) => {
    let message: CliListenMessage;
    try {
      message = JSON.parse(raw) as CliListenMessage;
    } catch {
      return; // `pong`
    }
    if (message.type === 'ready') {
      markReady();
      return;
    }
    if (message.type !== 'event') return;
    const event = message.event;
    if (only.size > 0 && !only.has(event.type)) return;
    const time = new Date().toLocaleTimeString('pt-BR');
    if (!target) {
      io.out(`${time}  ${event.type}  ${event.id}`);
      return;
    }
    const result = await forwardEvent(io, target, config.webhook_secret, JSON.stringify(event));
    const outcome = result.status === null ? (result.error ?? 'falhou') : String(result.status);
    io.out(`${time}  ${event.type}  ${event.id}  → ${outcome} (${result.ms} ms)`);
  };

  /** Resolve com o código de fechamento do túnel. */
  const connect = (): Promise<number> =>
    new Promise((resolve) => {
      const url = new URL(CLI_LISTEN_PATH, apiUrl);
      url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
      // O `WebSocket` do Node (undici) aceita `headers`: a key vai no `Authorization`, nunca na URL.
      const ws = new WebSocket(url.toString(), {
        headers: { Authorization: `Bearer ${config.api_key}`, 'User-Agent': USER_AGENT },
      } as unknown as string[]);
      socket = ws;
      // Entrega em ordem: um evento por vez.
      let queue = Promise.resolve();
      ws.addEventListener('message', (e) => {
        const raw = String(e.data);
        queue = queue.then(() => handle(raw)).catch(() => {});
      });
      ws.addEventListener('open', () => {
        pinger = setInterval(() => {
          if (ws.readyState === WebSocket.OPEN) ws.send(CLI_LISTEN_PING);
        }, PING_INTERVAL_MS);
      });
      ws.addEventListener('close', (e) => {
        if (pinger) clearInterval(pinger);
        pinger = null;
        queue.finally(() => resolve(e.code));
      });
      ws.addEventListener('error', () => {
        // O `close` vem em seguida.
      });
    });

  const loop = async () => {
    let backoff = 1_000;
    while (!stopped) {
      const openedAt = Date.now();
      const code = await connect();
      if (stopped) break;
      // Ficou de pé um tempo: a próxima queda recomeça a espera do zero.
      if (Date.now() - openedAt > 60_000) backoff = 1_000;
      // A key pode ter sido revogada (Ferramentas de IA › Desconectar): aí não adianta insistir.
      try {
        await whoami(io, apiUrl, config);
      } catch (error) {
        if (error instanceof CliError && error.status === 401) throw error;
      }
      // O servidor fecha o túnel de tempos em tempos para conferir a key de novo: reconecta já.
      if (code === CLI_LISTEN_CLOSE_EXPIRED) {
        backoff = 1_000;
        continue;
      }
      io.err(`Conexão caiu. Reconectando em ${Math.round(backoff / 1_000)} s…`);
      await io.sleep(backoff);
      backoff = Math.min(backoff * 2, MAX_BACKOFF_MS);
    }
  };

  loop().then(
    () => finish(),
    (error: unknown) => {
      markReady();
      finish(error);
    },
  );

  return {
    ready,
    done,
    stop() {
      stopped = true;
      socket?.close(1000);
    },
  };
}

async function whoami(io: CliIO, apiUrl: string, config: CliConfig): Promise<CliWhoamiBody> {
  try {
    const response = await apiRequest<CliWhoamiBody>(io.fetch, apiUrl, CLI_WHOAMI_PATH, {
      apiKey: config.api_key,
    });
    return response.body;
  } catch (error) {
    if (error instanceof CliError && error.status === 401) {
      throw new CliError(
        'A key deste terminal foi revogada ou não existe mais. Rode npx zapet login de novo.',
        401,
        error.code,
      );
    }
    throw error;
  }
}
