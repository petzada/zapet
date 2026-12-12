// `InicioApi` de verdade: as rotas `/dashboard/inicio/*` da API (F2-15), com o cookie de sessão
// do painel. O formato da resposta é o contrato de `@zapet/contracts` (`InicioSnapshotBody`,
// snake_case); aqui vira o `InicioSnapshot` da tela.
//
// `subscribe` ouve o inspetor ao vivo do projeto (F2-12, WebSocket em `/dashboard/live`): cada
// evento faz reler o retrato na hora. A releitura de tempos em tempos continua como reserva:
// no ritmo de `INICIO_POLL_MS` sem a conexão ao vivo, e mais espaçada com ela. A tela só é
// avisada quando o retrato mudou.
import {
  DASHBOARD_INICIO_PATH,
  type InicioSnapshotBody,
  isInicioSnapshotBody,
} from '@zapet/contracts';
import type { InicioApi, InicioSnapshot, StepDone, StepId } from './api';

/** Intervalo da releitura do `subscribe` sem a conexão ao vivo. */
export const INICIO_POLL_MS = 4000;
/** Intervalo da releitura com a conexão ao vivo aberta: só uma rede de segurança. */
export const INICIO_LIVE_POLL_MS = 15_000;
/**
 * Releituras extras depois de um evento ao vivo. O evento chega antes de a fila entregar o
 * webhook no app da pessoa, e é a resposta 2xx do app que conclui o passo `first_webhook`.
 */
export const INICIO_LIVE_FOLLOW_UPS_MS = [1000, 4000] as const;
/** De quanto em quanto tempo o `ping` mantém a conexão ao vivo aberta. */
export const INICIO_LIVE_PING_MS = 30_000;
/** Espera para reconectar: dobra a cada queda, até o teto. */
export const INICIO_LIVE_RETRY_MS = 1000;
export const INICIO_LIVE_RETRY_MAX_MS = 60_000;

// Protocolo do inspetor ao vivo (`apps/api/src/live/protocol.ts`): rota, `ping` em texto e
// mensagens JSON `{ type: 'ready' }` e `{ type: 'event', event }`.
const LIVE_PATH = '/dashboard/live';
const LIVE_PING = 'ping';

/** O que o `subscribe` usa de um WebSocket (e o que o fake dos testes implementa). */
export interface LiveSocket {
  onmessage: ((event: { readonly data: unknown }) => void) | null;
  onclose: (() => void) | null;
  send(data: string): void;
  close(): void;
}

export interface InicioApiOptions {
  /** Origem da API, sem barra no fim. */
  readonly baseUrl: string;
  readonly fetch?: typeof fetch;
  /** Intervalo da releitura do `subscribe` sem a conexão ao vivo (ms). */
  readonly pollMs?: number;
  /**
   * Abre a conexão ao vivo. Padrão: o `WebSocket` do navegador. `null` desliga a conexão ao
   * vivo e deixa só a releitura.
   */
  readonly webSocket?: ((url: string) => LiveSocket) | null;
}

/** Resposta de erro da API (problem+json): `status`, `code` e o texto pronto para a tela. */
export class InicioRequestError extends Error {
  readonly status: number;
  readonly code: string | null;
  readonly detail: string | null;
  readonly hint: string | null;

  constructor(status: number, problem: Record<string, unknown> | null) {
    super(`A API do Início respondeu ${status}.`);
    this.name = 'InicioRequestError';
    this.status = status;
    this.code = typeof problem?.code === 'string' ? problem.code : null;
    this.detail = typeof problem?.detail === 'string' ? problem.detail : null;
    this.hint = typeof problem?.hint === 'string' ? problem.hint : null;
  }
}

