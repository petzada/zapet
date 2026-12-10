// `InicioApi` de verdade: as rotas `/dashboard/inicio/*` da API (F2-15), com o cookie de sessão
// do painel. O formato da resposta é o contrato de `@zapet/contracts` (`InicioSnapshotBody`,
// snake_case); aqui vira o `InicioSnapshot` da tela.
//
// `subscribe` relê o retrato de tempos em tempos enquanto a aba está visível e só avisa quando
// algo mudou. Os eventos ao vivo do sandbox (F2-12) entram pela mesma porta quando existirem.
import {
  DASHBOARD_INICIO_PATH,
  type InicioSnapshotBody,
  isInicioSnapshotBody,
} from '@zapet/contracts';
import type { InicioApi, InicioSnapshot, StepDone, StepId } from './api';

/** Intervalo da releitura do `subscribe`. */
export const INICIO_POLL_MS = 4000;

export interface InicioApiOptions {
  /** Origem da API, sem barra no fim. */
  readonly baseUrl: string;
  readonly fetch?: typeof fetch;
  /** Intervalo da releitura do `subscribe` (ms). */
  readonly pollMs?: number;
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
    subscribe(projectId, listener) {
      let stopped = false;
      let last: string | null = null;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const tick = async () => {
        if (stopped) return;
        const hidden = typeof document !== 'undefined' && document.visibilityState === 'hidden';
        if (!hidden) {
          try {
            const snapshot = await call('GET', projectId, '');
            const key = JSON.stringify(snapshot);
            // A 1ª leitura só marca o ponto de partida: a tela já carregou com `load`.
            if (!stopped && last !== null && key !== last) listener(snapshot);
            last = key;
          } catch {
            // Falha passageira: a próxima volta tenta de novo.
          }
        }
        if (!stopped) timer = setTimeout(() => void tick(), options.pollMs ?? INICIO_POLL_MS);
      };
      void tick();
      return () => {
        stopped = true;
        if (timer !== undefined) clearTimeout(timer);
      };
    },
  };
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
  };
}

/** "+5511900001234" → "+55 11 90000-1234". Fora do formato brasileiro, como veio. */
export function formatPhone(e164: string): string {
  const br = /^\+55(\d{2})(\d{4,5})(\d{4})$/.exec(e164);
  return br ? `+55 ${br[1]} ${br[2]}-${br[3]}` : e164;
}
