// Cliente do rate limit para as rotas da API (D-49). Endereça o DO `RateLimiter` do balde
// certo e devolve a decisão; quem decide o que fazer com ela é `http.ts`.
//
// O nome do DO leva o tenant: um balde de outro tenant nunca é o mesmo, mesmo com o mesmo uuid
// de instância ou key (PLANO §1.2 regra 3).
import type { RateLimitDecision, RateLimitPolicy } from './bucket.js';
import { type ConsumeResponse, RATE_LIMIT_ORIGIN } from './durable-object.js';

/** O que o cliente usa do binding `DurableObjectNamespace` (e o fake dos testes). */
export interface RateLimitNamespace {
  idFromName(name: string): unknown;
  get(id: never): { fetch(request: Request): Promise<Response> };
}

/** Balde de envio: um por instância de um tenant (teste e produção). */
export function sendLimitName(target: { tenantId: string; instanceId: string }): string {
  return `ratelimit:send:${target.tenantId}:${target.instanceId}`;
}

/** Balde de leitura: um por key de um tenant. */
export function readLimitName(target: { tenantId: string; keyId: string }): string {
  return `ratelimit:read:${target.tenantId}:${target.keyId}`;
}

/** Cliente do binding `RATE_LIMIT`, ou `null` se o Worker rodar sem ele (testes de rota). */
export function rateLimitFromEnv(
  env: { readonly RATE_LIMIT?: RateLimitNamespace } | undefined,
): RateLimitClient | null {
  return env?.RATE_LIMIT ? new RateLimitClient(env.RATE_LIMIT) : null;
}

export class RateLimitClient {
  readonly #namespace: RateLimitNamespace;

  constructor(namespace: RateLimitNamespace) {
    this.#namespace = namespace;
  }

  /** Gasta `cost` fichas (padrão 1) do balde `name`. Lança se o DO não responder `200`. */
  async consume(name: string, policy: RateLimitPolicy, cost = 1): Promise<RateLimitDecision> {
    const stub = this.#namespace.get(this.#namespace.idFromName(name) as never);
    const response = await stub.fetch(
      new Request(`${RATE_LIMIT_ORIGIN}/consume`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(cost === 1 ? { policy } : { policy, cost }),
      }),
    );
    if (!response.ok) throw new Error(`ratelimit: DO respondeu ${response.status}`);
    const body = (await response.json()) as ConsumeResponse;
    return {
      allowed: body.allowed,
      limit: body.limit,
      remaining: body.remaining,
      reset: body.reset,
      ...(body.retry_after !== undefined && { retryAfter: body.retry_after }),
    };
  }
}
