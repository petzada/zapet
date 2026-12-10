// Sentry do Worker de entrada (D-73), no mesmo molde do Worker da API:
// - O DSN é secret (`SENTRY_DSN`); sem ele, o SDK fica desligado.
// - Coleta mínima: sem corpo, query string, cookies, usuário, dado de fila e headers fora da
//   lista. O header com o segredo do ingress nunca sai daqui; o corpo do fornecedor (texto de
//   mensagem, telefone, URL de mídia) também não (D-40).
import type { CloudflareOptions, Event } from '@sentry/cloudflare';
import * as Sentry from '@sentry/cloudflare';
import type { Env } from './env.js';
import type { SilenceNotice } from './silence.js';

/** Fração das requisições com trace. Constante no código (D-110); muda por PR. */
export const TRACES_SAMPLE_RATE = 0.01;

/** Headers da requisição que podem ir para o Sentry. Todo o resto é descartado. */
const SAFE_HEADERS = new Set(['content-type', 'content-length', 'cf-ray']);

/** Tira do evento tudo o que pode carregar conteúdo ou segredo. Exportada para teste. */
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
    // Breadcrumb de fetch de saída carrega a URL da mídia: fora, junto com os de console.
    event.breadcrumbs = event.breadcrumbs.filter(
      (crumb) => crumb.category !== 'console' && crumb.category !== 'fetch',
    );
  }
  // O V8 ecoa o texto de entrada na mensagem de `SyntaxError` (ex.: `JSON.parse`).
  for (const exception of event.exception?.values ?? []) {
    if (exception.type === 'SyntaxError') exception.value = '[removido]';
  }
  return event;
}

function stripQuery(url: string): string {
  const cut = url.search(/[?#]/);
  return cut === -1 ? url : url.slice(0, cut);
}

export function sentryOptions(env: Env): CloudflareOptions {
  const dsn = env.SENTRY_DSN?.trim() ?? '';
  return {
    dsn,
    enabled: dsn.length > 0,
    environment: 'production',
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

/** Contexto de um erro: só metadados, nunca corpo nem conteúdo. */
export interface ErrorReport {
  readonly where: string;
  readonly requestId?: string;
  readonly ingressId?: string;
  readonly instanceRef?: string;
}

/** Para onde vão erros e alertas. Em teste, um fake. */
export interface Reporter {
  capture(error: unknown, report: ErrorReport): void;
  silence(notice: SilenceNotice): void;
}

export const sentryReporter: Reporter = {
  capture(error, report) {
    Sentry.withScope((scope) => {
      scope.setTag('where', report.where);
      if (report.requestId) scope.setTag('request_id', report.requestId);
      if (report.ingressId) scope.setTag('ingress_id', report.ingressId);
      if (report.instanceRef) scope.setTag('instance_ref', report.instanceRef);
      Sentry.captureException(error);
    });
  },
  silence(notice) {
    // Só o episódio novo vira issue; o "voltou" fica nos Workers Logs.
    if (notice.kind !== 'silent') return;
    Sentry.withScope((scope) => {
      scope.setTag('instance_ref', notice.instanceRef);
      scope.setTag('alert', 'ingress_instance_silent');
      scope.setFingerprint(['ingress-instance-silent', notice.instanceRef]);
      scope.setContext('silence', {
        silent_for_s: Math.round(notice.silentForMs / 1000),
        typical_gap_s: Math.round(notice.typicalGapMs / 1000),
      });
      Sentry.captureMessage('Instância conectada sem eventos do fornecedor', 'error');
    });
  },
};
