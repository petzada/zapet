// "Pronto quando" da F2-10, no Node: evento do sandbox (F2-06) chega num receptor de teste com
// assinatura válida; receptor fora → 8 tentativas com backoff e pausa do endpoint. Banco local
// (PGlite) com as migrations de verdade, o `SandboxEngine` do DO com storage em memória, a fila
// em memória e o receptor como `fetch` falso. A assinatura é conferida com o HMAC do Node, não
// com o código que assina.
import { createHmac } from 'node:crypto';
import type { WebhookEvent } from '@zapet/contracts';
import { createDb, type Db } from '@zapet/db';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { type LocalDatabase, startLocalDatabase } from '../auth/testing/harness.js';
import { fromPublicId, toPublicId } from '../ids.js';
import { sandboxPhone } from '../instances/store.js';
import type { LogEntry } from '../log.js';
import { SandboxClient, type SandboxNamespace } from '../sandbox/client.js';
import { MemorySandboxStorage, SandboxEngine, type SandboxTarget } from '../sandbox/engine.js';
import { handleSandboxRequest } from '../sandbox/protocol.js';
import { schema } from '../test/openapi.js';
import { processWebhookMessages, type QueueMessageLike } from './consumer.js';
import {
  MAX_ATTEMPTS,
  RETRY_DELAYS_SECONDS,
  requestSandboxPump,
  SANDBOX_PUMP_DELAYS_SECONDS,
  type WebhookQueue,
  type WebhookQueueMessage,
} from './queue.js';
import { createEndpoint, getEndpoint, updateEndpoint } from './store.js';

const SECRETS_KEY = `${crypto.randomUUID()}${crypto.randomUUID()}`;
const RECEIVER = 'https://receptor.exemplo.com.br/zapet';
const validateEvent = schema('WebhookEvent');

/** Fila em memória com o que foi enviado e o atraso pedido. */
class MemoryQueue implements WebhookQueue {
  readonly pending: { body: WebhookQueueMessage; delaySeconds: number }[] = [];
  readonly history: { body: WebhookQueueMessage; delaySeconds: number }[] = [];
  async send(body: WebhookQueueMessage, options?: { delaySeconds?: number }) {
    const item = { body: structuredClone(body), delaySeconds: options?.delaySeconds ?? 0 };
    this.pending.push(item);
    this.history.push(item);
  }
  async sendBatch(messages: Iterable<{ body: WebhookQueueMessage; delaySeconds?: number }>) {
    for (const m of messages) await this.send(m.body, { delaySeconds: m.delaySeconds ?? 0 });
  }
}

type ReceiverMode = 'ok' | 'down' | 'timeout' | 'nul';

interface Received {
  readonly url: string;
  readonly headers: Headers;
  readonly body: string;
  readonly redirect: RequestInit['redirect'];
}

/** Receptor de teste: grava cada POST e responde conforme o modo. */
function receiver() {
  const calls: Received[] = [];
  let mode: ReceiverMode = 'ok';
  const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({
      url: String(input),
      headers: new Headers(init?.headers),
      body: String(init?.body),
      redirect: init?.redirect,
    });
    if (mode === 'timeout') throw new DOMException('timed out', 'TimeoutError');
    if (mode === 'down') return new Response('Service Unavailable', { status: 503 });
    if (mode === 'nul') return new Response(`ok${String.fromCharCode(0)}fim`, { status: 200 });
    return new Response('{"received":true}', { status: 200 });
  }) as typeof globalThis.fetch;
  return {
    calls,
    fetch,
    set: (next: ReceiverMode) => {
      mode = next;
    },
  };
}

/** `DurableObjectNamespace` falso: um `SandboxEngine` por nome de DO, com o relógio real. */
function fakeSandboxNamespace(): SandboxNamespace {
  const engines = new Map<string, SandboxEngine>();
  return {
    idFromName: (name: string) => name,
    get: (id: never) => {
      const name = id as unknown as string;
      let engine = engines.get(name);
      if (!engine) {
        engine = new SandboxEngine(new MemorySandboxStorage());
        engines.set(name, engine);
      }
      const current = engine;
      return { fetch: (request: Request) => handleSandboxRequest(current, request) };
    },
  };
}

interface Tenant {
  tenantId: string;
  projectId: string;
  instanceId: string;
  target: SandboxTarget;
}

