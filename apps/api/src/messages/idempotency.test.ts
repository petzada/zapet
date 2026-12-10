// Guarda de idempotência da F2-08 (D-47, D-93.4) com relógio controlado: TTL de 24 h da key,
// janela de 10 s do dedupe, reserva que vence sozinha e varredura do alarme. O fluxo HTTP
// completo está em `routes.test.ts`.
import { describe, expect, it } from 'vitest';
import { ApiError } from '../errors.js';
import {
  canonical,
  DEDUPE_WINDOW_MS,
  IDEMPOTENCY_TTL_MS,
  LEASE_MS,
  openGuard,
} from './idempotency.js';
import {
  handleIdempotencyRequest,
  IdempotencyClient,
  IdempotencyEngine,
  type IdempotencyNamespace,
  MemoryIdempotencyStorage,
  SWEEP_INTERVAL_MS,
} from './idempotency-store.js';
import type { SentMessage } from './send.js';

function setup() {
  let now = 1_000_000;
  const storage = new MemoryIdempotencyStorage();
  const engine = new IdempotencyEngine(storage, () => now);
  const namespace: IdempotencyNamespace = {
    idFromName: (name: string) => name,
    get: () => ({ fetch: (request: Request) => handleIdempotencyRequest(engine, request) }),
  };
  return {
    storage,
    engine,
    client: new IdempotencyClient(namespace),
    advance(ms: number) {
      now += ms;
    },
    get now() {
      return now;
    },
  };
}

const sent = (id: string, httpStatus: 201 | 202 = 201): SentMessage => ({
  httpStatus,
  body: {
    id,
    instance_id: 'inst_A',
    status: httpStatus === 201 ? 'sent' : 'queued',
    type: 'text',
    chat: { chat_id: 'chat_X', type: 'user', phone: '+5511999990000', name: null },
    created_at: '2026-12-10T14:03:00Z',
  },
});

const input = (overrides: Partial<Parameters<typeof openGuard>[1]> = {}) => ({
  tenantId: 'tenant-a',
  instanceId: 'inst-uuid',
  idempotencyKey: undefined,
  dedupeHeader: undefined,
  body: { to: '11 99999-0000', text: 'Olá' },
  to: { kind: 'phone' as const, phone: '+5511999990000' },
  content: { type: 'text', content: { type: 'text', text: 'Olá' } },
  ...overrides,
});

