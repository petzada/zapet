// Sentry do Worker da API (D-73). Regras:
// - O DSN é secret do Worker (`SENTRY_DSN`), lido do binding, nunca do código (D-110).
//   Sem DSN, o SDK fica desligado (`enabled: false`) e nada sai do Worker.
// - Conteúdo de mensagem nunca vai para o Sentry (D-40, D-73, D-93.11, PLANO §1.2 regra 5):
//   coleta mínima (`dataCollection`): sem corpo, query string, cookies, usuário ou headers
//   fora da lista, sem breadcrumbs de console. O contexto de um erro é só request_id, método,
//   rota e status.
import type { CloudflareOptions, Event } from '@sentry/cloudflare';
import * as Sentry from '@sentry/cloudflare';
import type { Env } from './env.js';

/** Fração das requisições com trace. Constante no código (D-110); muda por PR. */
export const TRACES_SAMPLE_RATE = 0.1;

/** Headers da requisição que podem ir para o Sentry. Todo o resto é descartado. */
const SAFE_HEADERS = new Set(['content-type', 'content-length', 'user-agent', 'cf-ray']);

/**
 * Tira do evento tudo o que pode carregar conteúdo do cliente. Funciona igual para erros e
 * transações; é exportada para teste.
 */
export function scrubEvent<E extends Event>(event: E): E {
  const request = event.request;
  if (request) {
    delete request.data;
    delete request.cookies;
    delete request.query_string;
    if (request.url) request.url = stripQuery(request.url);
    if (request.headers) {
      const kept: Record<string, string> = {};
      for (const [name, value] of Object.entries(request.headers)) {
        if (SAFE_HEADERS.has(name.toLowerCase())) kept[name] = value;
      }
      request.headers = kept;
    }
  }
  delete event.user;
  if (event.breadcrumbs) {
    event.breadcrumbs = event.breadcrumbs
      .filter((crumb) => crumb.category !== 'console')
      .map((crumb) => {
        // Breadcrumb de fetch de saída: a query string pode carregar dado do cliente.
        const url = crumb.data?.url;
        if (typeof url !== 'string') return crumb;
        return { ...crumb, data: { ...crumb.data, url: stripQuery(url) } };
      });
  }
  // O V8 ecoa o texto de entrada na mensagem de `SyntaxError` (ex.: `JSON.parse`); esse texto
  // pode ser conteúdo de mensagem. Fica só o tipo.
  for (const exception of event.exception?.values ?? []) {
    if (exception.type === 'SyntaxError') exception.value = '[removido]';
  }
  return event;
}

function stripQuery(url: string): string {
  const cut = url.search(/[?#]/);
  return cut === -1 ? url : url.slice(0, cut);
}

/** Opções do `withSentry`, montadas a cada requisição a partir dos bindings. */
export function sentryOptions(env: Env): CloudflareOptions {
  const dsn = env.SENTRY_DSN?.trim() ?? '';
  return {
    dsn,
    enabled: dsn.length > 0,
    environment: 'production',
    // Coleta mínima: nada de corpo, cookie, query string, usuário, dado de fila, de banco ou de
    // IA. Headers só da lista segura. O `beforeSend` repete a limpeza como segunda barreira.
    dataCollection: {
      userInfo: false,
      cookies: false,
      httpHeaders: { request: { allow: [...SAFE_HEADERS] }, response: false },
      httpBodies: [],
      urlQueryParams: false,
      graphQL: { document: false, variables: false },
      genAI: { inputs: false, outputs: false },
      mcp: { inputs: false, outputs: false },
      databaseQueryData: false,
      queues: false,
      stackFrameVariables: false,
    },
    tracesSampleRate: TRACES_SAMPLE_RATE,
    beforeSend: (event) => scrubEvent(event),
    beforeSendTransaction: (event) => scrubEvent(event),
  };
}

/** Contexto de um erro: só metadados da requisição, nunca corpo nem conteúdo. */
export interface ErrorReport {
  readonly requestId: string;
  readonly method: string;
  /** Padrão da rota (ex.: `/v1/instances/:id`), não o path com ids. */
  readonly route: string;
  readonly status: number;
}

/** Para onde vão os erros inesperados. Em teste, um fake. */
export interface ErrorReporter {
  /** Marca a requisição corrente com o `request_id` (traces e logs ligados à requisição). */
  bindRequest(requestId: string): void;
  capture(error: unknown, report: ErrorReport): void;
}

export const sentryReporter: ErrorReporter = {
  bindRequest(requestId) {
    Sentry.getIsolationScope().setTag('request_id', requestId);
  },
  capture(error, report) {
    Sentry.withScope((scope) => {
      scope.setTags({
        request_id: report.requestId,
        route: report.route,
        method: report.method,
        status: String(report.status),
      });
      Sentry.captureException(error);
    });
  },
};
