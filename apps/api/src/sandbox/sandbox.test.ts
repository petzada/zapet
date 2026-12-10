// "Pronto quando" da F2-06: cada número mágico (D-93.10) devolve o erro ou o evento documentado.
// Roda em Node o mesmo caminho do Worker: `SandboxClient` → protocolo → `SandboxEngine`, com o
// storage do DO em memória e relógio controlado (o alarme é disparado à mão).
import { ERROR_CATALOG, type WebhookEvent } from '@zapet/contracts';
import type { OutgoingMessage } from '@zapet/provider';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, problemFromApiError, problemResponse } from '../errors.js';
import { toPublicId } from '../ids.js';
import { schema } from '../test/openapi.js';
import { SandboxClient, type SandboxNamespace, sandboxObjectName } from './client.js';
import {
  DELIVERED_AFTER_MS,
  FAILED_AFTER_MS,
  MAX_STORED_EVENTS,
  MemorySandboxStorage,
  READ_AFTER_MS,
  SandboxEngine,
  type SandboxTarget,
} from './engine.js';
import { magicOutcome, SANDBOX_MAGIC_NUMBERS } from './magic.js';
import { handleSandboxRequest, SANDBOX_ORIGIN } from './protocol.js';

const validateEvent = schema('WebhookEvent');

interface FakeObject {
  readonly engine: SandboxEngine;
  readonly storage: MemorySandboxStorage;
}

/** `DurableObjectNamespace` falso: um engine com storage próprio por nome de DO. */
function fakeNamespace(now: () => number) {
  const objects = new Map<string, FakeObject>();
  const namespace: SandboxNamespace = {
    idFromName: (name: string) => name,
    get: (id: never) => {
      const name = id as unknown as string;
      let object = objects.get(name);
      if (!object) {
        const storage = new MemorySandboxStorage();
        object = { storage, engine: new SandboxEngine(storage, now) };
        objects.set(name, object);
      }
      const { engine } = object;
      return { fetch: (request: Request) => handleSandboxRequest(engine, request) };
    },
  };
  /** Dispara os alarmes vencidos, como o runtime faria. */
  async function runAlarms(): Promise<void> {
    for (const { storage, engine } of objects.values()) {
      if (storage.alarmAt !== null && storage.alarmAt <= now()) await engine.alarm();
    }
  }
  return { namespace, objects, runAlarms };
}

function target(overrides: Partial<SandboxTarget> = {}): SandboxTarget {
  return {
    tenantId: '11111111-1111-4111-8111-111111111111',
    projectId: '22222222-2222-4222-8222-222222222222',
    instanceId: '33333333-3333-4333-8333-333333333333',
    phone: '+5511900001234',
    ...overrides,
  };
}

function text(to: string, body = 'Olá do sandbox'): OutgoingMessage {
  return { to: { phone: to }, content: { type: 'text', text: body } };
}

