// E2E dos webhooks no Worker local (workerd via `wrangler dev`): Durable Object do sandbox,
// Queue `zapet-webhook-deliveries` (produtor e consumidor do wrangler.jsonc), Hyperdrive
// apontando para o Postgres local (PGlite) e um receptor HTTP de teste na máquina. Prova o
// "Pronto quando" da F2-10 no runtime da Cloudflare: o evento do sandbox chega assinado; com o
// receptor fora, a falha é gravada e a nova tentativa fica agendada com o backoff. As 8
// tentativas e a pausa (que levariam ~21 h de relógio) estão em `delivery.test.ts`.
import { createHmac } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';
import type { WebhookEvent } from '@zapet/contracts';
import { createDb, type Db } from '@zapet/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Unstable_DevWorker, unstable_dev } from 'wrangler';
import { type LocalDatabase, startLocalDatabase } from '../auth/testing/harness.js';
import { sandboxPhone } from '../instances/store.js';
import type { SandboxTarget } from '../sandbox/engine.js';
import { schema } from '../test/openapi.js';
import { e2ePersistDir } from '../testing/e2e-persist.js';
import { RETRY_DELAYS_SECONDS } from './queue.js';
import { createEndpoint } from './store.js';

const ROOT = fileURLToPath(new URL('../../', import.meta.url).href);
const SECRETS_KEY = `${crypto.randomUUID()}${crypto.randomUUID()}`;
const validateEvent = schema('WebhookEvent');

interface Hit {
  readonly path: string;
  readonly signature: string;
  readonly body: string;
}

describe('E2E no Worker local: webhook do sandbox pela Queue (F2-10)', () => {
  let local: LocalDatabase;
  let db: Db;
  let worker: Unstable_DevWorker;
  let server: Server;
  let base: string;
  let target: SandboxTarget;
  let secret: string;
  const hits: Hit[] = [];
  let down = false;

  async function waitFor<T>(probe: () => Promise<T | undefined>, ms = 30_000): Promise<T> {
    const deadline = Date.now() + ms;
    while (Date.now() < deadline) {
      const value = await probe();
      if (value !== undefined) return value;
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    throw new Error('tempo esgotado esperando a entrega');
  }

  async function inbound(text: string): Promise<string> {
    const response = await fetch(`${base}/__e2e/inbound`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ target, text }),
    });
    expect(response.status).toBe(200);
    return ((await response.json()) as { eventId: string }).eventId;
  }

  beforeAll(async () => {
    server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        hits.push({
          path: req.url ?? '',
          signature: String(req.headers['zapet-signature'] ?? ''),
          body: Buffer.concat(chunks).toString('utf8'),
        });
        res.writeHead(down ? 503 : 200, { 'Content-Type': 'text/plain' });
        res.end(down ? 'fora do ar' : 'ok');
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;

    local = await startLocalDatabase();
    db = createDb({ connectionString: local.url, max: 1 });
    process.env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE = local.url;

    const tenantId = crypto.randomUUID();
    const instanceId = crypto.randomUUID();
    const projectId = await db.withTenant(tenantId, async (tx) => {
      await tx.query('INSERT INTO tenants (id, name) VALUES ($1, $2)', [tenantId, 'Ana']);
      const [project] = await tx.query<{ id: string }>(
        `INSERT INTO projects (tenant_id, name, is_default) VALUES ($1, 'Padrão', true)
         RETURNING id`,
        [tenantId],
      );
      await tx.query(
        `INSERT INTO instances (id, tenant_id, project_id, mode, name, status)
         VALUES ($1, $2, $3, 'test', 'Loja', 'connected')`,
        [instanceId, tenantId, project?.id],
      );
      return String(project?.id);
    });
    target = { tenantId, projectId, instanceId, phone: sandboxPhone(instanceId) };
    const created = await createEndpoint(db, tenantId, SECRETS_KEY, {
      mode: 'test',
      url: 'https://receptor.exemplo.com.br/zapet',
    });
    secret = created.secret;

    worker = await unstable_dev(`${ROOT}src/webhooks/testing/e2e-worker.ts`, {
      config: `${ROOT}wrangler.jsonc`,
      local: true,
      persistTo: e2ePersistDir(),
      ip: '127.0.0.1',
      logLevel: 'error',
      vars: {
        WEBHOOK_SECRETS_KEY: SECRETS_KEY,
        E2E_RECEIVER_ORIGIN: `http://127.0.0.1:${port}`,
      },
      experimental: { disableExperimentalWarning: true },
    });
    base = `http://${worker.address}:${worker.port}`;
  }, 120_000);

  afterAll(async () => {
    await worker?.stop();
    await new Promise((resolve) => server?.close(resolve));
    await db?.end();
    await local?.stop();
  });

  it('o evento do sandbox chega no receptor com assinatura válida', {
    timeout: 60_000,
  }, async () => {
    const eventId = await inbound('Oi, vocês abrem sábado?');
    const hit = await waitFor(async () =>
      hits.find((h) => (JSON.parse(h.body) as WebhookEvent).id === eventId),
    );
    expect(hit.path).toBe('/zapet');
    const event = JSON.parse(hit.body) as WebhookEvent;
    expect(validateEvent(event), JSON.stringify(validateEvent.errors)).toBe(true);
    expect(event).toMatchObject({ type: 'message.received', livemode: false, from_me: false });

    const match = /^t=(\d+),v1=([0-9a-f]{64})$/.exec(hit.signature);
    expect(match).not.toBeNull();
    const t = Number(match?.[1]);
    expect(Math.abs(Date.now() / 1000 - t)).toBeLessThan(60);
    expect(match?.[2]).toBe(createHmac('sha256', secret).update(`${t}.${hit.body}`).digest('hex'));

    // As três releituras do sandbox não duplicam a entrega.
    await new Promise((resolve) => setTimeout(resolve, 6_000));
    expect(hits.filter((h) => (JSON.parse(h.body) as WebhookEvent).id === eventId)).toHaveLength(1);
  });

  it('receptor fora: a falha fica gravada e a nova tentativa entra na fila com o backoff', {
    timeout: 60_000,
  }, async () => {
    down = true;
    const eventId = await inbound('Tem horário amanhã?');
    const row = await waitFor(async () => {
      const [r] = await db.withTenant(target.tenantId, (tx) =>
        tx.query<{
          status: string;
          attempts: number;
          last_status_code: number | null;
          last_error: string | null;
          wait_seconds: number;
        }>(
          `SELECT status, attempts, last_status_code, last_error,
                  extract(epoch FROM next_attempt_at - last_attempt_at)::int AS wait_seconds
             FROM webhook_deliveries WHERE tenant_id = $1 AND event_id = $2`,
          [target.tenantId, eventId],
        ),
      );
      return r && r.attempts >= 1 && r.status === 'pending' ? r : undefined;
    });
    expect(row).toMatchObject({
      status: 'pending',
      attempts: 1,
      last_status_code: 503,
      last_error: 'http_status',
    });
    expect(row.wait_seconds).toBe(RETRY_DELAYS_SECONDS[0]);
    expect(hits.some((h) => (JSON.parse(h.body) as WebhookEvent).id === eventId)).toBe(true);
  });
});