describe('engine de idempotência', () => {
  it('reserva, conclui e devolve a mesma resposta; outro hash é mismatch', () => {
    const { engine } = setup();
    const first = engine.begin({ slot: 'key:a', fp: 'f1', leaseMs: LEASE_MS });
    expect(first.outcome).toBe('proceed');
    if (first.outcome !== 'proceed') return;
    expect(engine.begin({ slot: 'key:a', fp: 'f1', leaseMs: LEASE_MS }).outcome).toBe('pending');
    expect(engine.begin({ slot: 'key:a', fp: 'f2', leaseMs: LEASE_MS }).outcome).toBe('mismatch');
    engine.complete({
      slot: 'key:a',
      token: first.token,
      status: 202,
      body: { id: 'msg_1' },
      ttlMs: IDEMPOTENCY_TTL_MS,
      ttlFrom: 'completion',
    });
    expect(engine.begin({ slot: 'key:a', fp: 'f1', leaseMs: LEASE_MS })).toEqual({
      outcome: 'replay',
      status: 202,
      body: { id: 'msg_1' },
    });
  });

  it('a key vale 24 h depois da resposta; depois disso, envia de novo', () => {
    const t = setup();
    const first = t.engine.begin({ slot: 'key:a', fp: 'f1', leaseMs: LEASE_MS });
    if (first.outcome !== 'proceed') throw new Error('esperava proceed');
    t.advance(5_000);
    t.engine.complete({
      slot: 'key:a',
      token: first.token,
      status: 201,
      body: {},
      ttlMs: IDEMPOTENCY_TTL_MS,
      ttlFrom: 'completion',
    });
    t.advance(IDEMPOTENCY_TTL_MS - 1);
    expect(t.engine.begin({ slot: 'key:a', fp: 'f2', leaseMs: LEASE_MS }).outcome).toBe('mismatch');
    t.advance(1);
    expect(t.engine.begin({ slot: 'key:a', fp: 'f2', leaseMs: LEASE_MS }).outcome).toBe('proceed');
  });

  it('o dedupe conta 10 s do início da primeira requisição', () => {
    const t = setup();
    const first = t.engine.begin({ slot: 'dedupe:x', fp: 'dedupe:x', leaseMs: LEASE_MS });
    if (first.outcome !== 'proceed') throw new Error('esperava proceed');
    t.advance(3_000);
    t.engine.complete({
      slot: 'dedupe:x',
      token: first.token,
      status: 201,
      body: {},
      ttlMs: DEDUPE_WINDOW_MS,
      ttlFrom: 'start',
    });
    t.advance(DEDUPE_WINDOW_MS - 3_001);
    expect(t.engine.begin({ slot: 'dedupe:x', fp: 'dedupe:x', leaseMs: LEASE_MS }).outcome).toBe(
      'replay',
    );
    t.advance(1);
    expect(t.engine.begin({ slot: 'dedupe:x', fp: 'dedupe:x', leaseMs: LEASE_MS }).outcome).toBe(
      'proceed',
    );
  });

  it('reserva abandonada vence sozinha; o dono antigo não sobrescreve a nova', () => {
    const t = setup();
    const old = t.engine.begin({ slot: 'key:a', fp: 'f1', leaseMs: LEASE_MS });
    if (old.outcome !== 'proceed') throw new Error('esperava proceed');
    t.advance(LEASE_MS);
    const fresh = t.engine.begin({ slot: 'key:a', fp: 'f1', leaseMs: LEASE_MS });
    expect(fresh.outcome).toBe('proceed');
    const done = {
      slot: 'key:a',
      status: 201,
      body: {},
      ttlMs: IDEMPOTENCY_TTL_MS,
      ttlFrom: 'completion' as const,
    };
    expect(t.engine.complete({ ...done, token: old.token })).toBe(false);
    expect(t.engine.release({ slot: 'key:a', token: old.token })).toBe(false);
  });

  it('o alarme apaga o que venceu e só reagenda se sobrar vaga', async () => {
    const t = setup();
    await t.client.begin('t', { slot: 'key:a', fp: 'f1', leaseMs: LEASE_MS });
    expect(t.storage.alarmAt).toBe(t.now + SWEEP_INTERVAL_MS);
    t.advance(LEASE_MS);
    t.storage.alarmAt = null;
    await t.engine.alarm();
    expect(t.storage.data.size).toBe(0);
    expect(t.storage.alarmAt).toBeNull();
  });
});

