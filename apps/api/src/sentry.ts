// Sentry do Worker da API (D-73). Regras:
// - O DSN é secret do Worker (`SENTRY_DSN`), lido do binding, nunca do código (D-110).
//   Sem DSN, o SDK fica desligado (`enabled: false`) e nada sai do Worker.
// - Conteúdo de mensagem nunca vai para o Sentry (D-40, D-73, D-93.11, PLANO §1.2 regra 5):
//   coleta mínima (`dataCollection`): sem corpo, query string, cookies, usuário ou headers
//   fora da lista, sem breadcrumbs de console. O contexto de um erro é só request_id, método,
//   rota e status.
// - Traces em `traceLifecycle: 'stream'` (padrão do SDK 11): o `beforeSendTransaction` não roda
//   nesse modo, então a limpeza de spans fica no `beforeSendSpan` (`scrubSpan`). O nome do span
//   da requisição é o padrão da rota (`GET /connect/:token`), nunca o path com token.
import type { Breadcrumb, CloudflareOptions, Event } from '@sentry/cloudflare';
import * as Sentry from '@sentry/cloudflare';
import type { Env } from './env.js';

/** Fração das requisições com trace. Constante no código (D-110); muda por PR. */
export const TRACES_SAMPLE_RATE = 0.1;

/** Headers da requisição que podem ir para o Sentry. Todo o resto é descartado. */
const SAFE_HEADERS = new Set(['content-type', 'content-length', 'user-agent', 'cf-ray']);

/** Span como o `beforeSendSpan` recebe no modo stream. */
export type StreamedSpan = Parameters<NonNullable<CloudflareOptions['beforeSendSpan']>>[0];
type SpanAttributes = StreamedSpan['attributes'];

/** Marca no lugar de um trecho de path que parece token, id longo, telefone ou e-mail. */
export const REDACTED = ':redacted';

/**
 * Tira do evento tudo o que pode carregar conteúdo do cliente. Vale para erros (`beforeSend`);
 * é exportada para teste.
 */
export function scrubEvent<E extends Event>(event: E): E {
  const request = event.request;
  // O padrão da rota (tag `route` do `capture`) vale mais que o path real, que pode ter token.
  const route = typeof event.tags?.route === 'string' ? event.tags.route : undefined;
  if (request) {
    delete request.data;
    delete request.cookies;
    delete request.query_string;
    if (request.url) request.url = scrubRequestUrl(request.url, route);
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
    event.breadcrumbs = event.breadcrumbs
      .map((crumb) => scrubBreadcrumb(crumb))
      .filter((crumb): crumb is Breadcrumb => crumb !== null);
  }
  // O V8 ecoa o texto de entrada na mensagem de `SyntaxError` (ex.: `JSON.parse`); esse texto
  // pode ser conteúdo de mensagem. Fica só o tipo.
  for (const exception of event.exception?.values ?? []) {
    if (exception.type === 'SyntaxError') exception.value = '[removido]';
  }
  return event;
}

/** Breadcrumb sem console e com URL de fetch sem query nem token no path. */
export function scrubBreadcrumb(crumb: Breadcrumb): Breadcrumb | null {
  if (crumb.category === 'console') return null;
  const url = crumb.data?.url;
  if (typeof url !== 'string') return crumb;
  return { ...crumb, data: { ...crumb.data, url: scrubText(url) } };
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

/** URL da requisição: o path vira o padrão da rota quando ele é conhecido. */
function scrubRequestUrl(url: string, route?: string): string {
  return route?.startsWith('/') ? withPath(stripQuery(url), route) : scrubText(url);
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
      if (isHost) return part;
      return isSecretLike(part) || isShortToken(part, parts[i - 1]) ? REDACTED : part;
    })
    .join('/');
}

/**
 * Rotas conhecidas cujo trecho seguinte é um segredo curto que o teste de forma não pega
 * (ex.: o código do CLI, 8 consoantes, em `/dashboard/cli-login/:code`). Vale para o path
 * real; o padrão da rota (`:code`) fica.
 */
const SHORT_TOKEN_AFTER = new Set(['cli-login']);

function isShortToken(part: string, previous: string | undefined): boolean {
  return part.length > 0 && !part.startsWith(':') && SHORT_TOKEN_AFTER.has(previous ?? '');
}

function isSecretLike(part: string): boolean {
  if (part.length === 0 || /\s/.test(part)) return false;
  if (part.includes('@')) return true;
  if (part.length >= 20) return true;
  return (part.match(/\d/g)?.length ?? 0) >= 6;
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
    // Explícito: o `beforeSendSpan` abaixo só roda em `stream`. O `beforeSendTransaction` não
    // entra (no modo stream ele é ignorado e o SDK avisa no log).
    traceLifecycle: 'stream',
    beforeSend: (event) => scrubEvent(event),
    beforeSendSpan: (span) => scrubSpan(span),
    beforeBreadcrumb: (crumb) => scrubBreadcrumb(crumb),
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
  /**
   * Marca a requisição corrente com o `request_id` (traces e logs ligados à requisição) e dá ao
   * span da requisição o nome do padrão da rota (`GET /connect/:token`), nunca o path real.
   */
  bindRequest(requestId: string, method?: string, route?: string): void;
  capture(error: unknown, report: ErrorReport): void;
}

export const sentryReporter: ErrorReporter = {
  bindRequest(requestId, method, route) {
    Sentry.getIsolationScope().setTag('request_id', requestId);
    if (method) nameRequestSpan(method, route);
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

/** Nome do span da requisição: método e padrão da rota, nunca o path com token. */
export function nameRequestSpan(method: string, route: string | undefined): void {
  const active = Sentry.getActiveSpan();
  if (!active) return;
  const root = Sentry.getRootSpan(active);
  const pattern = route?.startsWith('/') ? route : undefined;
  if (pattern) root.setAttribute('http.route', pattern);
  Sentry.updateSpanName(root, pattern ? `${method} ${pattern}` : method);
}
