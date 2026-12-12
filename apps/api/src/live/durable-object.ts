// Durable Object do inspetor ao vivo (F2-12, D-27): um por projeto de um tenant
// (`liveObjectName`). Guarda as conexões WebSocket do painel pela Hibernation API: sem evento,
// o DO dorme e não cobra duração; o `ping` do painel é respondido pelo runtime sem acordá-lo.
//
// Protocolo interno (o DO só é alcançado pelo binding `LIVE_INSPECTOR`):
// - `GET /connect` com `Upgrade: websocket` e `X-Zapet-Project` (id público): aceita a conexão.
//   Quem chama já conferiu a sessão do painel e que o projeto é do tenant (`routes.ts`).
// - `POST /publish` com o evento (envelope público) no corpo: repassa para todas as conexões.
// - `POST /broadcast` com uma mensagem já pronta (texto) no corpo: repassa como veio. Usado pela
//   página do link de conexão (F3-05), num DO próprio por link; com `X-Zapet-Close: 1`, fecha as
//   conexões depois (estado final). No `/connect`, `X-Zapet-Ready` traz a 1ª mensagem pronta.
// - No `/connect`, `X-Zapet-Mode` (`test` ou `live`) restringe a conexão aos eventos daquele modo
//   (`livemode`): é o túnel do `zapet listen` (F5-02), aberto com uma key de um modo só. Sem ele,
//   a conexão recebe os dois modos (o painel). O túnel vive no máximo `MAX_TUNNEL_SOCKET_AGE_MS`:
//   um alarme fecha os vencidos e o CLI reconecta passando de novo pela key (revogada, não volta).
//
// Não guarda nada no storage (só o alarme) e não escreve log: o evento passa direto para o painel (D-40).
// Classe sem herdar de `DurableObject`, como o `SandboxInstance`: o módulo carrega no Node.
import type { WebhookEvent } from '@zapet/contracts';
import {
  LIVE_CLOSE_DONE,
  LIVE_CLOSE_EXPIRED,
  LIVE_CLOSE_HEADER,
  LIVE_CLOSE_REPLACED,
  LIVE_MODE_HEADER,
  LIVE_PING,
  LIVE_PONG,
  LIVE_PROJECT_HEADER,
  LIVE_READY_HEADER,
  type LiveMessage,
  type LiveMode,
  liveModeAccepts,
  MAX_LIVE_SOCKET_AGE_MS,
  MAX_LIVE_SOCKETS,
  MAX_TUNNEL_SOCKET_AGE_MS,
  parseLiveMode,
} from './protocol.js';

interface Attachment {
  readonly openedAt: number;
  /** Só os eventos deste modo (túnel do CLI). Ausente: os dois (painel). */
  readonly mode?: LiveMode;
}

export class LiveInspector {
  readonly #ctx: DurableObjectState;

