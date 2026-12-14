// Sentry do Worker de entrada (D-73), no mesmo molde do Worker da API:
// - O DSN é secret (`SENTRY_DSN`); sem ele, o SDK fica desligado.
// - Coleta mínima: sem corpo, query string, cookies, usuário, dado de fila e headers fora da
//   lista. O header com o segredo do ingress nunca sai daqui; o corpo do fornecedor (texto de
//   mensagem, telefone, URL de mídia) também não (D-40).
// - Traces em `traceLifecycle: 'stream'` (padrão do SDK 11): o `beforeSendTransaction` não roda
//   nesse modo, então a limpeza de spans fica no `beforeSendSpan` (`scrubSpan`), com a mesma
//   regra do Worker da API: sem query, sem token no path, sem corpo, header fora da lista ou IP.
import type { Breadcrumb, CloudflareOptions, Event } from '@sentry/cloudflare';
import * as Sentry from '@sentry/cloudflare';
import type { Env } from './env.js';
import type { SilenceNotice } from './silence.js';

/** Fração das requisições com trace. Constante no código (D-110); muda por PR. */
export const TRACES_SAMPLE_RATE = 0.01;

/** Headers da requisição que podem ir para o Sentry. Todo o resto é descartado. */
const SAFE_HEADERS = new Set(['content-type', 'content-length', 'cf-ray']);

/** Span como o `beforeSendSpan` recebe no modo stream. */
export type StreamedSpan = Parameters<NonNullable<CloudflareOptions['beforeSendSpan']>>[0];
type SpanAttributes = StreamedSpan['attributes'];

/** Marca no lugar de um trecho de path que parece token, id longo, telefone ou e-mail. */
export const REDACTED = ':redacted';

/** Tira do evento tudo o que pode carregar conteúdo ou segredo. Exportada para teste. */
export function scrubEvent<E extends Event>(event: E): E {
  const request = event.request;
  if (request) {
    delete request.data;
    delete request.cookies;
    delete request.query_string;
    if (request.url) request.url = scrubText(request.url);
    if (request.headers) {
      const kept: Record<string, string> = {};
      for (const [name, value] of Object.entries(request.headers)) {
        if (SAFE_HEADERS.has(name.toLowerCase())) kept[name] = value;
      }
      request.headers = kept;
    }
  }
  delete event.user;
  if (event.transaction) event.transaction = scrubText(event.transaction);
  const traceData = event.contexts?.trace?.data;
  if (traceData && event.contexts?.trace) {
    event.contexts.trace.data = scrubAttributes(traceData as SpanAttributes);
  }
  if (event.breadcrumbs) {
    event.breadcrumbs = event.breadcrumbs.filter((crumb) => scrubBreadcrumb(crumb) !== null);
  }
  // O V8 ecoa o texto de entrada na mensagem de `SyntaxError` (ex.: `JSON.parse`).
  for (const exception of event.exception?.values ?? []) {
    if (exception.type === 'SyntaxError') exception.value = '[removido]';
  }
  return event;
}

/** Breadcrumb de fetch de saída carrega a URL da mídia: fora, junto com os de console. */
export function scrubBreadcrumb(crumb: Breadcrumb): Breadcrumb | null {
  return crumb.category === 'console' || crumb.category === 'fetch' ? null : crumb;
}

/**
 * Limpa um span antes de sair (modo stream): nome e atributos sem query string, fragmento, token
 * no path, corpo, header fora da lista, usuário, IP ou consulta de banco. Nunca lança: se o SDK
 * visse um erro aqui, mandaria o span sem limpeza; no erro, sai um span vazio.
 */
