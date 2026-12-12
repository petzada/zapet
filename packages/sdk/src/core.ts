// Núcleo HTTP do SDK: só `fetch`, `AbortController`, `setTimeout` e Web Crypto, então roda
// igual em Node 20+, Deno, Bun, Cloudflare Workers e Supabase Edge Functions.
//
// - `Idempotency-Key` gerada em todo POST e reusada nos retries (D-93.4).
// - Retry com backoff exponencial e jitter em rede, timeout, 429 e 5xx; respeita
//   `Retry-After` / `retry_after` (D-49, D-93.3).
// - Erro sempre como `ZapetApiError` com os campos do problem+json (D-21).
import { ZapetApiError, ZapetConnectionError, ZapetError } from './errors.js';
import { OPERATIONS, type OperationId, type Problem } from './generated/openapi.js';
import { VERSION } from './version.js';

export const DEFAULT_BASE_URL = 'https://api.zapet.dev';
export const DEFAULT_TIMEOUT_MS = 30_000;
export const DEFAULT_MAX_RETRIES = 2;
const DEFAULT_RETRY_DELAY_MS = 500;
const MAX_BACKOFF_MS = 8_000;
/** `Retry-After` acima disso não é esperado em silêncio: o erro sobe para quem chamou. */
const MAX_RETRY_AFTER_SECONDS = 60;
const RETRYABLE_STATUS = new Set([408, 429, 500, 502, 503, 504]);

export interface ZapetOptions {
  /** Key do projeto (`zp_test_...` ou `zp_live_...`). Padrão: env `ZAPET_API_KEY`. */
  apiKey?: string | undefined;
  /** Padrão: env `ZAPET_BASE_URL` ou `https://api.zapet.dev`. */
  baseUrl?: string | undefined;
  /** Segredo `whsec_...` do endpoint de webhook. Padrão: env `ZAPET_WEBHOOK_SECRET`. */
  webhookSecret?: string | undefined;
  /** Tempo máximo de cada tentativa, em ms. Padrão: 30 s. */
  timeoutMs?: number | undefined;
  /** Quantas vezes repetir depois da primeira tentativa. Padrão: 2. */
  maxRetries?: number | undefined;
  /** Base do backoff exponencial, em ms. Padrão: 500. */
  retryDelayMs?: number | undefined;
  /** `fetch` alternativo (testes, proxies). Padrão: o `fetch` global do runtime. */
  fetch?: typeof fetch | undefined;
  /** Headers extras em toda requisição. */
  defaultHeaders?: Record<string, string> | undefined;
  /**
   * A key do Zapet nunca deve ir para o navegador (D-79): por padrão o SDK recusa rodar
   * numa página. Só ligue isto se souber o que está fazendo.
   */
  dangerouslyAllowBrowser?: boolean | undefined;
}

/** Opções de uma chamada. */
export interface RequestOptions {
  /** `Idempotency-Key` própria. Sem ela, o SDK gera uma em todo POST. */
  idempotencyKey?: string | undefined;
  timeoutMs?: number | undefined;
  maxRetries?: number | undefined;
  signal?: AbortSignal | undefined;
  headers?: Record<string, string> | undefined;
}

export interface CallInput {
  path?: Record<string, string>;
  query?: object | undefined;
  body?: unknown;
  headers?: Record<string, string>;
  options?: RequestOptions | undefined;
}

type EnvSource = {
  process?: { env?: Record<string, string | undefined> };
  Deno?: { env?: { get(name: string): string | undefined } };
};

/** Lê uma env var em qualquer runtime, sem quebrar onde não há permissão nem `process`. */
export function readEnv(name: string): string | undefined {
  const g = globalThis as EnvSource;
  try {
    const fromDeno = g.Deno?.env?.get(name);
    if (fromDeno) return fromDeno;
  } catch {
    // Deno sem --allow-env: segue sem a variável.
  }
  try {
    return g.process?.env?.[name] || undefined;
  } catch {
    return undefined;
  }
}

function isBrowserPage(): boolean {
  const g = globalThis as { window?: unknown; document?: unknown };
  return typeof g.window !== 'undefined' && typeof g.document !== 'undefined';
}

export function randomId(): string {
  const c = globalThis.crypto;
  if (typeof c?.randomUUID === 'function') return c.randomUUID();
  const bytes = c.getRandomValues(new Uint8Array(16));
  return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function sleep(ms: number, signal: AbortSignal | undefined): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason);
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason);
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function parseRetryAfter(headers: Headers, problem: Problem | null): number | null {
  const header = headers.get('Retry-After');
  if (header !== null && header.trim() !== '') {
    const seconds = Number(header);
    if (Number.isFinite(seconds) && seconds >= 0) return seconds;
    const date = Date.parse(header);
    if (!Number.isNaN(date)) return Math.max(0, Math.ceil((date - Date.now()) / 1000));
  }
  const fromBody = problem?.retry_after;
  return typeof fromBody === 'number' && fromBody >= 0 ? fromBody : null;
}

async function readProblem(response: Response): Promise<Problem | null> {
  const text = await response.text().catch(() => '');
  if (!text) return null;
  try {
    const body = JSON.parse(text) as unknown;
    if (typeof body === 'object' && body !== null && 'code' in body && 'status' in body) {
      return body as Problem;
    }
  } catch {
    // Corpo que não é JSON (proxy, HTML): fica sem problem.
  }
  return null;
}

export class HttpClient {
  readonly apiKey: string | undefined;
  readonly baseUrl: string;
  private readonly timeoutMs: number;
  private readonly maxRetries: number;
  private readonly retryDelayMs: number;
  private readonly fetchImpl: typeof fetch;
  private readonly defaultHeaders: Record<string, string>;

