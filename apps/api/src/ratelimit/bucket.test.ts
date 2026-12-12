// Balde de fichas, estado do DO e protocolo interno (D-49), com relógio controlado.
import { describe, expect, it } from 'vitest';
import { READ_POLICY, SEND_POLICY, TokenBucket } from './bucket.js';
import {
  RateLimitClient,
  type RateLimitNamespace,
  readLimitName,
  sendLimitName,
} from './client.js';
import { handleRateLimitRequest, RATE_LIMIT_ORIGIN, RateLimitState } from './durable-object.js';

describe('TokenBucket (D-49)', () => {
  it('envio: rajada de 20 a partir do balde cheio; a 21ª é recusada com Retry-After 1', () => {
    const bucket = new TokenBucket(SEND_POLICY, 0);
    const decisions = Array.from({ length: 21 }, () => bucket.consume(0));
    expect(decisions.slice(0, 20).every((d) => d.allowed)).toBe(true);
    expect(decisions[0]).toEqual({ allowed: true, limit: 20, remaining: 19, reset: 1 });
    expect(decisions[19]).toEqual({ allowed: true, limit: 20, remaining: 0, reset: 2 });
    expect(decisions[20]).toEqual({
      allowed: false,
      limit: 20,
      remaining: 0,
      reset: 2,
      retryAfter: 1,
    });
  });

  it('sustentado: 10 por segundo depois de esvaziar o balde', () => {
    const bucket = new TokenBucket(SEND_POLICY, 0);
    for (let i = 0; i < 20; i++) bucket.consume(0);
    // 100 ms repõem uma ficha.
    expect(bucket.consume(50).allowed).toBe(false);
    expect(bucket.consume(100).allowed).toBe(true);
    expect(bucket.consume(100).allowed).toBe(false);
    // Em 1 s, exatamente 10 passam (uma a cada 100 ms, sem erro de ponto flutuante).
    let allowed = 0;
    for (let t = 110; t <= 1100; t += 10) if (bucket.consume(t).allowed) allowed++;
    expect(allowed).toBe(10);
  });

  it('reabastece até o teto, nunca além', () => {
    const bucket = new TokenBucket(SEND_POLICY, 0);
    bucket.consume(0);
    expect(bucket.consume(60_000)).toEqual({ allowed: true, limit: 20, remaining: 19, reset: 1 });
  });

  it('leitura: 50 por segundo; a 51ª é recusada', () => {
    const bucket = new TokenBucket(READ_POLICY, 0);
    const allowed = Array.from({ length: 51 }, () => bucket.consume(0).allowed);
    expect(allowed.filter(Boolean)).toHaveLength(50);
    expect(allowed[50]).toBe(false);
  });

  it('custo: gasta várias fichas de uma vez, ou nenhuma se não houver todas', () => {
    const bucket = new TokenBucket(SEND_POLICY, 0);
    expect(bucket.consume(0, 15)).toMatchObject({ allowed: true, remaining: 5 });
    expect(bucket.consume(0, 6)).toMatchObject({ allowed: false, remaining: 5, retryAfter: 1 });
    expect(bucket.consume(0, 5)).toMatchObject({ allowed: true, remaining: 0 });
    expect(() => bucket.consume(0, 21)).toThrow(RangeError);
    expect(() => bucket.consume(0, 0)).toThrow(RangeError);
  });

  it('relógio que volta não cria fichas', () => {
    const bucket = new TokenBucket(SEND_POLICY, 1_000);
    for (let i = 0; i < 20; i++) bucket.consume(1_000);
    expect(bucket.consume(0).allowed).toBe(false);
  });
});

describe('Durable Object RateLimiter: estado e protocolo', () => {
  /** `DurableObjectNamespace` falso: um estado por nome, todos no mesmo relógio. */
  function fakeNamespace(now: () => number) {
    const objects = new Map<string, RateLimitState>();
    const namespace: RateLimitNamespace = {
      idFromName: (name) => name,
      get: (id: never) => {
        const name = id as unknown as string;
        let state = objects.get(name);
        if (!state) {
          state = new RateLimitState(now);
          objects.set(name, state);
        }
        const current = state;
        return { fetch: (request: Request) => handleRateLimitRequest(current, request) };
      },
    };
    return { namespace, objects };
  }

  it('baldes separados por instância e por tenant (regra 3)', async () => {
    const { namespace, objects } = fakeNamespace(() => 0);
    const client = new RateLimitClient(namespace);
    const tenant = crypto.randomUUID();
    const a = sendLimitName({ tenantId: tenant, instanceId: 'i-1' });
    const b = sendLimitName({ tenantId: tenant, instanceId: 'i-2' });
    const other = sendLimitName({ tenantId: crypto.randomUUID(), instanceId: 'i-1' });
    for (let i = 0; i < 20; i++) await client.consume(a, SEND_POLICY);
    expect((await client.consume(a, SEND_POLICY)).allowed).toBe(false);
    expect(await client.consume(b, SEND_POLICY)).toMatchObject({ allowed: true, remaining: 19 });
    expect(await client.consume(other, SEND_POLICY)).toMatchObject({ allowed: true });
    expect(new Set(objects.keys()).size).toBe(3);
    expect(readLimitName({ tenantId: tenant, keyId: 'k' })).not.toBe(
      sendLimitName({ tenantId: tenant, instanceId: 'k' }),
    );
  });

  it('a recusa volta com retryAfter; política nova recomeça o balde', async () => {
    const { namespace } = fakeNamespace(() => 0);
    const client = new RateLimitClient(namespace);
    for (let i = 0; i < 20; i++) await client.consume('x', SEND_POLICY);
    expect(await client.consume('x', SEND_POLICY)).toEqual({
      allowed: false,
      limit: 20,
      remaining: 0,
      reset: 2,
      retryAfter: 1,
    });
    expect(await client.consume('x', { rate: 5, burst: 5 })).toMatchObject({
      allowed: true,
      limit: 5,
      remaining: 4,
    });
  });

  it('o DO recusa chamadas fora do protocolo', async () => {
    const state = new RateLimitState(() => 0);
    const wrongPath = await handleRateLimitRequest(state, new Request(`${RATE_LIMIT_ORIGIN}/x`));
    expect(wrongPath.status).toBe(404);
    const badPolicy = await handleRateLimitRequest(
      state,
      new Request(`${RATE_LIMIT_ORIGIN}/consume`, {
        method: 'POST',
        body: JSON.stringify({ policy: { rate: 0, burst: 20 } }),
      }),
    );
    expect(badPolicy.status).toBe(400);
  });

  it('o cliente lança se o DO não responder 200', async () => {
    const client = new RateLimitClient({
      idFromName: (name) => name,
      get: () => ({ fetch: async () => new Response(null, { status: 500 }) }),
    });
    await expect(client.consume('x', SEND_POLICY)).rejects.toThrow('ratelimit');
  });
});
