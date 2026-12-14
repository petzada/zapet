// "Pronto quando" da F2-09: no Worker local (workerd via `wrangler dev`), com o binding
// `RATE_LIMIT` do wrangler.jsonc e o Durable Object de verdade, a rajada estoura no número certo:
// 20 envios passam, o 21º é recusado com Retry-After 1; leitura estoura no 51º.
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Unstable_DevWorker, unstable_dev } from 'wrangler';
import { e2ePersistDir } from '../testing/e2e-persist.js';
import type { RateLimitDecision } from './bucket.js';
import { readLimitName, sendLimitName } from './client.js';
import type { SendOutcome } from './testing/e2e-worker.js';

const ROOT = fileURLToPath(new URL('../../', import.meta.url).href);

describe('E2E no Worker local: rate limit em Durable Object (F2-09)', () => {
  let worker: Unstable_DevWorker;
  let base: string;

  async function burst(name: string, count: number, kind?: 'read'): Promise<RateLimitDecision[]> {
    const response = await fetch(`${base}/__ratelimit/burst`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, count, ...(kind && { kind }) }),
    });
    expect(response.status).toBe(200);
    return (await response.json()) as RateLimitDecision[];
  }

  beforeAll(async () => {
    // O wrangler.jsonc declara o Hyperdrive; este teste não usa banco.
    process.env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE ??=
      'postgres://ratelimit:ratelimit@127.0.0.1:5432/ratelimit';
    worker = await unstable_dev(`${ROOT}src/ratelimit/testing/e2e-worker.ts`, {
      config: `${ROOT}wrangler.jsonc`,
      local: true,
      persistTo: e2ePersistDir(),
      ip: '127.0.0.1',
      logLevel: 'error',
      experimental: { disableExperimentalWarning: true },
    });
    base = `http://${worker.address}:${worker.port}`;
  }, 120_000);

  afterAll(async () => {
    await worker?.stop();
  });

  it('envio: 20 passam, o 21º é recusado; outra instância segue livre; o balde volta', {
    timeout: 60_000,
  }, async () => {
    const tenantId = crypto.randomUUID();
    const instance = sendLimitName({ tenantId, instanceId: crypto.randomUUID() });
    const decisions = await burst(instance, 25);
    const allowed = decisions.filter((d) => d.allowed);
    expect(allowed).toHaveLength(20);
    // Cada ficha gasta uma vez: o DO atende uma requisição por vez.
    expect(allowed.map((d) => d.remaining).sort((a, b) => a - b)).toEqual(
      Array.from({ length: 20 }, (_, i) => i),
    );
    const refused = decisions.filter((d) => !d.allowed);
    expect(refused).toHaveLength(5);
    for (const d of refused) {
      expect(d).toMatchObject({ limit: 20, remaining: 0, retryAfter: 1 });
    }

    const other = await burst(sendLimitName({ tenantId, instanceId: crypto.randomUUID() }), 1);
    expect(other[0]).toMatchObject({ allowed: true, remaining: 19 });

    // O balde volta com o tempo: 1 s parado repõe ao menos 10 fichas. O ritmo exato (10/s) é
    // provado com relógio controlado em http.test.ts; aqui o relógio é o do runtime.
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    const again = (await burst(instance, 20)).filter((d) => d.allowed).length;
    expect(again).toBeGreaterThanOrEqual(10);
  });

  it('rota de envio: 20 envios juntos passam, o 21º é 429 rate_limited com Retry-After', {
    timeout: 60_000,
  }, async () => {
    const response = await fetch(`${base}/__ratelimit/send-burst`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ count: 21 }),
    });
    expect(response.status).toBe(200);
    const outcomes = (await response.json()) as SendOutcome[];
    const sent = outcomes.filter((o) => o.status === 201 || o.status === 202);
    expect(sent).toHaveLength(20);
    for (const o of sent) expect(o.limit).toBe('20');
    expect(sent.map((o) => Number(o.remaining)).sort((a, b) => a - b)).toEqual(
      Array.from({ length: 20 }, (_, i) => i),
    );
    expect(outcomes.filter((o) => o.status === 429)).toEqual([
      { status: 429, code: 'rate_limited', retryAfter: '1', limit: '20', remaining: '0' },
    ]);
  });

  it('leitura: 50 por key passam, a 51ª é recusada', { timeout: 60_000 }, async () => {
    const name = readLimitName({ tenantId: crypto.randomUUID(), keyId: crypto.randomUUID() });
    const decisions = await burst(name, 51, 'read');
    expect(decisions.filter((d) => d.allowed)).toHaveLength(50);
    expect(decisions.filter((d) => !d.allowed)).toEqual([
      expect.objectContaining({ limit: 50, remaining: 0, retryAfter: 1 }),
    ]);
  });
});