export function createInicioApi(options: InicioApiOptions): InicioApi {
  const baseUrl = options.baseUrl.replace(/\/+$/, '');
  const doFetch = options.fetch ?? ((input, init) => globalThis.fetch(input, init));

  async function call(
    method: 'GET' | 'POST' | 'PUT',
    projectId: string,
    path: string,
    body?: unknown,
  ): Promise<InicioSnapshot> {
    const url = `${baseUrl}${DASHBOARD_INICIO_PATH}/${encodeURIComponent(projectId)}${path}`;
    const response = await doFetch(url, {
      method,
      credentials: 'include',
      headers: {
        Accept: 'application/json',
        ...(body !== undefined && { 'Content-Type': 'application/json' }),
      },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });
    const parsed: unknown = await response.json().catch(() => null);
    if (!response.ok) {
      throw new InicioRequestError(
        response.status,
        typeof parsed === 'object' && parsed !== null ? (parsed as Record<string, unknown>) : null,
      );
    }
    if (!isInicioSnapshotBody(parsed)) throw new InicioRequestError(response.status, null);
    return toSnapshot(parsed);
  }

  return {
    load: (projectId) => call('GET', projectId, ''),
    createInstance: (projectId, name) => call('POST', projectId, '/instances', { name }),
    saveWebhook: (projectId, url) => call('PUT', projectId, '/webhook', { url }),
    simulateInbound: (projectId) => call('POST', projectId, '/simulate-inbound'),
    createLiveKey: (projectId) => call('POST', projectId, '/live-key'),
    copyWebhookToLive: (projectId) => call('POST', projectId, '/live-webhook'),
    subscribe(projectId, listener) {
      const pollMs = options.pollMs ?? INICIO_POLL_MS;
      let stopped = false;
      let last: string | null = null;
      let started = 0;
      let applied = 0;
      let live = false;
      let socket: LiveSocket | undefined;
      let retries = 0;
      let pollTimer: ReturnType<typeof setTimeout> | undefined;
      let retryTimer: ReturnType<typeof setTimeout> | undefined;
      let pingTimer: ReturnType<typeof setInterval> | undefined;
      let followUps: ReturnType<typeof setTimeout>[] = [];

      const refresh = async (): Promise<void> => {
        if (stopped) return;
        started += 1;
        const turn = started;
        try {
          const snapshot = await call('GET', projectId, '');
          // Resposta de uma releitura mais antiga que a última aplicada: fora.
          if (stopped || turn < applied) return;
          applied = turn;
          const key = JSON.stringify(snapshot);
          // A 1ª leitura só marca o ponto de partida: a tela já carregou com `load`.
          if (last !== null && key !== last) listener(snapshot);
          last = key;
        } catch {
          // Falha passageira: a próxima volta tenta de novo.
        }
      };

      const schedulePoll = (): void => {
        clearTimeout(pollTimer);
        if (stopped) return;
        pollTimer = setTimeout(
          async () => {
            const hidden = typeof document !== 'undefined' && document.visibilityState === 'hidden';
            if (!hidden) await refresh();
            schedulePoll();
          },
          live ? Math.max(pollMs, INICIO_LIVE_POLL_MS) : pollMs,
        );
      };

      const clearFollowUps = (): void => {
        for (const timer of followUps) clearTimeout(timer);
        followUps = [];
      };

      const openSocket =
        options.webSocket !== undefined
          ? options.webSocket
          : typeof WebSocket === 'undefined'
            ? null
            : browserSocket;
      const liveUrl = `${baseUrl.replace(/^http/, 'ws')}${LIVE_PATH}?project_id=${encodeURIComponent(projectId)}`;

      const connect = (): void => {
        if (stopped || !openSocket) return;
        let ws: LiveSocket;
        try {
          ws = openSocket(liveUrl);
        } catch {
          reconnect();
          return;
        }
        socket = ws;
        ws.onmessage = ({ data }) => {
          if (stopped || socket !== ws || typeof data !== 'string') return;
          let type: unknown;
          try {
            type = (JSON.parse(data) as { type?: unknown } | null)?.type;
          } catch {
            return; // `pong` e qualquer texto que não seja JSON.
          }
          if (type === 'ready') {
            live = true;
            retries = 0;
            clearInterval(pingTimer);
            pingTimer = setInterval(() => {
              try {
                ws.send(LIVE_PING);
              } catch {
                // A conexão caiu: o `onclose` cuida de reconectar.
              }
            }, INICIO_LIVE_PING_MS);
            // Cobre o que aconteceu enquanto a conexão não estava aberta.
            void refresh();
            schedulePoll();
          } else if (type === 'event') {
            clearFollowUps();
            void refresh();
            followUps = INICIO_LIVE_FOLLOW_UPS_MS.map((ms) => setTimeout(() => void refresh(), ms));
          }
        };
        ws.onclose = () => {
          if (socket !== ws) return;
          socket = undefined;
          clearInterval(pingTimer);
          if (live) {
            live = false;
            schedulePoll(); // De volta ao ritmo sem conexão ao vivo.
          }
          reconnect();
        };
      };

      const reconnect = (): void => {
        if (stopped) return;
        const wait = Math.min(INICIO_LIVE_RETRY_MAX_MS, INICIO_LIVE_RETRY_MS * 2 ** retries);
        retries += 1;
        retryTimer = setTimeout(connect, wait);
      };

      void refresh();
      schedulePoll();
      connect();
      return () => {
        stopped = true;
        clearTimeout(pollTimer);
        clearTimeout(retryTimer);
        clearInterval(pingTimer);
        clearFollowUps();
        if (socket) {
          socket.onmessage = null;
          socket.onclose = null;
          try {
            socket.close();
          } catch {
            // Já fechada.
          }
          socket = undefined;
        }
      };
    },
  };
}

/** O `WebSocket` do navegador, no formato que o `subscribe` usa. */
function browserSocket(url: string): LiveSocket {
  const ws = new WebSocket(url);
  const socket: LiveSocket = {
    onmessage: null,
    onclose: null,
    send: (data) => ws.send(data),
    close: () => ws.close(),
  };
  ws.onmessage = (event) => socket.onmessage?.(event);
  ws.onclose = () => socket.onclose?.();
  return socket;
}

/** Retrato da API → retrato da tela (camelCase, telefone formatado, sem campos vazios). */
export function toSnapshot(body: InicioSnapshotBody): InicioSnapshot {
  const steps: Partial<Record<StepId, StepDone>> = {};
  for (const [id, step] of Object.entries(body.steps) as [StepId, StepDone | undefined][]) {
    if (step) steps[id] = step;
  }
  return {
    startedAt: body.started_at,
    steps,
    instances: body.instances.map((instance) => ({
      id: instance.id,
      name: instance.name,
      phone: instance.phone === null ? null : formatPhone(instance.phone),
      connected: instance.connected,
    })),
    instanceLimit: body.instance_limit,
    webhookUrl: body.webhook_url,
    ...(body.first_message_delivery !== null && {
      firstMessageDelivery: body.first_message_delivery,
    }),
    ...(body.webhook_secret !== undefined && { webhookSecret: body.webhook_secret }),
    production: {
      instanceId: body.production.instance_id,
      keyPrefix: body.production.key_prefix,
      webhookUrl: body.production.webhook_url,
    },
    ...(body.live_key !== undefined && { liveKey: body.live_key }),
    ...(body.live_webhook_secret !== undefined && {
      liveWebhookSecret: body.live_webhook_secret,
    }),
  };
}

/** "+5511900001234" → "+55 11 90000-1234". Fora do formato brasileiro, como veio. */
export function formatPhone(e164: string): string {
  const br = /^\+55(\d{2})(\d{4,5})(\d{4})$/.exec(e164);
  return br ? `+55 ${br[1]} ${br[2]}-${br[3]}` : e164;
}
