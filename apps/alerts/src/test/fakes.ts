// Fakes dos testes: `fetch` que grava as chamadas e responde o que o teste mandar. Nenhum
// teste sai para a rede.
import type { LogEntry } from '../log.js';

export interface FetchCall {
  readonly url: string;
  readonly init: RequestInit | undefined;
  readonly json: unknown;
}

export type Responder = (
  url: string,
  init: RequestInit | undefined,
) => Response | Promise<Response>;

export function fakeFetch(responder: Responder = () => new Response('{"ok":true}')) {
  const calls: FetchCall[] = [];
  const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const body = init?.body;
    calls.push({ url, init, json: typeof body === 'string' ? JSON.parse(body) : undefined });
    return responder(url, init);
  }) as typeof fetch;
  return { fetcher, calls };
}

export function fakeLogger() {
  const logs: LogEntry[] = [];
  return { logger: (entry: LogEntry) => logs.push(entry), logs };
}

/** Payload de um alerta de issue (`event_alert`) no formato do Sentry, só com o que importa. */
export function eventAlertPayload(overrides: Record<string, unknown> = {}) {
  return {
    action: 'triggered',
    installation: { uuid: '00000000-0000-0000-0000-000000000000' },
    data: {
      triggered_rule: 'API: erro novo em produção',
      event: {
        title: 'Error: Erro forçado para conferir o Sentry (F0-06).',
        level: 'error',
        web_url: 'https://exemplo.sentry.io/issues/1/events/abc/',
        issue_url: 'https://sentry.io/api/0/issues/1/',
        tags: [
          ['request_id', 'req_AAAAAAAAAAAAAAAAAAAA'],
          ['route', '/_debug/sentry'],
          ['method', 'GET'],
          ['status', '500'],
        ],
        request: { data: '{"text":"conteúdo da mensagem do cliente"}' },
        user: { email: 'cliente@exemplo.com' },
        ...overrides,
      },
    },
  };
}

export function metricAlertPayload(action = 'critical') {
  return {
    action,
    data: {
      description_title: 'Taxa de 5xx da API acima de 5%',
      description_text: '7% das requisições nos últimos 5 minutos',
      web_url: 'https://exemplo.sentry.io/alerts/rules/details/1/',
      metric_alert: { alert_rule: { name: 'API 5xx alto' } },
    },
  };
}
