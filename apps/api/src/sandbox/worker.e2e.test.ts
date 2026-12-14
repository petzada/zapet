// E2E do sandbox no Worker local (workerd via `wrangler dev`), com o binding `SANDBOX` do
// wrangler.jsonc: o Durable Object de verdade, storage SQLite e alarme do runtime. Prova os
// quatro números mágicos (D-93.10) e os eventos com o relógio real.
import { fileURLToPath } from 'node:url';
import type { WebhookEvent } from '@zapet/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Unstable_DevWorker, unstable_dev } from 'wrangler';
import { schema } from '../test/openapi.js';
import { e2ePersistDir } from '../testing/e2e-persist.js';
import { READ_AFTER_MS, type SandboxTarget } from './engine.js';

const ROOT = fileURLToPath(new URL('../../', import.meta.url).href);
const validateEvent = schema('WebhookEvent');

describe('E2E no Worker local: sandbox em Durable Object (F2-06)', () => {
  let worker: Unstable_DevWorker;
  let base: string;
  const target: SandboxTarget = {
    tenantId: crypto.randomUUID(),
    projectId: crypto.randomUUID(),
    instanceId: crypto.randomUUID(),
    phone: '+5511900004321',
  };

  async function call(op: string, body: Record<string, unknown> = {}): Promise<Response> {
    return fetch(`${base}/__sandbox/${op}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ target, ...body }),
    });
  }

  function send(to: string): Promise<Response> {
    return call('send', {
      send: { message: { to: { phone: to }, content: { type: 'text', text: 'oi' } } },
    });
  }

  async function events(of: SandboxTarget = target): Promise<WebhookEvent[]> {
    const response = await fetch(`${base}/__sandbox/events`, {
      method: 'POST',
      body: JSON.stringify({ target: of }),
    });
    return (await response.json()) as WebhookEvent[];
  }

  beforeAll(async () => {
    // O wrangler.jsonc declara o Hyperdrive; este teste não usa banco.
    process.env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE ??=
      'postgres://sandbox:sandbox@127.0.0.1:5432/sandbox';
    worker = await unstable_dev(`${ROOT}src/sandbox/testing/e2e-worker.ts`, {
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

  it('conecta na hora, aplica os números mágicos e gera os eventos', {
    timeout: 60_000,
  }, async () => {
    const connected = await call('connect');
    expect(await connected.json()).toEqual({ status: 'connected', phone: target.phone });

    const noWhatsapp = await send('+5511999990400');
    expect(noWhatsapp.status).toBe(422);
    expect(noWhatsapp.headers.get('Content-Type')).toBe('application/problem+json');
    expect(await noWhatsapp.json()).toMatchObject({ code: 'invalid_phone' });

    const disconnected = await send('+5511999990409');
    expect(disconnected.status).toBe(409);
    expect(await disconnected.json()).toMatchObject({ code: 'instance_disconnected' });

    const limited = await send('+5511999990429');
    expect(limited.status).toBe(429);
    expect(limited.headers.get('Retry-After')).toBe('1');
    expect(await limited.json()).toMatchObject({ code: 'rate_limited', retry_after: 1 });

    const queued = await send('+5511999990500');
    expect(queued.status).toBe(200);
    const failing = (await queued.json()) as { messageId: string; status: string };
    expect(failing.status).toBe('queued');

    const ok = await send('+5511988887777');
    const sent = (await ok.json()) as { messageId: string; status: string };
    expect(sent.status).toBe('sent');

    const inbound = await call('inbound', {
      inbound: { from: '+5511988887777', text: 'Pode ser às 15h?' },
    });
    expect(inbound.status).toBe(200);

    // O alarme do DO entrega message.failed, delivered e read com o relógio real.
    const deadline = Date.now() + READ_AFTER_MS + 10_000;
    let all: WebhookEvent[] = [];
    while (Date.now() < deadline) {
      all = await events();
      if (all.some((e) => e.type === 'message.status' && e.data.status === 'read')) break;
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    for (const event of all) expect(validateEvent(event)).toBe(true);
    const summary = all.map((e) => [e.type, e.data.message_id ?? null, e.data.status ?? null]);
    expect(summary).toEqual(
      expect.arrayContaining([
        ['instance.connected', null, null],
        ['message.sent', sent.messageId, 'sent'],
        ['message.status', sent.messageId, 'delivered'],
        ['message.status', sent.messageId, 'read'],
        ['message.failed', failing.messageId, 'failed'],
        ['message.received', null, null],
      ]),
    );
    expect(all).toHaveLength(6);
    // Os envios recusados (0400, 0409, 0429) não geram evento.
    expect(summary.filter(([type]) => type === 'message.sent')).toHaveLength(1);

    // Outro tenant com o mesmo id de instância cai em outro DO e não vê nada.
    expect(await events({ ...target, tenantId: crypto.randomUUID() })).toEqual([]);
  });
});
