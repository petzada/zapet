// E2E da idempotência no Worker local (workerd via `wrangler dev`), com o binding `IDEMPOTENCY`
// do wrangler.jsonc: o Durable Object de verdade e o storage SQLite. Prova reserva, repetição,
// corpo diferente, liberação depois de erro e isolamento por tenant (D-47, D-93.4).
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Unstable_DevWorker, unstable_dev } from 'wrangler';
import { e2ePersistDir } from '../testing/e2e-persist.js';

const ROOT = fileURLToPath(new URL('../../', import.meta.url).href);

describe('E2E no Worker local: idempotência em Durable Object (F2-08)', () => {
  let worker: Unstable_DevWorker;
  let base: string;

  async function call(op: string, body: Record<string, unknown>) {
    const response = await fetch(`${base}/__idem/${op}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    expect(response.status).toBe(200);
    return (await response.json()) as Record<string, unknown>;
  }

  beforeAll(async () => {
    // O wrangler.jsonc declara o Hyperdrive; este teste não usa banco.
    process.env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE ??=
      'postgres://idem:idem@127.0.0.1:5432/idem';
    worker = await unstable_dev(`${ROOT}src/messages/testing/e2e-worker.ts`, {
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

  it('reserva, repete, recusa outro corpo, libera e isola por tenant', {
    timeout: 60_000,
  }, async () => {
    const a = crypto.randomUUID();
    const b = crypto.randomUUID();
    const begin = (tenantId: string, fp: string) =>
      call('begin', { tenantId, slot: 'key:abc', fp, leaseMs: 30_000 });

    const first = await begin(a, 'f1');
    expect(first.outcome).toBe('proceed');
    expect((await begin(a, 'f1')).outcome).toBe('pending');
    await call('complete', {
      tenantId: a,
      slot: 'key:abc',
      token: first.token,
      status: 202,
      body: { id: 'msg_1' },
      ttlMs: 86_400_000,
      ttlFrom: 'completion',
    });
    expect(await begin(a, 'f1')).toEqual({ outcome: 'replay', status: 202, body: { id: 'msg_1' } });
    expect((await begin(a, 'f2')).outcome).toBe('mismatch');

    // Outro tenant, mesma key: outro DO, vaga livre.
    const other = await begin(b, 'f9');
    expect(other.outcome).toBe('proceed');
    await call('release', { tenantId: b, slot: 'key:abc', token: other.token });
    expect((await begin(b, 'f8')).outcome).toBe('proceed');
  });
});