describe('openGuard', () => {
  it('sem binding, ou com dedupe desligado e sem key, não guarda nada', async () => {
    const t = setup();
    expect((await openGuard({ store: null }, input())).replay).toBeNull();
    const off = await openGuard({ store: t.client }, input({ dedupeHeader: 'OFF' }));
    expect(off.replay).toBeNull();
    expect(t.storage.data.size).toBe(0);
  });

  it('key repetida devolve o status original; dedupe devolve 200 com o id original', async () => {
    const t = setup();
    const withKey = input({ idempotencyKey: 'abc' });
    const g1 = await openGuard({ store: t.client }, withKey);
    await g1.complete(sent('msg_K', 202));
    const r1 = await openGuard({ store: t.client }, withKey);
    expect(r1.replay).toEqual({ status: 202, body: sent('msg_K', 202).body, duplicateOf: null });

    const g2 = await openGuard({ store: t.client }, input());
    await g2.complete(sent('msg_D'));
    const r2 = await openGuard({ store: t.client }, input());
    expect(r2.replay?.status).toBe(200);
    expect(r2.replay?.duplicateOf).toBe('msg_D');
  });

  it('guarda a resposta sem telefone e nome; a repetição os traz do `to` ou do findChat', async () => {
    const t = setup();
    const byPhone = input({ idempotencyKey: 'p' });
    await (await openGuard({ store: t.client }, byPhone)).complete(sent('msg_P'));
    const stored = JSON.stringify([...t.storage.data.values()]);
    expect(stored).not.toContain('5511999990000');
    expect(stored).not.toContain('"phone"');
    expect((await openGuard({ store: t.client }, byPhone)).replay?.body).toEqual(
      sent('msg_P').body,
    );

    const byChat = input({
      idempotencyKey: 'c',
      body: { to: 'chat_X', text: 'Olá' },
      to: { kind: 'chat' as const, chatId: 'chat_X' },
    });
    const named = {
      chat_id: 'chat_X',
      type: 'user' as const,
      phone: '+5511999990000',
      name: 'Ana',
    };
    const original = { ...sent('msg_C'), body: { ...sent('msg_C').body, chat: named } };
    await (await openGuard({ store: t.client }, byChat)).complete(original);
    const found = await openGuard({ store: t.client, findChat: async () => named }, byChat);
    expect(found.replay?.body).toEqual(original.body);
    // Contato apagado (D-63) ou consulta que falha: volta sem telefone e sem nome.
    const gone = await openGuard({ store: t.client, findChat: async () => null }, byChat);
    expect(gone.replay?.body.chat).toEqual({
      chat_id: 'chat_X',
      type: 'user',
      phone: null,
      name: null,
    });
    const broken = await openGuard(
      { store: t.client, findChat: () => Promise.reject(new Error('fora')) },
      byChat,
    );
    expect(broken.replay?.body.chat.phone).toBeNull();
  });

  it('a mesma key em outro tenant é outra vaga (outro DO)', async () => {
    const a = setup();
    const b = setup();
    await (await openGuard({ store: a.client }, input({ idempotencyKey: 'k' }))).complete(
      sent('msg_A'),
    );
    const other = await openGuard(
      { store: b.client },
      input({ tenantId: 'tenant-b', idempotencyKey: 'k', body: { to: 'x', text: 'outro' } }),
    );
    expect(other.replay).toBeNull();
  });

  it('corpo diferente com a mesma key: 422 idempotency_key_reused', async () => {
    const t = setup();
    await (await openGuard({ store: t.client }, input({ idempotencyKey: 'k' }))).complete(
      sent('msg_A'),
    );
    const error = await openGuard(
      { store: t.client },
      input({ idempotencyKey: 'k', body: { to: '11 99999-0000', text: 'Outro' } }),
    ).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).code).toBe('idempotency_key_reused');
  });

  it('erro libera a vaga para a repetição', async () => {
    const t = setup();
    const g = await openGuard({ store: t.client }, input({ idempotencyKey: 'k' }));
    await g.release();
    expect(t.storage.data.size).toBe(0);
  });

  it('quem chega com a primeira em andamento espera a resposta dela', async () => {
    const t = setup();
    const first = await openGuard({ store: t.client }, input({ idempotencyKey: 'k' }));
    let polls = 0;
    const second = openGuard(
      {
        store: t.client,
        sleep: async () => {
          polls += 1;
          if (polls === 2) await first.complete(sent('msg_1'));
        },
      },
      input({ idempotencyKey: 'k' }),
    );
    expect((await second).replay?.body.id).toBe('msg_1');
    expect(polls).toBe(2);
  });

  it('valida os headers', async () => {
    const t = setup();
    for (const bad of [{ idempotencyKey: '' }, { idempotencyKey: 'x'.repeat(256) }]) {
      const error = await openGuard({ store: t.client }, input(bad)).catch((e: unknown) => e);
      expect((error as ApiError).code).toBe('invalid_request');
    }
    const error = await openGuard({ store: t.client }, input({ dedupeHeader: 'sim' })).catch(
      (e: unknown) => e,
    );
    expect((error as ApiError).code).toBe('invalid_request');
  });

  it('canonical ignora a ordem das chaves', () => {
    expect(canonical({ b: 1, a: [{ d: 2, c: 3 }] })).toBe(canonical({ a: [{ c: 3, d: 2 }], b: 1 }));
    expect(canonical({ a: 1 })).not.toBe(canonical({ a: 2 }));
  });
});
