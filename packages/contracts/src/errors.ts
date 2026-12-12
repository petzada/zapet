// Catálogo fechado de erros (D-21, D-93.3). O enum `ErrorCode` vem da OpenAPI;
// aqui cada `code` ganha o status HTTP e o `title` fixos. Um `code` novo entra
// primeiro na OpenAPI e depois aqui: o `Record` abaixo não compila sem ele.
import { type ErrorCode, ErrorCodeValues, type Problem } from './generated/schemas.js';

export const PROBLEM_CONTENT_TYPE = 'application/problem+json';
export const ERROR_DOCS_BASE_URL = 'https://docs.zapet.dev/errors/';

export type ErrorStatus = 400 | 401 | 402 | 403 | 404 | 409 | 410 | 422 | 429 | 500 | 503;

export interface ErrorCatalogEntry {
  /** Status HTTP sempre usado com este `code`. */
  readonly status: ErrorStatus;
  /** `title` do problem+json, em português (D-17). */
  readonly title: string;
}

export const ERROR_CATALOG = {
  invalid_request: { status: 400, title: 'Requisição inválida' },
  validation_failed: { status: 422, title: 'Dados inválidos' },
  invalid_phone: { status: 422, title: 'Número inválido' },
  idempotency_key_reused: { status: 422, title: 'Idempotency-Key reutilizada' },
  invalid_api_key: { status: 401, title: 'Key inválida' },
  payment_required: { status: 402, title: 'Pagamento pendente' },
  quota_exceeded: { status: 402, title: 'Franquia de instâncias esgotada' },
  account_suspended: { status: 403, title: 'Conta suspensa' },
  browser_requests_blocked: { status: 403, title: 'Chamada do navegador bloqueada' },
  not_found: { status: 404, title: 'Não encontrado' },
  instance_disconnected: { status: 409, title: 'Instância desconectada' },
  instance_mode_mismatch: { status: 409, title: 'Instância e key de modos diferentes' },
  rate_limited: { status: 429, title: 'Muitas requisições' },
  internal_error: { status: 500, title: 'Erro interno' },
  provider_unavailable: { status: 503, title: 'Instabilidade no fornecedor do WhatsApp' },
  // Link de conexão (F3-05, D-14): a página pública diz qual dos dois aconteceu.
  connect_link_expired: { status: 410, title: 'Link de conexão expirado' },
  connect_link_revoked: { status: 410, title: 'Link de conexão cancelado' },
  // Linha Agentes (F8-03, D-135): o recurso pedido é de outro degrau; o `hint` diz qual.
  plan_upgrade_required: { status: 402, title: 'Recurso fora do plano' },
  // Membros de time (F7-02, D-135): o papel de quem está na sessão não permite a ação.
  permission_denied: { status: 403, title: 'Sem permissão para esta ação' },
} as const satisfies Record<ErrorCode, ErrorCatalogEntry>;

/** Todos os `code` do catálogo, na ordem da OpenAPI. */
export const ERROR_CODES: readonly ErrorCode[] = ErrorCodeValues;

export function isErrorCode(value: unknown): value is ErrorCode {
  return typeof value === 'string' && Object.hasOwn(ERROR_CATALOG, value);
}

/** URL do `type` do problem+json: a página da doc daquele `code`. */
export function problemTypeUrl(code: ErrorCode): string {
  return `${ERROR_DOCS_BASE_URL}${code}`;
}

export interface ProblemInput {
  code: ErrorCode;
  detail: string;
  /** Path da requisição que falhou. */
  instance: string;
  request_id: string;
  hint?: string;
  retry_after?: number;
}

/**
 * Monta um problem+json completo a partir do catálogo: `type`, `title` e `status`
 * nunca são escritos à mão, então não divergem do `code`.
 */
export function buildProblem(input: ProblemInput): Problem {
  const entry: ErrorCatalogEntry = ERROR_CATALOG[input.code];
  const problem: Problem = {
    type: problemTypeUrl(input.code),
    title: entry.title,
    status: entry.status,
    detail: input.detail,
    instance: input.instance,
    code: input.code,
    request_id: input.request_id,
  };
  if (input.hint !== undefined) problem.hint = input.hint;
  if (input.retry_after !== undefined) problem.retry_after = input.retry_after;
  return problem;
}
