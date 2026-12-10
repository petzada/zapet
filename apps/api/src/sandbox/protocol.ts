// Protocolo interno entre o Worker da API e o Durable Object do sandbox: `POST /<op>` com JSON.
// Nunca é exposto ao cliente (o DO só é alcançado pelo binding `SANDBOX`). Erros esperados
// viajam como `{ error: { code, detail, hint?, retry_after? } }` com o status do catálogo, e o
// `SandboxClient` os transforma de volta em `ApiError` (problem+json na borda, D-21).
import { ERROR_CATALOG, isErrorCode } from '@zapet/contracts';
import { ApiError } from '../errors.js';
import type {
  DisconnectReason,
  SandboxEngine,
  SandboxInboundInput,
  SandboxSendInput,
  SandboxTarget,
} from './engine.js';

export const SANDBOX_OPS = [
  'connect',
  'status',
  'send',
  'inbound',
  'disconnect',
  'events',
  'delete',
] as const;
export type SandboxOp = (typeof SANDBOX_OPS)[number];

/** Origem fictícia das requisições ao DO (só o path importa). */
export const SANDBOX_ORIGIN = 'https://sandbox.internal';

export interface SandboxRequestBody {
  readonly target: SandboxTarget;
  readonly send?: SandboxSendInput;
  readonly inbound?: SandboxInboundInput;
  readonly reason?: DisconnectReason;
  readonly after?: string;
}

export interface SandboxErrorBody {
  readonly error: {
    readonly code: string;
    readonly detail: string;
    readonly hint?: string;
    readonly retry_after?: number;
  };
}

/** Atende uma requisição do protocolo com o engine do DO. */
export async function handleSandboxRequest(
  engine: SandboxEngine,
  request: Request,
): Promise<Response> {
  const op = new URL(request.url).pathname.slice(1);
  if (request.method !== 'POST' || !isOp(op)) {
    return errorResponse(new ApiError('not_found', { detail: 'Operação do sandbox inexistente.' }));
  }
  let body: SandboxRequestBody;
  try {
    body = (await request.json()) as SandboxRequestBody;
  } catch {
    body = undefined as unknown as SandboxRequestBody;
  }
  if (!isTarget(body?.target)) {
    return errorResponse(
      new ApiError('invalid_request', { detail: 'Requisição do sandbox sem alvo válido.' }),
    );
  }

  try {
    const target = body.target;
    switch (op) {
      case 'connect':
        return json(await engine.connect(target));
      case 'status':
        return json(await engine.status(target));
      case 'send':
        return json(await engine.send(target, body.send ?? ({} as SandboxSendInput)));
      case 'inbound':
        return json(
          await engine.simulateInbound(target, body.inbound ?? ({} as SandboxInboundInput)),
        );
      case 'disconnect':
        return json(await engine.disconnect(target, body.reason));
      case 'events':
        return json({ data: await engine.events(target, body.after) });
      case 'delete':
        await engine.delete(target);
        return json({ deleted: true });
    }
  } catch (error) {
    if (error instanceof ApiError) return errorResponse(error);
    throw error;
  }
}

function isOp(value: string): value is SandboxOp {
  return (SANDBOX_OPS as readonly string[]).includes(value);
}

function isTarget(value: unknown): value is SandboxTarget {
  if (typeof value !== 'object' || value === null) return false;
  const t = value as Record<string, unknown>;
  return (
    typeof t.tenantId === 'string' &&
    typeof t.projectId === 'string' &&
    typeof t.instanceId === 'string' &&
    typeof t.phone === 'string'
  );
}

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    headers: { 'Content-Type': 'application/json' },
  });
}

function errorResponse(error: ApiError): Response {
  const body: SandboxErrorBody = {
    error: {
      code: error.code,
      detail: error.detail,
      ...(error.hint !== undefined && { hint: error.hint }),
      ...(error.retryAfter !== undefined && { retry_after: error.retryAfter }),
    },
  };
  return new Response(JSON.stringify(body), {
    status: ERROR_CATALOG[error.code].status,
    headers: { 'Content-Type': 'application/json' },
  });
}

/** Reconstrói o `ApiError` de uma resposta de erro do DO. */
export async function apiErrorFrom(response: Response): Promise<ApiError> {
  const body = (await response.json().catch(() => null)) as SandboxErrorBody | null;
  const error = body?.error;
  if (!error || !isErrorCode(error.code) || typeof error.detail !== 'string') {
    throw new Error(`sandbox: resposta de erro inválida (${response.status})`);
  }
  return new ApiError(error.code, {
    detail: error.detail,
    ...(error.hint !== undefined && { hint: error.hint }),
    ...(error.retry_after !== undefined && { retryAfter: error.retry_after }),
  });
}