export function scrubSpan(span: StreamedSpan): StreamedSpan {
  try {
    const route = span.attributes?.['http.route'];
    return {
      ...span,
      name: scrubText(span.name),
      attributes: scrubAttributes(
        span.attributes ?? {},
        typeof route === 'string' ? route : undefined,
      ),
      ...(span.links
        ? {
            links: span.links.map((link) => ({
              ...link,
              ...(link.attributes ? { attributes: scrubAttributes(link.attributes) } : {}),
            })),
          }
        : {}),
    };
  } catch {
    // Só os campos de estrutura do trace; nada que possa carregar dado.
    return {
      trace_id: span.trace_id,
      span_id: span.span_id,
      ...(span.parent_span_id ? { parent_span_id: span.parent_span_id } : {}),
      start_timestamp: span.start_timestamp,
      ...(span.end_timestamp ? { end_timestamp: span.end_timestamp } : {}),
      status: span.status,
      is_segment: span.is_segment,
      name: 'redacted',
      attributes: {},
    };
  }
}

/** Atributo que nunca sai: corpo, query, fragmento, conteúdo de IA/MCP, usuário, IP, cookie. */
const DROPPED_ATTRIBUTE =
  /body|query|fragment|statement|prompt|completion|messages|input|output|arguments|result|cookie|authorization|^user\.|^client\.(address|port)$|^http\.target$/i;
/** Atributos com URL ou path: saem sem query e sem trechos que parecem token. */
const URL_ATTRIBUTE = /^(url\.(full|path)|http\.url|sentry\.segment\.name)$/;
const HEADER_ATTRIBUTE = /^http\.(request|response)\.header\.(.+)$/;

function scrubAttributes(attributes: SpanAttributes, route?: string): SpanAttributes {
  const kept: SpanAttributes = {};
  for (const [key, raw] of Object.entries(attributes)) {
    const header = HEADER_ATTRIBUTE.exec(key);
    if (header) {
      const name = (header[2] ?? '').replace(/\./g, '-');
      if (key.startsWith('http.request.') && SAFE_HEADERS.has(name.toLowerCase())) kept[key] = raw;
      continue;
    }
    if (DROPPED_ATTRIBUTE.test(key)) continue;
    // Atributo pode vir cru (`'x'`) ou tipado (`{ value: 'x', type: 'string' }`).
    const typed = typeof raw === 'object' && raw !== null && 'value' in raw;
    const value: unknown = typed ? (raw as { value: unknown }).value : raw;
    if (typeof value !== 'string') {
      kept[key] = raw;
      continue;
    }
    let clean: string;
    if (route && key === 'url.path') clean = route;
    else if (route && key === 'url.full') clean = withPath(value, route);
    else if (URL_ATTRIBUTE.test(key) || looksLikeUrl(value)) clean = scrubText(value);
    else clean = value;
    kept[key] = typed ? { ...(raw as object), value: clean } : clean;
  }
  return kept;
}

function withPath(url: string, path: string): string {
  const match = /^([a-z][a-z0-9+.-]*:\/\/[^/?#]*)/i.exec(url);
  return `${match?.[1] ?? ''}${path}`;
}

function looksLikeUrl(value: string): boolean {
  return value.startsWith('/') || /^[a-z][a-z0-9+.-]*:\/\//i.test(value);
}

/**
 * Texto com URL ou path (nome de span, URL de fetch): corta query e fragmento e troca por
 * `:redacted` cada trecho do path que parece token, id longo, telefone ou e-mail.
 */
export function scrubText(text: string): string {
  const parts = text.replace(/[?#][^\s]*/g, '').split('/');
  return parts
    .map((part, i) => {
      // O host de uma URL (`https://host/...`) fica: não é dado do cliente.
      const isHost = i >= 2 && parts[i - 1] === '' && /:$/.test(parts[i - 2] ?? '');
      return !isHost && isSecretLike(part) ? REDACTED : part;
    })
    .join('/');
}

function isSecretLike(part: string): boolean {
  if (part.length === 0 || /\s/.test(part)) return false;
  if (part.includes('@')) return true;
  if (part.length >= 20) return true;
  return (part.match(/\d/g)?.length ?? 0) >= 6;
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
    // Explícito: o `beforeSendSpan` abaixo só roda em `stream`. O `beforeSendTransaction` não
    // entra (no modo stream ele é ignorado e o SDK avisa no log).
    traceLifecycle: 'stream',
    beforeSend: (event) => scrubEvent(event),
    beforeSendSpan: (span) => scrubSpan(span),
    beforeBreadcrumb: (crumb) => scrubBreadcrumb(crumb),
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
