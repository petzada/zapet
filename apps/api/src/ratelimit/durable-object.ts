// Durable Object do rate limit (D-49, SPEC §Durable Objects): um por balde, endereçado pelo
// nome (`sendLimitName`, `readLimitName`). O DO roda uma requisição por vez, então ler, gastar
// e gravar a ficha é atômico sem trava.
//
// O balde vive só na memória: o DO só é despejado depois de segundos parado, e aí o balde já
// estaria cheio de novo (20 fichas a 10/s enchem em 2 s). Nada vai para o storage.
//
// Classe sem herdar de `DurableObject` (API por `fetch`), como o sandbox: o módulo carrega
// também no Node, onde `cloudflare:workers` não existe, e os testes cobrem o mesmo código.
import { isRateLimitPolicy, isValidCost, type RateLimitPolicy, TokenBucket } from './bucket.js';

/** Origem fictícia das requisições ao DO (só o path importa). Nunca exposta ao cliente. */
export const RATE_LIMIT_ORIGIN = 'https://ratelimit.internal';

/** Corpo de `POST /consume`. */
export interface ConsumeRequest {
  readonly policy: RateLimitPolicy;
  /** Fichas a gastar de uma vez (padrão 1). */
  readonly cost?: number;
}

/** Resposta de `POST /consume`, em snake_case como o resto do protocolo interno. */
export interface ConsumeResponse {
  readonly allowed: boolean;
  readonly limit: number;
  readonly remaining: number;
  readonly reset: number;
  readonly retry_after?: number;
}

/** O balde de um DO. Separado da classe para o teste controlar o relógio. */
export class RateLimitState {
  #bucket: TokenBucket | null = null;

  constructor(private readonly now: () => number = Date.now) {}

  consume(policy: RateLimitPolicy, cost = 1): ConsumeResponse {
    const now = this.now();
    // Política nova (deploy mudou o limite): começa um balde cheio com ela.
    if (!this.#bucket || !samePolicy(this.#bucket.policy, policy)) {
      this.#bucket = new TokenBucket(policy, now);
    }
    const decision = this.#bucket.consume(now, cost);
    return {
      allowed: decision.allowed,
      limit: decision.limit,
      remaining: decision.remaining,
      reset: decision.reset,
      ...(decision.retryAfter !== undefined && { retry_after: decision.retryAfter }),
    };
  }
}

/** Atende o protocolo interno. Fora dele, `400`/`404` sem detalhe (só a API chama o DO). */
export async function handleRateLimitRequest(
  state: RateLimitState,
  request: Request,
): Promise<Response> {
  const path = new URL(request.url).pathname;
  if (request.method !== 'POST' || path !== '/consume') {
    return new Response(null, { status: 404 });
  }
  const body = (await request.json().catch(() => null)) as Partial<ConsumeRequest> | null;
  if (!body || !isRateLimitPolicy(body.policy)) return new Response(null, { status: 400 });
  const cost = body.cost ?? 1;
  if (!isValidCost(cost, body.policy)) return new Response(null, { status: 400 });
  return Response.json(state.consume(body.policy, cost));
}

export class RateLimiter {
  // O runtime chama `new RateLimiter(ctx, env)`; o balde não usa nenhum dos dois.
  readonly #state = new RateLimitState();

  fetch(request: Request): Promise<Response> {
    return handleRateLimitRequest(this.#state, request);
  }
}

function samePolicy(a: RateLimitPolicy, b: RateLimitPolicy): boolean {
  return a.rate === b.rate && a.burst === b.burst;
}
