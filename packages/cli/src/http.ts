// Chamadas do CLI à API. Erro da API (problem+json) vira `CliError` com o `detail` e o `hint`
// em português; falha de rede também. A key só vai no `Authorization`, nunca na URL nem na tela.
import { USER_AGENT } from './protocol.js';

/** Erro que o CLI mostra e encerra com código 1. A mensagem já está pronta para a pessoa. */
export class CliError extends Error {
  readonly status: number | null;
  readonly code: string | null;

  constructor(message: string, status: number | null = null, code: string | null = null) {
    super(message);
    this.name = 'CliError';
    this.status = status;
    this.code = code;
  }
}

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface ApiResponse<T> {
  readonly status: number;
  readonly headers: Headers;
  readonly body: T;
}

export async function apiRequest<T>(
  fetchImpl: FetchLike,
  baseUrl: string,
  path: string,
  init: { method?: string; body?: unknown; apiKey?: string } = {},
): Promise<ApiResponse<T>> {
  const headers: Record<string, string> = { 'User-Agent': USER_AGENT, Accept: 'application/json' };
  if (init.body !== undefined) headers['Content-Type'] = 'application/json';
  if (init.apiKey) headers.Authorization = `Bearer ${init.apiKey}`;
  let response: Response;
  try {
    response = await fetchImpl(new URL(path, baseUrl).toString(), {
      method: init.method ?? 'GET',
      headers,
      ...(init.body !== undefined && { body: JSON.stringify(init.body) }),
    });
  } catch {
    throw new CliError(
      `Não foi possível falar com a API do Zapet em ${baseUrl}. Confira a sua conexão e tente de novo.`,
    );
  }
  if (response.status === 204)
    return { status: 204, headers: response.headers, body: undefined as T };
  const text = await response.text();
  let body: unknown;
  try {
    body = text ? JSON.parse(text) : undefined;
  } catch {
    body = undefined;
  }
  if (response.status >= 400 && response.status !== 429) throw problemError(response.status, body);
  return { status: response.status, headers: response.headers, body: body as T };
}

function problemError(status: number, body: unknown): CliError {
  const problem = (typeof body === 'object' && body !== null ? body : {}) as {
    detail?: unknown;
    hint?: unknown;
    code?: unknown;
  };
  const detail = typeof problem.detail === 'string' ? problem.detail : `A API respondeu ${status}.`;
  const hint = typeof problem.hint === 'string' ? `\n${problem.hint}` : '';
  return new CliError(
    `${detail}${hint}`,
    status,
    typeof problem.code === 'string' ? problem.code : null,
  );
}

/** Segundos do `Retry-After`, ou o padrão. */
export function retryAfterSeconds(headers: Headers, fallback: number): number {
  const value = Number(headers.get('Retry-After'));
  return Number.isFinite(value) && value > 0 ? value : fallback;
}