async function rejection(promise: Promise<unknown>): Promise<ApiError> {
  const error = await promise.then(
    () => {
      throw new Error('era para falhar');
    },
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(ApiError);
  return error as ApiError;
}

function expectValidEvent(event: WebhookEvent | undefined): asserts event is WebhookEvent {
  expect(event).toBeDefined();
  const ok = validateEvent(event);
  expect(validateEvent.errors ?? []).toEqual([]);
  expect(ok).toBe(true);
}

describe('sandbox em Durable Object (F2-06)', () => {
  let clock: number;
  let fake: ReturnType<typeof fakeNamespace>;
  let sandbox: SandboxClient;
  const t = target();

  beforeEach(() => {
    clock = Date.parse('2026-12-10T12:00:00Z');
    fake = fakeNamespace(() => clock);
    sandbox = new SandboxClient(fake.namespace);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  async function advance(ms: number): Promise<void> {
    clock += ms;
    await fake.runAlarms();
  }

  it('a instância conecta na hora e gera instance.connected', async () => {
    expect(await sandbox.connect(t)).toEqual({ status: 'connected', phone: t.phone });
    const events = await sandbox.events(t);
    expect(events.map((e) => e.type)).toEqual(['instance.connected']);
    const [event] = events;
    expectValidEvent(event);
    expect(event).toMatchObject({
      livemode: false,
      project_id: toPublicId('proj', t.projectId),
      instance_id: toPublicId('inst', t.instanceId),
      connected_phone: t.phone,
      api_version: 'v1',
      from_me: null,
      source: null,
      redelivered: false,
      data: { phone: t.phone },
    });
    // Idempotente: conectar de novo não duplica o evento.
    await sandbox.connect(t);
    expect(await sandbox.events(t)).toHaveLength(1);
  });

  it('conecta também no primeiro envio, sem connect antes', async () => {
    await sandbox.send(t, { message: text('+5511988887777') });
    expect((await sandbox.events(t)).map((e) => e.type)).toEqual([
      'instance.connected',
      'message.sent',
    ]);
  });

  it('envio normal: aceito, message.sent na hora, delivered e read depois', async () => {
    await sandbox.connect(t);
    const sent = await sandbox.send(t, { message: text('+5511988887777') });
    expect(sent).toMatchObject({ status: 'sent', acceptedAt: '2026-12-10T12:00:00.000Z' });
    expect(sent.messageId).toMatch(/^msg_[A-Za-z0-9]{22}$/);

    let events = await sandbox.events(t);
    const sentEvent = events.at(-1);
    expectValidEvent(sentEvent);
    expect(sentEvent).toMatchObject({
      type: 'message.sent',
      from_me: true,
      source: 'api',
      data: {
        message_id: sent.messageId,
        status: 'sent',
        type: 'text',
        chat: { phone: '+5511988887777' },
      },
    });
    // O conteúdo da mensagem enviada não vai para o evento.
    expect(JSON.stringify(sentEvent)).not.toContain('Olá do sandbox');

    await advance(DELIVERED_AFTER_MS);
    events = await sandbox.events(t, sentEvent.id);
    expect(events.map((e) => e.data)).toEqual([
      { message_id: sent.messageId, status: 'delivered' },
    ]);
    expectValidEvent(events[0]);

    await advance(READ_AFTER_MS - DELIVERED_AFTER_MS);
    events = await sandbox.events(t, sentEvent.id);
    expect(events.map((e) => [e.type, e.data.status])).toEqual([
      ['message.status', 'delivered'],
      ['message.status', 'read'],
    ]);
    // Nada mais agendado.
    expect(fake.objects.get(sandboxObjectName(t))?.storage.alarmAt).toBeNull();
  });

  it('usa o messageId e a source de quem chama', async () => {
    const sent = await sandbox.send(t, {
      message: text('+5511988887777'),
      messageId: 'msg_DaRota',
      source: 'playground',
    });
    expect(sent.messageId).toBe('msg_DaRota');
    expect((await sandbox.events(t)).at(-1)).toMatchObject({
      source: 'playground',
      data: { message_id: 'msg_DaRota' },
    });
  });

  it('documenta os quatro finais mágicos da D-93.10', () => {
    expect(SANDBOX_MAGIC_NUMBERS.map((m) => [m.ending, m.result])).toEqual([
      ['0400', '422 invalid_phone'],
      ['0409', '409 instance_disconnected'],
      ['0429', '429 rate_limited'],
      ['0500', 'message.failed'],
    ]);
    for (const magic of SANDBOX_MAGIC_NUMBERS) expect(magic.description).not.toBe('');
    expect(magicOutcome('+5511999990400')).toBe('no_whatsapp');
    expect(magicOutcome('+5511999991400')).toBeNull();
  });

  it('final 0400: 422 invalid_phone (sem WhatsApp), sem evento de mensagem', async () => {
    await sandbox.connect(t);
    const error = await rejection(sandbox.send(t, { message: text('+5511999990400') }));
    expect(error.code).toBe('invalid_phone');
    expect(ERROR_CATALOG[error.code].status).toBe(422);
    expect(error.detail).toContain('não tem WhatsApp');
    expect(error.hint).toBeDefined();
    expect((await sandbox.events(t)).map((e) => e.type)).toEqual(['instance.connected']);
  });

  it('final 0409: 409 instance_disconnected, e a instância continua conectada', async () => {
    await sandbox.connect(t);
    const error = await rejection(sandbox.send(t, { message: text('+5511999990409') }));
    expect(error.code).toBe('instance_disconnected');
    expect(ERROR_CATALOG[error.code].status).toBe(409);
    expect(error.hint).toBeDefined();
    expect(await sandbox.status(t)).toEqual({ status: 'connected', phone: t.phone });
    expect((await sandbox.events(t)).map((e) => e.type)).toEqual(['instance.connected']);
  });

  it('final 0429: 429 rate_limited com Retry-After', async () => {
    await sandbox.connect(t);
    const error = await rejection(sandbox.send(t, { message: text('+5511999990429') }));
    expect(error.code).toBe('rate_limited');
    expect(error.retryAfter).toBe(1);
    const response = problemResponse(
      problemFromApiError(error, { requestId: 'req_teste', path: '/v1/instances/x/messages' }),
    );
    expect(response.status).toBe(429);
    expect(response.headers.get('Retry-After')).toBe('1');
    expect(await response.json()).toMatchObject({ code: 'rate_limited', retry_after: 1 });
    expect((await sandbox.events(t)).map((e) => e.type)).toEqual(['instance.connected']);
  });

  it('final 0500: aceito como queued e, depois, message.failed', async () => {
    await sandbox.connect(t);
    const sent = await sandbox.send(t, { message: text('+5511999990500') });
    expect(sent.status).toBe('queued');
    // Nada de message.sent: a falha é assíncrona.
    expect((await sandbox.events(t)).map((e) => e.type)).toEqual(['instance.connected']);

    await advance(FAILED_AFTER_MS);
    const failed = (await sandbox.events(t)).at(-1);
    expectValidEvent(failed);
    expect(failed).toMatchObject({
      type: 'message.failed',
      from_me: true,
      source: 'api',
      data: {
        message_id: sent.messageId,
        status: 'failed',
        chat: { phone: '+5511999990500' },
        error: { code: 'provider_unavailable' },
      },
    });
    // Nenhum delivered/read depois da falha.
    await advance(READ_AFTER_MS);
    expect((await sandbox.events(t)).map((e) => e.type)).toEqual([
      'instance.connected',
      'message.failed',
    ]);
  });

  it('simular mensagem recebida gera message.received', async () => {
    await sandbox.connect(t);
    const result = await sandbox.simulateInbound(t, {
      from: '+5511988887777',
      text: 'Pode ser às 15h?',
      name: 'Contato de teste',
    });
    const event = (await sandbox.events(t)).at(-1);
    expectValidEvent(event);
    expect(event.id).toBe(result.eventId);
    expect(event).toMatchObject({
      type: 'message.received',
      from_me: false,
      source: 'phone',
      connected_phone: t.phone,
      data: {
        chat: { type: 'user', phone: '+5511988887777', name: 'Contato de teste' },
        message: { id: result.messageId, type: 'text', text: 'Pode ser às 15h?' },
      },
    });
    const chat = (event.data as { chat: { chat_id: string } }).chat;
    expect(chat.chat_id).toMatch(/^chat_[A-Za-z0-9]{22}$/);
    // O mesmo contato tem sempre o mesmo chat_id.
    await sandbox.simulateInbound(t, { from: '+5511988887777', text: 'De novo' });
    const again = (await sandbox.events(t)).at(-1)?.data as { chat: { chat_id: string } };
    expect(again.chat.chat_id).toBe(chat.chat_id);
  });

  it('o chat do envio tem o mesmo chat_id do recebimento e nunca o address do provider', async () => {
    await sandbox.connect(t);
    await sandbox.simulateInbound(t, { from: '+5511988887777', text: 'Oi' });
    const received = (await sandbox.events(t)).at(-1)?.data as { chat: { chat_id: string } };
    await sandbox.send(t, { message: text('+5511988887777') });
    const sent = (await sandbox.events(t)).at(-1)?.data as { chat: Record<string, unknown> };
    expect(sent.chat).toEqual({
      chat_id: received.chat.chat_id,
      type: 'user',
      phone: '+5511988887777',
    });

    const address = '120363001234567890@g.us';
    await sandbox.send(t, { message: { to: { address }, content: { type: 'text', text: 'Oi' } } });
    const toAddress = (await sandbox.events(t)).at(-1);
    expect(toAddress?.data.chat).toEqual({
      chat_id: expect.stringMatching(/^chat_[A-Za-z0-9]{22}$/),
    });
    expect(JSON.stringify(toAddress)).not.toContain(address);
  });

  it('simular mensagem recebida valida número e texto', async () => {
    expect(
      (await rejection(sandbox.simulateInbound(t, { from: '11988887777', text: 'oi' }))).code,
    ).toBe('invalid_phone');
    expect(
      (await rejection(sandbox.simulateInbound(t, { from: '+5511988887777', text: '  ' }))).code,
    ).toBe('validation_failed');
    expect(
      (
        await rejection(
          sandbox.simulateInbound(t, { from: '+5511988887777', text: 'a'.repeat(4097) }),
        )
      ).code,
    ).toBe('validation_failed');
  });

  it('desconectar gera instance.disconnected; envio recusado até reconectar', async () => {
    await sandbox.send(t, { message: text('+5511988887777') });
    expect(await sandbox.disconnect(t, 'logged_out')).toEqual({
      status: 'disconnected',
      phone: null,
    });
    const disconnected = (await sandbox.events(t)).at(-1);
    expectValidEvent(disconnected);
    expect(disconnected).toMatchObject({
      type: 'instance.disconnected',
      connected_phone: null,
      data: { reason: 'logged_out' },
    });
    // Os status pendentes da mensagem não chegam mais.
    await advance(READ_AFTER_MS);
    expect((await sandbox.events(t)).at(-1)?.type).toBe('instance.disconnected');

    expect((await rejection(sandbox.send(t, { message: text('+5511988887777') }))).code).toBe(
      'instance_disconnected',
    );
    expect(
      (await rejection(sandbox.simulateInbound(t, { from: '+5511988887777', text: 'oi' }))).code,
    ).toBe('instance_disconnected');

    await sandbox.connect(t);
    expect((await sandbox.events(t)).at(-1)?.type).toBe('instance.connected');
    await sandbox.send(t, { message: text('+5511988887777') });
  });

  it('valida a mensagem antes de aceitar', async () => {
    const bad = [
      { to: { phone: '11988887777' }, content: { type: 'text', text: 'oi' } },
      { to: { phone: '+5511988887777' }, content: { type: 'text', text: ' ' } },
      { to: { phone: '+5511988887777' }, content: { type: 'text' } },
      { to: { phone: '+5511988887777' } },
    ] as unknown as OutgoingMessage[];
    const codes = [];
    for (const message of bad) codes.push((await rejection(sandbox.send(t, { message }))).code);
    expect(codes).toEqual([
      'invalid_phone',
      'validation_failed',
      'validation_failed',
      'validation_failed',
    ]);
  });

  it(`guarda só os últimos ${MAX_STORED_EVENTS} eventos`, async () => {
    await sandbox.connect(t);
    for (let i = 0; i < MAX_STORED_EVENTS + 5; i += 1) {
      await sandbox.simulateInbound(t, { from: '+5511988887777', text: `msg ${i}` });
    }
    const events = await sandbox.events(t);
    expect(events).toHaveLength(MAX_STORED_EVENTS);
    expect(events[0]?.type).toBe('message.received');
    expect(events.at(-1)?.data).toMatchObject({
      message: { text: `msg ${MAX_STORED_EVENTS + 4}` },
    });
  });

  it('o tenant B não vê o sandbox do tenant A', async () => {
    await sandbox.connect(t);
    await sandbox.simulateInbound(t, { from: '+5511988887777', text: 'só do tenant A' });
    const b = target({ tenantId: '44444444-4444-4444-8444-444444444444' });
    expect(sandboxObjectName(b)).not.toBe(sandboxObjectName(t));
    expect(await sandbox.events(b)).toEqual([]);
    expect(JSON.stringify(await sandbox.events(b))).not.toContain('só do tenant A');
    // E, se um alvo errado chegasse ao mesmo DO, ele responderia 404.
    const storage = fake.objects.get(sandboxObjectName(t))?.storage;
    if (!storage) throw new Error('DO do tenant A não existe');
    const engine = new SandboxEngine(storage, () => clock);
    expect((await rejection(engine.events(b))).code).toBe('not_found');
    expect((await rejection(engine.send(b, { message: text('+5511988887777') }))).code).toBe(
      'not_found',
    );
    expect(
      (
        await rejection(
          engine.events(target({ projectId: '55555555-5555-4555-8555-555555555555' })),
        )
      ).code,
    ).toBe('not_found');
  });

  it('excluir apaga o sandbox da instância', async () => {
    await sandbox.send(t, { message: text('+5511988887777') });
    await sandbox.delete(t);
    expect(await sandbox.events(t)).toEqual([]);
    expect(fake.objects.get(sandboxObjectName(t))?.storage.alarmAt).toBeNull();
    await sandbox.delete(t);
  });

  it('nenhum conteúdo de mensagem vai para o log', async () => {
    const log = vi.spyOn(console, 'log');
    const warn = vi.spyOn(console, 'warn');
    const error = vi.spyOn(console, 'error');
    await sandbox.send(t, { message: text('+5511988887777', 'segredo do cliente') });
    await sandbox.simulateInbound(t, { from: '+5511988887777', text: 'segredo recebido' });
    await advance(READ_AFTER_MS);
    for (const spy of [log, warn, error]) expect(spy).not.toHaveBeenCalled();
  });

  it('o protocolo recusa operação desconhecida e corpo sem alvo', async () => {
    const engine = new SandboxEngine(new MemorySandboxStorage());
    const unknown = await handleSandboxRequest(
      engine,
      new Request(`${SANDBOX_ORIGIN}/nada`, { method: 'POST', body: '{}' }),
    );
    expect(unknown.status).toBe(404);
    const noTarget = await handleSandboxRequest(
      engine,
      new Request(`${SANDBOX_ORIGIN}/send`, { method: 'POST', body: '{}' }),
    );
    expect(noTarget.status).toBe(400);
    expect(await noTarget.json()).toMatchObject({ error: { code: 'invalid_request' } });
  });
});
