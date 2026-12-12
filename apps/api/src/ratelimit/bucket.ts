// Balde de fichas do rate limit (D-49): proteção de infra, não de conteúdo. Só conta; nunca vê
// telefone, texto ou corpo da requisição.
//
// O balde começa cheio (`burst` fichas) e reabastece `rate` fichas por segundo até o teto. Cada
// requisição gasta uma ficha (ou `cost` fichas, como a verificação de números, que gasta uma por
// número); sem fichas suficientes, `429` com o tempo até haver. Assim o envio aceita uma rajada
// de 20 e, sustentado, 10 por segundo.

export interface RateLimitPolicy {
  /** Fichas repostas por segundo (o ritmo sustentado). */
  readonly rate: number;
  /** Tamanho do balde: a rajada máxima a partir do balde cheio. */
  readonly burst: number;
}

/** Envio: 10 msg/s por instância, rajada de 20 (D-49). Vale para teste e produção. */
export const SEND_POLICY: RateLimitPolicy = { rate: 10, burst: 20 };
/** Leitura (Inbox, logs): 50 req/s por key (D-49). */
export const READ_POLICY: RateLimitPolicy = { rate: 50, burst: 50 };

export interface RateLimitDecision {
  readonly allowed: boolean;
  /** `RateLimit-Limit`: o tamanho do balde. */
  readonly limit: number;
  /** `RateLimit-Remaining`: fichas inteiras que sobraram depois desta requisição. */
  readonly remaining: number;
  /** `RateLimit-Reset`: segundos até o balde encher de novo (0 se já está cheio). */
  readonly reset: number;
  /** `Retry-After` (só quando recusada): segundos até haver uma ficha. Mínimo 1. */
  readonly retryAfter?: number;
}

/** Folga para o erro de ponto flutuante do reabastecimento (10 × 0,1 s não é sempre 1,0). */
const EPSILON = 1e-9;

export class TokenBucket {
  #tokens: number;
  #updatedAt: number;

  constructor(
    readonly policy: RateLimitPolicy,
    now: number,
  ) {
    assertPolicy(policy);
    this.#tokens = policy.burst;
    this.#updatedAt = now;
  }

  /** Gasta `cost` fichas (padrão 1), se houver todas; senão, nenhuma. `now` em ms. */
  consume(now: number, cost = 1): RateLimitDecision {
    if (!isValidCost(cost, this.policy)) throw new RangeError('ratelimit: custo inválido');
    this.#refill(now);
    const { rate, burst } = this.policy;
    const allowed = this.#tokens + EPSILON >= cost;
    if (allowed) this.#tokens = Math.max(0, this.#tokens - cost);
    const tokens = this.#tokens;
    const decision = {
      allowed,
      limit: burst,
      remaining: Math.floor(tokens + EPSILON),
      reset: Math.max(0, Math.ceil((burst - tokens) / rate - EPSILON)),
    };
    if (allowed) return decision;
    return { ...decision, retryAfter: Math.max(1, Math.ceil((cost - tokens) / rate - EPSILON)) };
  }

  #refill(now: number): void {
    const elapsed = Math.max(0, now - this.#updatedAt) / 1000;
    this.#tokens = Math.min(this.policy.burst, this.#tokens + elapsed * this.policy.rate);
    this.#updatedAt = Math.max(this.#updatedAt, now);
  }
}

/** Custo de uma requisição: inteiro de 1 ao tamanho do balde (mais que isso nunca passaria). */
export function isValidCost(cost: unknown, policy: RateLimitPolicy): cost is number {
  return typeof cost === 'number' && Number.isInteger(cost) && cost >= 1 && cost <= policy.burst;
}

export function isRateLimitPolicy(value: unknown): value is RateLimitPolicy {
  if (typeof value !== 'object' || value === null) return false;
  const { rate, burst } = value as Record<string, unknown>;
  return (
    typeof rate === 'number' &&
    typeof burst === 'number' &&
    Number.isFinite(rate) &&
    Number.isInteger(burst) &&
    rate > 0 &&
    burst >= 1
  );
}

function assertPolicy(policy: RateLimitPolicy): void {
  if (!isRateLimitPolicy(policy)) throw new RangeError('ratelimit: política inválida');
}