  constructor(ctx: DurableObjectState, _env: unknown) {
    this.#ctx = ctx;
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair(LIVE_PING, LIVE_PONG));
  }

  async fetch(request: Request): Promise<Response> {
    const path = new URL(request.url).pathname;
    if (path === '/connect' && request.method === 'GET') return await this.#connect(request);
    if (path === '/publish' && request.method === 'POST') return this.#publish(request);
    if (path === '/broadcast' && request.method === 'POST') return this.#broadcast(request);
    return new Response(null, { status: 404 });
  }

  /** Fecha os túneis do CLI vencidos e agenda o próximo vencimento. */
  async alarm(): Promise<void> {
    const now = Date.now();
    let next: number | null = null;
    for (const ws of this.#ctx.getWebSockets()) {
      if (!modeOf(ws)) continue;
      const deadline = openedAt(ws) + MAX_TUNNEL_SOCKET_AGE_MS;
      if (now >= deadline) safeClose(ws, LIVE_CLOSE_EXPIRED, 'Conexão expirada. Reconecte.');
      else next = next === null ? deadline : Math.min(next, deadline);
    }
    if (next !== null) await this.#ctx.storage.setAlarm(next);
  }

  webSocketMessage(): void {
    // O painel não manda nada além do `ping` (respondido pelo runtime).
  }

  webSocketClose(ws: WebSocket, code: number): void {
    // 1005/1006 não podem ser enviados de volta: fecha com o normal.
    safeClose(ws, code === 1005 || code === 1006 ? 1000 : code, '');
  }

  webSocketError(ws: WebSocket): void {
    safeClose(ws, 1011, '');
  }

  async #connect(request: Request): Promise<Response> {
    if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') {
      return new Response(null, { status: 426 });
    }
    const projectId = request.headers.get(LIVE_PROJECT_HEADER) ?? '';

    // Limite de conexões: a mais antiga cede o lugar.
    const open = this.#ctx.getWebSockets();
    if (open.length >= MAX_LIVE_SOCKETS) {
      const oldest = [...open].sort((a, b) => openedAt(a) - openedAt(b));
      for (const ws of oldest.slice(0, open.length - MAX_LIVE_SOCKETS + 1)) {
        safeClose(ws, LIVE_CLOSE_REPLACED, 'Conexão substituída por uma mais nova.');
      }
    }

    const pair = new WebSocketPair();
    const client = pair[0];
    const server = pair[1];
    this.#ctx.acceptWebSocket(server);
    const mode = parseLiveMode(request.headers.get(LIVE_MODE_HEADER));
    const now = Date.now();
    server.serializeAttachment({
      openedAt: now,
      ...(mode && { mode }),
    } satisfies Attachment);
    if (mode) {
      // Túnel do CLI: o alarme fecha a conexão no vencimento, mesmo sem evento passando.
      const deadline = now + MAX_TUNNEL_SOCKET_AGE_MS;
      const current = await this.#ctx.storage.getAlarm();
      if (current === null || current > deadline) await this.#ctx.storage.setAlarm(deadline);
    }
    const ready = request.headers.get(LIVE_READY_HEADER);
    server.send(
      ready ?? JSON.stringify({ type: 'ready', project_id: projectId } satisfies LiveMessage),
    );
    return new Response(null, { status: 101, webSocket: client });
  }

  async #publish(request: Request): Promise<Response> {
    let event: WebhookEvent;
    try {
      event = (await request.json()) as WebhookEvent;
    } catch {
      return new Response(null, { status: 400 });
    }
    const message = JSON.stringify({ type: 'event', event } satisfies LiveMessage);
    return Response.json({
      listeners: this.#send(message, false, (ws) => liveModeAccepts(modeOf(ws), event)),
    });
  }

  async #broadcast(request: Request): Promise<Response> {
    const message = await request.text();
    if (message === '') return new Response(null, { status: 400 });
    const close = request.headers.get(LIVE_CLOSE_HEADER) === '1';
    return Response.json({ listeners: this.#send(message, close) });
  }

  #send(message: string, close: boolean, accepts: (ws: WebSocket) => boolean = () => true): number {
    const now = Date.now();
    let listeners = 0;
    for (const ws of this.#ctx.getWebSockets()) {
      const maxAge = modeOf(ws) ? MAX_TUNNEL_SOCKET_AGE_MS : MAX_LIVE_SOCKET_AGE_MS;
      if (now - openedAt(ws) >= maxAge) {
        safeClose(ws, LIVE_CLOSE_EXPIRED, 'Conexão expirada. Reconecte.');
        continue;
      }
      if (!accepts(ws)) continue;
      try {
        ws.send(message);
        listeners += 1;
      } catch {
        // Conexão já fechando: o runtime a descarta.
      }
      if (close) safeClose(ws, LIVE_CLOSE_DONE, '');
    }
    return listeners;
  }
}

function openedAt(ws: WebSocket): number {
  const attachment = ws.deserializeAttachment() as Attachment | null;
  return attachment?.openedAt ?? 0;
}

function modeOf(ws: WebSocket): LiveMode | undefined {
  const attachment = ws.deserializeAttachment() as Attachment | null;
  return attachment?.mode;
}

function safeClose(ws: WebSocket, code: number, reason: string): void {
  try {
    ws.close(code, reason);
  } catch {
    // Já fechada.
  }
}
