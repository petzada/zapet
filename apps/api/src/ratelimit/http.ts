// Rate limit na borda HTTP (D-49): headers `RateLimit-*` e `429 rate_limited` em problem+json
// com `Retry-After` igual ao `retry_after` (D-93.3).
//
// - Envio (`limitSend`): 10 msg/s por instância, rajada de 20, em teste e em produção. É
//   chamado pela rota de envio logo antes de mandar ao sandbox ou ao fornecedor, depois da key,
//   da instância e do corpo: requisição inválida não gasta ficha. Na F2-08, a idempotência vem
//   antes dele: repetição com a mesma `Idempotency-Key` ou duplicata de 10 s devolve o resultado
//   guardado sem gastar ficha, e um `429` não fica guardado como resultado da key (o SDK repete
//   com a mesma key e o envio tem de acontecer).
// - Leitura (`readRateLimit`): 50 req/s por key, para as rotas de leitura (Inbox, logs).
//
// O número mágico `0429` do sandbox (D-93.10) é outra coisa: simula o `429` sem gastar fichas.
//
// Se o DO falhar, a requisição passa (o limite protege a infra; parar todo envio por causa dele
// seria pior) e fica um log `ratelimit_unavailable`, só com metadados.
import type { Context, MiddlewareHandler } from 'hono';
import { ApiError, problemFromApiError, problemResponse } from '../errors.js';
import { toPublicId } from '../ids.js';
import type { ApiKeyEnv } from '../keys/middleware.js';
import { consoleLogger, type Logger } from '../log.js';
import { type RateLimitDecision, READ_POLICY, SEND_POLICY } from './bucket.js';
import { type RateLimitClient, rateLimitFromEnv, readLimitName, sendLimitName } from './client.js';

export interface RateLimitOptions {
  /** Cliente do rate limit. Padrão: o binding `RATE_LIMIT`; sem ele, não limita. */
  readonly client?: RateLimitClient | null;
  /** Para o log de DO indisponível. Padrão: o console (Workers Logs). */
  readonly logger?: Logger;
}

/**
 * Gasta uma ficha do envio da instância (ou `cost` fichas: a verificação de números gasta uma
 * por número). Liberada: põe os headers `RateLimit-*` na resposta e devolve `null`. Recusada:
 * devolve o `429` pronto, que a rota responde sem enviar.
 */
export async function limitSend(
  c: Context<ApiKeyEnv>,
  instanceId: string,
  options: RateLimitOptions = {},
  cost = 1,
): Promise<Response | null> {
  const { tenantId } = c.get('apiKey');
  const decision = await decide(c, sendLimitName({ tenantId, instanceId }), 'send', options, cost);
  if (!decision) return null;
  if (decision.allowed) {
    setRateLimitHeaders(c, decision);
    return null;
  }
  return rateLimited(c, decision, {
    detail: `A instância ${toPublicId('inst', instanceId)} passou de ${SEND_POLICY.rate} mensagens por segundo.`,
    hint: `Espere o tempo do header Retry-After e repita. Ritmo aceito: ${SEND_POLICY.rate} mensagens por segundo por instância, com rajada de até ${SEND_POLICY.burst}. O SDK espera e repete sozinho.`,
  });
}

/** Middleware das rotas de leitura com key: 50 req/s por key, headers em toda resposta. */
export function readRateLimit(options: RateLimitOptions = {}): MiddlewareHandler<ApiKeyEnv> {
  return async (c, next) => {
    const { tenantId, keyId } = c.get('apiKey');
    const decision = await decide(c, readLimitName({ tenantId, keyId }), 'read', options);
    if (decision && !decision.allowed) {
      return rateLimited(c, decision, {
        detail: `A key passou de ${READ_POLICY.rate} leituras por segundo.`,
        hint: 'Espere o tempo do header Retry-After e repita. Para acompanhar mensagens novas, prefira os webhooks a consultar em laço.',
      });
    }
    await next();
    // Depois do `next`, `c.res` já é a resposta final, inclusive a de erro do `onError`.
    if (decision) setRateLimitHeaders(c, decision);
    return undefined;
  };
}

async function decide(
  c: Context<ApiKeyEnv>,
  name: string,
  kind: 'send' | 'read',
  options: RateLimitOptions,
  cost = 1,
): Promise<RateLimitDecision | null> {
  const client = options.client !== undefined ? options.client : rateLimitFromEnv(c.env);
  if (!client) return null;
  try {
    return await client.consume(name, kind === 'send' ? SEND_POLICY : READ_POLICY, cost);
  } catch (error) {
    (options.logger ?? consoleLogger)({
      level: 'warn',
      event: 'ratelimit_unavailable',
      request_id: requestIdOf(c),
      method: c.req.method,
      route: c.req.routePath,
      status: 0,
      error_name: error instanceof Error ? error.name : typeof error,
    });
    return null;
  }
}

function setRateLimitHeaders(c: Context, decision: RateLimitDecision): void {
  // Ler `c.res` cria a resposta da requisição já com estes headers; o Hono os copia para a
  // resposta final, inclusive a de erro do `onError` (ex.: `409` do sandbox depois da ficha
  // gasta). Só com `c.header`, eles ficariam só nas respostas de sucesso.
  void c.res;
  c.header('RateLimit-Limit', String(decision.limit));
  c.header('RateLimit-Remaining', String(decision.remaining));
  c.header('RateLimit-Reset', String(decision.reset));
}

function rateLimited(
  c: Context<ApiKeyEnv>,
  decision: RateLimitDecision,
  text: { detail: string; hint: string },
): Response {
  const error = new ApiError('rate_limited', { ...text, retryAfter: decision.retryAfter ?? 1 });
  const response = problemResponse(
    problemFromApiError(error, { requestId: requestIdOf(c), path: c.req.path }),
  );
  response.headers.set('RateLimit-Limit', String(decision.limit));
  response.headers.set('RateLimit-Remaining', String(decision.remaining));
  response.headers.set('RateLimit-Reset', String(decision.reset));
  response.headers.set('Cache-Control', 'no-store');
  return response;
}

/** Posto pelo app antes de qualquer rota; fora dele (teste da rota solta), `none`. */
function requestIdOf(c: Context): string {
  return (c.var as { requestId?: string }).requestId ?? 'none';
}