describe('Webhooks de saída: sandbox → fila → receptor (F2-10)', () => {
  let local: LocalDatabase;
  let db: Db;
  let queue: MemoryQueue;
  let rx: ReturnType<typeof receiver>;
  let logs: LogEntry[];
  const sandbox = new SandboxClient(fakeSandboxNamespace());
  let ana: Tenant;
  let bia: Tenant;

  const deps = () => ({
    db,
    queue,
    secretsKey: SECRETS_KEY,
    logger: (entry: LogEntry) => logs.push(entry),
    sandbox,
    fetch: rx.fetch,
  });

  /** Processa a fila até esvaziar, ignorando o atraso (o atraso pedido fica em `history`). */
  async function drain(): Promise<void> {
    for (let guard = 0; queue.pending.length > 0 && guard < 500; guard++) {
      const item = queue.pending.shift();
      if (!item) break;
      const message: QueueMessageLike = {
        body: item.body,
        attempts: 1,
        ack: () => {},
        retry: () => {
          throw new Error('mensagem devolvida à fila sem motivo');
        },
      };
      await processWebhookMessages(deps(), [message]);
    }
  }

  async function makeTenant(name: string): Promise<Tenant> {
    const tenantId = crypto.randomUUID();
    const instanceId = crypto.randomUUID();
    const projectId = await db.withTenant(tenantId, async (tx) => {
      await tx.query('INSERT INTO tenants (id, name) VALUES ($1, $2)', [tenantId, name]);
      const [project] = await tx.query<{ id: string }>(
        `INSERT INTO projects (tenant_id, name, is_default) VALUES ($1, 'Padrão', true)
         RETURNING id`,
        [tenantId],
      );
      const projectId = String(project?.id);
      await tx.query(
        `INSERT INTO instances (id, tenant_id, project_id, mode, name, status)
         VALUES ($1, $2, $3, 'test', 'Loja', 'connected')`,
        [instanceId, tenantId, projectId],
      );
      return projectId;
    });
    return {
      tenantId,
      projectId,
      instanceId,
      target: { tenantId, projectId, instanceId, phone: sandboxPhone(instanceId) },
    };
  }

  async function deliveries(tenant: Tenant) {
    return db.withTenant(tenant.tenantId, (tx) =>
      tx.query<{
        event_id: string;
        event_type: string;
        status: string;
        attempts: number;
        last_status_code: number | null;
        last_error: string | null;
        last_response_body: string | null;
      }>(
        `SELECT event_id, event_type, status, attempts, last_status_code, last_error,
                last_response_body
           FROM webhook_deliveries WHERE tenant_id = $1
          ORDER BY event_created_at, event_type, event_id`,
        [tenant.tenantId],
      ),
    );
  }

  async function funnelSteps(tenant: Tenant) {
    return db.withTenant(tenant.tenantId, (tx) =>
      tx.query<{ step: string; project_id: string | null }>(
        `SELECT step, project_id FROM funnel_events
          WHERE tenant_id = $1 AND step = 'first_webhook'`,
        [tenant.tenantId],
      ),
    );
  }

  /** Simula uma mensagem recebida e pede a releitura do sandbox, como a rota fará. */
  async function inbound(tenant: Tenant, text: string): Promise<string> {
    const result = await sandbox.simulateInbound(tenant.target, {
      from: '+5511988887777',
      text,
    });
    await requestSandboxPump(queue, tenant.tenantId, tenant.instanceId);
    return result.eventId;
  }

  beforeAll(async () => {
    local = await startLocalDatabase();
    db = createDb({ connectionString: local.url, max: 1 });
    ana = await makeTenant('Ana');
    bia = await makeTenant('Bia');
  }, 60_000);

  afterAll(async () => {
    await db?.end();
    await local?.stop();
  });

  beforeEach(() => {
    queue = new MemoryQueue();
    rx = receiver();
    logs = [];
  });

  let secret: string;
  let endpointId: string;

  it('evento do sandbox chega no receptor com assinatura válida, uma vez por evento', async () => {
    const created = await createEndpoint(db, ana.tenantId, SECRETS_KEY, {
      mode: 'test',
      url: RECEIVER,
    });
    secret = created.secret;
    endpointId = created.endpoint.id;
    // Um webhook de produção no mesmo projeto não recebe eventos do sandbox.
    await createEndpoint(db, ana.tenantId, SECRETS_KEY, {
      mode: 'live',
      url: 'https://producao.exemplo.com.br/zapet',
    });

    const eventId = await inbound(ana, 'Oi, vocês abrem sábado?');
    expect(queue.pending.map((m) => [m.body.kind, m.delaySeconds])).toEqual(
      SANDBOX_PUMP_DELAYS_SECONDS.map((d) => ['pump', d]),
    );
    await drain();

    // instance.connected (primeiro toque no sandbox) e message.received; as três releituras
    // não duplicam nada.
    expect(rx.calls).toHaveLength(2);
    expect(rx.calls.every((c) => c.url === RECEIVER)).toBe(true);
    const events = rx.calls.map((c) => JSON.parse(c.body) as WebhookEvent);
    expect(events.map((e) => e.type)).toEqual(['instance.connected', 'message.received']);
    const received = events[1];
    expect(received?.id).toBe(eventId);
    expect(received).toMatchObject({
      livemode: false,
      project_id: toPublicId('proj', ana.projectId),
      instance_id: toPublicId('inst', ana.instanceId),
      from_me: false,
      source: 'phone',
      redelivered: false,
    });

    for (const call of rx.calls) {
      expect(validateEvent(JSON.parse(call.body)), JSON.stringify(validateEvent.errors)).toBe(true);
      expect(call.headers.get('Content-Type')).toBe('application/json');
      expect(call.headers.get('User-Agent')).toMatch(/^Zapet-Webhooks\//);
      expect(call.redirect).toBe('manual');
      // Verificação independente: HMAC-SHA256 do Node sobre "<t>.<corpo cru>".
      const header = call.headers.get('Zapet-Signature') ?? '';
      const match = /^t=(\d+),v1=([0-9a-f]{64})$/.exec(header);
      expect(match).not.toBeNull();
      const t = Number(match?.[1]);
      expect(Math.abs(Date.now() / 1000 - t)).toBeLessThan(60);
      const expected = createHmac('sha256', secret).update(`${t}.${call.body}`).digest('hex');
      expect(match?.[2]).toBe(expected);
    }

    const rows = await deliveries(ana);
    expect(rows.map((r) => [r.event_type, r.status, r.attempts, r.last_status_code])).toEqual([
      ['instance.connected', 'succeeded', 1, 200],
      ['message.received', 'succeeded', 1, 200],
    ]);
    expect(rows[1]?.last_response_body).toBe('{"received":true}');
    const endpoint = await getEndpoint(db, ana.tenantId, endpointId);
    expect(endpoint.lastSuccessAt).not.toBeNull();
    // Funil (F2-13): o 1º 2xx marca `first_webhook`, uma vez, no projeto do endpoint.
    expect(await funnelSteps(ana)).toEqual([
      { step: 'first_webhook', project_id: ana.projectId },
    ]);
    expect(await funnelSteps(bia)).toEqual([]);

    // Releitura repetida depois de entregue: nada novo.
    await requestSandboxPump(queue, ana.tenantId, ana.instanceId);
    await drain();
    expect(rx.calls).toHaveLength(2);
  });

  it('mensagem repetida da fila (at-least-once) não entrega de novo', async () => {
    const before = await deliveries(ana);
    const [row] = await db.withTenant(ana.tenantId, (tx) =>
      tx.query<{ id: string; event_created_at: Date }>(
        `SELECT id, event_created_at FROM webhook_deliveries
          WHERE tenant_id = $1 AND event_type = 'message.received'`,
        [ana.tenantId],
      ),
    );
    await queue.send({
      v: 1,
      kind: 'deliver',
      tenant_id: ana.tenantId,
      delivery_id: String(row?.id),
      event_created_at: new Date(row?.event_created_at ?? 0).toISOString(),
      attempt: 0,
    });
    await drain();
    expect(rx.calls).toHaveLength(0);
    expect(await deliveries(ana)).toEqual(before);
  });

  it('receptor fora: 8 tentativas com backoff, depois o endpoint pausa e guarda os próximos', async () => {
    rx.set('down');
    await inbound(ana, 'Tem horário amanhã?');
    await drain();

    expect(rx.calls).toHaveLength(MAX_ATTEMPTS);
    const signatures = new Set(rx.calls.map((c) => c.headers.get('Zapet-Signature')));
    expect(rx.calls.every((c) => c.body === rx.calls[0]?.body)).toBe(true);
    expect(signatures.size).toBeGreaterThan(0);
    // Atrasos pedidos à fila entre as tentativas: o backoff da D-24, ~21 h no total (< 24 h).
    const retries = queue.history
      .filter((m) => m.body.kind === 'deliver' && m.body.attempt > 0)
      .map((m) => m.delaySeconds);
    expect(retries).toEqual([...RETRY_DELAYS_SECONDS]);
    expect(retries.reduce((a, b) => a + b, 0)).toBeLessThan(24 * 3600);

    const failed = (await deliveries(ana)).find(
      (r) => r.event_type === 'message.received' && r.status !== 'succeeded',
    );
    expect(failed).toMatchObject({
      status: 'failed',
      attempts: MAX_ATTEMPTS,
      last_status_code: 503,
      last_error: 'http_status',
      last_response_body: 'Service Unavailable',
    });
    const paused = await getEndpoint(db, ana.tenantId, endpointId);
    expect(paused).toMatchObject({ status: 'paused', pauseReason: 'failing' });
    expect(paused.pausedAt).not.toBeNull();
    expect(logs.map((l) => l.event)).toEqual(['webhook_endpoint_paused']);

    // Pausado: o próximo evento fica guardado (backlog, D-93.9) e não sai.
    rx.calls.length = 0;
    await inbound(ana, 'Alguém aí?');
    await drain();
    expect(rx.calls).toHaveLength(0);
    const held = (await deliveries(ana)).filter((r) => r.status === 'paused');
    expect(held).toHaveLength(1);
    expect(held[0]?.attempts).toBe(0);

    // Logs só com metadados: nada de texto da mensagem, telefone, URL ou segredo.
    const dump = JSON.stringify(logs);
    for (const leak of ['Tem horário', '5511988887777', 'receptor.exemplo', secret]) {
      expect(dump).not.toContain(leak);
    }
  });

  it('reativado, volta a entregar; timeout de 8 s conta como falha com motivo', async () => {
    await updateEndpoint(db, ana.tenantId, endpointId, { status: 'active' });
    await inbound(ana, 'Voltei');
    await drain();
    expect(rx.calls).toHaveLength(1);

    rx.calls.length = 0;
    rx.set('timeout');
    await inbound(ana, 'Demorou');
    const [first] = queue.pending.splice(0, 1);
    queue.pending.length = 0;
    if (first) queue.pending.push(first);
    // Só a primeira tentativa: a releitura enfileira a entrega, que falha por timeout.
    for (let i = 0; i < 2 && queue.pending.length > 0; i++) {
      const item = queue.pending.shift();
      if (!item) break;
      await processWebhookMessages(deps(), [
        { body: item.body, attempts: 1, ack: () => {}, retry: () => {} },
      ]);
    }
    const timedOut = (await deliveries(ana)).find((r) => r.last_error === 'timeout');
    expect(timedOut).toMatchObject({ status: 'pending', attempts: 1, last_status_code: null });
    expect(queue.pending.at(-1)?.delaySeconds).toBe(RETRY_DELAYS_SECONDS[0]);
  });

  it('resposta do cliente com caractere nulo é gravada sem ele', async () => {
    const caio = await makeTenant('Caio');
    await createEndpoint(db, caio.tenantId, SECRETS_KEY, { mode: 'test', url: RECEIVER });
    rx.set('nul');
    await inbound(caio, 'Oi');
    await drain();
    const rows = await deliveries(caio);
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((r) => r.status === 'succeeded' && r.last_response_body === 'okfim')).toBe(
      true,
    );
  });

  it('URL que deixou de passar na regra contra SSRF não é chamada', async () => {
    const created = await createEndpoint(db, bia.tenantId, SECRETS_KEY, {
      mode: 'test',
      url: 'https://bia.exemplo.com.br/hook',
    });
    await db.withTenant(bia.tenantId, (tx) =>
      tx.query(`UPDATE webhook_endpoints SET url = 'https://169.254.169.254/x' WHERE id = $1`, [
        created.endpoint.id,
      ]),
    );
    await inbound(bia, 'Olá');
    // Só a primeira tentativa de cada entrega.
    const firstRound = queue.pending.length;
    for (let i = 0; i < firstRound + 2; i++) {
      const item = queue.pending.shift();
      if (!item) break;
      if (item.body.kind === 'deliver' && item.body.attempt > 0) continue;
      await processWebhookMessages(deps(), [
        { body: item.body, attempts: 1, ack: () => {}, retry: () => {} },
      ]);
    }
    expect(rx.calls).toHaveLength(0);
    const rows = await deliveries(bia);
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((r) => r.last_error === 'blocked_url' && r.status === 'pending')).toBe(true);
  });

  it('tenant B não vê nem recebe eventos do tenant A', async () => {
    // Releitura pedida em nome de B com a instância de A: a instância não existe para B.
    await requestSandboxPump(queue, bia.tenantId, ana.instanceId);
    await queue.send({
      v: 1,
      kind: 'pump',
      tenant_id: bia.tenantId,
      instance_id: ana.instanceId,
    });
    const before = (await deliveries(bia)).length;
    await drain();
    expect(rx.calls).toHaveLength(0);
    expect((await deliveries(bia)).length).toBe(before);

    // A RLS esconde as entregas e o endpoint de A dentro da transação de B.
    const leaked = await db.withTenant(bia.tenantId, async (tx) => [
      ...(await tx.query('SELECT id FROM webhook_deliveries WHERE tenant_id = $1', [ana.tenantId])),
      ...(await tx.query('SELECT id FROM webhook_endpoints WHERE id = $1', [endpointId])),
    ]);
    expect(leaked).toEqual([]);
    // A partição não é alcançável direto pela role da aplicação, só pela tabela-mãe.
    await expect(
      db.withTenant(bia.tenantId, (tx) => tx.query('SELECT id FROM webhook_deliveries_default')),
    ).rejects.toThrow(/permission denied/);
    await expect(getEndpoint(db, bia.tenantId, endpointId)).rejects.toMatchObject({
      code: 'not_found',
    });
    expect(fromPublicId('wh', toPublicId('wh', endpointId))).toBe(endpointId);
  });
});
