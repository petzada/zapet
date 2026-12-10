// Erros da API sempre em problem+json completo (D-21, D-93.3, PLANO §1.2 regra 4): o `code`
// vem do catálogo fechado de `@zapet/contracts`, que define `type`, `title` e `status`.
import { buildProblem, type ErrorCode, PROBLEM_CONTENT_TYPE, type Problem } from '@zapet/contracts';

export interface ApiErrorInit {
  /** O que aconteceu, em português. Nunca inclua conteúdo de mensagem (D-73). */
  readonly detail: string;
  readonly hint?: string;
  readonly retryAfter?: number;
}

/** Erro esperado, que vira problem+json com o `code` dado. */
export class ApiError extends Error {
  readonly code: ErrorCode;
  readonly detail: string;
  readonly hint: string | undefined;
  readonly retryAfter: number | undefined;

  constructor(code: ErrorCode, init: ApiErrorInit) {
    super(init.detail);
    this.name = 'ApiError';
    this.code = code;
    this.detail = init.detail;
    this.hint = init.hint;
    this.retryAfter = init.retryAfter;
  }
}

export interface ProblemContext {
  readonly requestId: string;
  /** Path da requisição (vira o `instance`). */
  readonly path: string;
}

export function problemFromApiError(error: ApiError, ctx: ProblemContext): Problem {
  return buildProblem({
    code: error.code,
    detail: error.detail,
    instance: ctx.path,
    request_id: ctx.requestId,
    ...(error.hint !== undefined && { hint: error.hint }),
    ...(error.retryAfter !== undefined && { retry_after: error.retryAfter }),
  });
}

/** Resposta HTTP de um problem+json, com `Retry-After` quando o corpo traz `retry_after`. */
export function problemResponse(problem: Problem): Response {
  const headers = new Headers({ 'Content-Type': PROBLEM_CONTENT_TYPE });
  if (problem.retry_after !== undefined) headers.set('Retry-After', String(problem.retry_after));
  return new Response(JSON.stringify(problem), { status: problem.status, headers });
}