  constructor(options: ZapetOptions) {
    if (isBrowserPage() && !options.dangerouslyAllowBrowser) {
      throw new ZapetError(
        'O SDK do Zapet roda só no servidor: a key nunca pode ir para o navegador (D-79). ' +
          'Chame a API de uma rota de backend ou de uma Edge Function.',
      );
    }
    this.apiKey = options.apiKey ?? readEnv('ZAPET_API_KEY');
    this.baseUrl = (options.baseUrl ?? readEnv('ZAPET_BASE_URL') ?? DEFAULT_BASE_URL).replace(
      /\/+$/,
      '',
    );
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.maxRetries = options.maxRetries ?? DEFAULT_MAX_RETRIES;
    this.retryDelayMs = options.retryDelayMs ?? DEFAULT_RETRY_DELAY_MS;
    if (!options.fetch && typeof globalThis.fetch !== 'function') {
      throw new ZapetError('Este runtime não tem `fetch`: passe um em `new Zapet({ fetch })`.');
    }
    // Sem o bind, o fetch global de alguns runtimes falha com "Illegal invocation".
    this.fetchImpl = options.fetch ?? globalThis.fetch.bind(globalThis);
    this.defaultHeaders = options.defaultHeaders ?? {};
  }

  /** Chama uma operação da OpenAPI pelo `operationId`. */
  async call<T>(operationId: OperationId, input: CallInput = {}): Promise<T> {
    const op = OPERATIONS[operationId];
    let path: string = op.path;
    for (const name of op.pathParams) {
      const value = input.path?.[name];
      if (!value) throw new ZapetError(`Falta o parâmetro \`${name}\` em ${operationId}.`);
      path = path.replace(`{${name}}`, encodeURIComponent(value));
    }
    return this.request<T>(op.method, path, input);
  }

  async request<T>(method: string, path: string, input: CallInput = {}): Promise<T> {
    const { options = {} } = input;
    if (!this.apiKey) {
      throw new ZapetError(
        'Falta a key do Zapet: passe `new Zapet({ apiKey })` ou defina a env `ZAPET_API_KEY`.',
      );
    }
    const url = new URL(`${this.baseUrl}${path}`);
    for (const [key, value] of Object.entries(input.query ?? {})) {
      if (value !== undefined && value !== null) url.searchParams.set(key, String(value));
    }
    const idempotencyKey =
      options.idempotencyKey ?? (method === 'POST' ? `sdk_${randomId()}` : undefined);
    const headers: Record<string, string> = {
      Accept: 'application/json',
      'User-Agent': `zapet-js/${VERSION}`,
      ...this.defaultHeaders,
      ...input.headers,
      ...options.headers,
      Authorization: `Bearer ${this.apiKey}`,
    };
    if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey;
    const hasBody = input.body !== undefined;
    // `FormData` (upload de mídia) vai como multipart: o `fetch` põe o Content-Type com o boundary.
    const multipart = typeof FormData !== 'undefined' && input.body instanceof FormData;
    if (hasBody && !multipart) headers['Content-Type'] = 'application/json';
    const body: string | FormData | undefined = multipart
      ? (input.body as FormData)
      : hasBody
        ? JSON.stringify(input.body)
        : undefined;

    const maxRetries = options.maxRetries ?? this.maxRetries;
    const timeoutMs = options.timeoutMs ?? this.timeoutMs;

    for (let attempt = 0; ; attempt++) {
      const canRetry = attempt < maxRetries;
      const controller = new AbortController();
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, timeoutMs);
      const onUserAbort = () => controller.abort(options.signal?.reason);
      options.signal?.addEventListener('abort', onUserAbort, { once: true });

      let response: Response;
      try {
        const init: RequestInit = { method, headers, signal: controller.signal };
        if (body !== undefined) init.body = body;
        response = await this.fetchImpl(url, init);
      } catch (cause) {
        if (options.signal?.aborted) throw options.signal.reason ?? cause;
        if (canRetry) {
          await sleep(this.backoff(attempt), options.signal);
          continue;
        }
        throw new ZapetConnectionError(
          timedOut
            ? `Sem resposta do Zapet em ${timeoutMs} ms. O estado é desconhecido: repita com a mesma Idempotency-Key.`
            : 'Falha de rede ao chamar o Zapet. O estado é desconhecido: repita com a mesma Idempotency-Key.',
          { cause, timedOut, idempotencyKey: idempotencyKey ?? null },
        );
      } finally {
        clearTimeout(timer);
        options.signal?.removeEventListener('abort', onUserAbort);
      }

      if (response.ok) {
        if (response.status === 204) return undefined as T;
        const text = await response.text();
        return (text ? JSON.parse(text) : undefined) as T;
      }

      const problem = await readProblem(response);
      const retryAfter = parseRetryAfter(response.headers, problem);
      if (canRetry && RETRYABLE_STATUS.has(response.status)) {
        if (retryAfter === null || retryAfter <= MAX_RETRY_AFTER_SECONDS) {
          await sleep(
            retryAfter !== null ? retryAfter * 1000 : this.backoff(attempt),
            options.signal,
          );
          continue;
        }
      }
      throw new ZapetApiError({
        status: response.status,
        problem,
        headers: response.headers,
        retryAfter,
        idempotencyKey: idempotencyKey ?? null,
      });
    }
  }

  /** Backoff exponencial com jitter: ~0,5 s, ~1 s, ~2 s... até 8 s. */
  private backoff(attempt: number): number {
    const base = Math.min(MAX_BACKOFF_MS, this.retryDelayMs * 2 ** attempt);
    return base / 2 + Math.random() * (base / 2);
  }
}
