// F3-03: tradução dos webhooks do fornecedor para os eventos Zapet, ponta a ponta no consumidor
// da fila, com os corpos gravados do WhatsMiau (fixtures de `fornecedores/wm-webhooks.md`, dados
// fictícios), o Postgres local (PGlite) migrado e a sessão na role da aplicação (RLS valendo).
// Todo evento publicado é validado contra o `WebhookEvent` da OpenAPI.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { IngressEvent, WebhookEvent } from '@zapet/contracts';
import { createDb, type Db, type TenantTx } from '@zapet/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type LocalDatabase, startLocalDatabase } from '../auth/testing/harness.js';
import { toPublicId } from '../ids.js';
import { type LiveNamespace, liveObjectName } from '../live/protocol.js';
import { schema } from '../test/openapi.js';
import type { WebhookQueue, WebhookQueueMessage } from '../webhooks/queue.js';
import { findChat, type InstanceContext } from './chats.js';
import { type ConsumerDeps, handleIngressBatch, processIngressEvent } from './consumer.js';
import { chatIdForPhone } from './ids.js';
import type { EventsLogEntry } from './log.js';
import {
  ECHO_TIMEOUT_MS,
  outgoingRecorder,
  registerOutgoing,
  settleWithoutEcho,
} from './outgoing.js';
import { type EventSink, webhookSink } from './sink.js';

const FIXTURES = fileURLToPath(
  new URL('../../../../packages/provider/src/testing/fixtures/whatsmiau/', import.meta.url).href,
);
const validateEvent = schema('WebhookEvent');
const API_MSG = 'msg_EnvioDaApi000000000001';

function fixture(name: string): Record<string, unknown> {
  return JSON.parse(readFileSync(join(FIXTURES, `${name}.json`), 'utf8'));
}

class MemorySink implements EventSink {
  readonly delivered: { tenantId: string; event: WebhookEvent }[] = [];
  readonly rejected: WebhookEvent[] = [];
  failNext = false;
  async deliver(_tx: TenantTx, tenantId: string, events: readonly WebhookEvent[]): Promise<void> {
    if (this.failNext) {
      this.failNext = false;
      this.rejected.push(...events);
      throw new Error('destino fora');
    }
    for (const event of events) this.delivered.push({ tenantId, event });
  }
}

interface Seed {
  readonly ctx: InstanceContext;
  readonly ref: string;
}

let refCounter = 0;
let ingressCounter = 0;

describe('eventos do fornecedor → eventos Zapet (F3-03)', () => {
  let local: LocalDatabase;
  let db: Db;
  let tenantA: { tenantId: string; projectId: string };
  let tenantB: { tenantId: string; projectId: string };
  const logs: EventsLogEntry[] = [];

  async function seedTenant(name: string) {
    const tenantId = crypto.randomUUID();
    return db.withTenant(tenantId, async (tx) => {
      await tx.query('INSERT INTO tenants (id, name) VALUES ($1, $2)', [tenantId, name]);
      const [project] = await tx.query<{ id: string }>(
        'INSERT INTO projects (tenant_id, name, is_default) VALUES ($1, $2, true) RETURNING id',
        [tenantId, 'Projeto padrão'],
      );
      return { tenantId, projectId: String(project?.id) };
    });
  }

  /** Instância de produção nova, com `zp_<...>` próprio: cada teste começa do zero. */
  async function newInstance(
    owner: { tenantId: string; projectId: string },
    mode: 'live' | 'test' = 'live',
  ): Promise<Seed> {
    refCounter += 1;
    const ref = `zp_01JZTESTE${String(refCounter).padStart(16, '0')}`;
    const instanceId = await db.withTenant(owner.tenantId, async (tx) => {
      const [row] = await tx.query<{ id: string }>(
        `INSERT INTO instances (tenant_id, project_id, mode, name, provider_instance_name, status)
         VALUES ($1, $2, $3, 'Loja', $4, 'connected') RETURNING id`,
        [owner.tenantId, owner.projectId, mode, ref],
      );
      return String(row?.id);
    });
    return {
      ref,
      ctx: { tenantId: owner.tenantId, instanceId, projectId: owner.projectId, mode: 'live' },
    };
  }

  function ingress(ref: string, name: string, payload: unknown = fixture(name)): IngressEvent {
    ingressCounter += 1;
    return {
      v: 1,
      id: `ing_TESTE${String(ingressCounter).padStart(21, '0')}`,
      received_at: '2026-12-10T12:00:00.000Z',
      source: 'whatsmiau',
      instance_ref: ref,
      provider_event: String((payload as { event?: unknown }).event),
      payload,
      media: [],
    };
  }

  function deps(sink: EventSink, bucket: ConsumerDeps['bucket'] = null): ConsumerDeps {
    return { db, bucket, sink, logger: (entry) => logs.push(entry) };
  }

  /** Entrega as fixtures em ordem e devolve os eventos publicados (já validados). */
  async function run(seed: Seed, ...names: string[]): Promise<WebhookEvent[]> {
    const sink = new MemorySink();
    for (const name of names) {
      await processIngressEvent(deps(sink), ingress(seed.ref, name));
    }
    for (const { tenantId, event } of sink.delivered) {
      expect(tenantId).toBe(seed.ctx.tenantId);
      expect(validateEvent(event), JSON.stringify(validateEvent.errors)).toBe(true);
      expect(event.livemode).toBe(true);
      expect(event.instance_id).toBe(toPublicId('inst', seed.ctx.instanceId));
      expect(event.project_id).toBe(toPublicId('proj', seed.ctx.projectId));
      // JID, LID e endereço do fornecedor nunca saem (D-19, D-93.2).
      expect(JSON.stringify(event)).not.toMatch(/@s\.whatsapp\.net|@lid|@g\.us|zp_/);
    }
    return sink.delivered.map((d) => d.event);
  }

  beforeAll(async () => {
    local = await startLocalDatabase();
    db = createDb({ connectionString: local.url, max: 1 });
    tenantA = await seedTenant('Conta A');
    tenantB = await seedTenant('Conta B');
  }, 60_000);

  afterAll(async () => {
    await db?.end();
    await local?.stop();
  });

  describe('mensagens recebidas', () => {
    it('texto vira message.received com chat_id do sandbox e do envio', async () => {
      const seed = await newInstance(tenantA);
      const [event] = await run(seed, 'messages.upsert.text');
      expect(event).toMatchObject({
        type: 'message.received',
        created_at: '2025-03-30T15:52:00.000Z',
        from_me: false,
        source: 'phone',
        connected_phone: null,
        data: {
          chat: {
            chat_id: await chatIdForPhone(seed.ctx.instanceId, '+5511900001111'),
            type: 'user',
            phone: '+5511900001111',
            name: 'Contato Exemplo',
          },
          message: { type: 'text', text: 'Olá! Gostaria de saber o status do meu pedido.' },
        },
      });
      expect((event?.data.message as { id: string } | undefined)?.id).toMatch(
        /^msg_[A-Za-z0-9]{22}$/,
      );
    });

    it('imagem, áudio e reação no formato do corpo de envio', async () => {
      const seed = await newInstance(tenantA);
      const events = await run(
        seed,
        'messages.upsert.image',
        'messages.upsert.audio',
        'messages.upsert.from-me',
        'messages.upsert.reaction',
      );
      expect(events.map((e) => e.type)).toEqual([
        'message.received',
        'message.received',
        'message.sent',
        'message.received',
      ]);
      expect(events[0]?.data.message).toMatchObject({
        type: 'image',
        image: { mime_type: 'image/jpeg', caption: 'Foto do produto' },
      });
      expect(events[1]?.data.message).toMatchObject({
        type: 'audio',
        audio: { mime_type: 'audio/ogg; codecs=opus', seconds: 12, voice: true },
      });
      // A reação aponta para o mesmo `msg_...` da mensagem enviada.
      expect(events[3]?.data.message).toMatchObject({
        type: 'reaction',
        reaction: { message_id: events[2]?.data.message_id, emoji: '👍' },
      });
    });

    it('grupo: chat do grupo, autor em sender e resposta em reply_to', async () => {
      const seed = await newInstance(tenantA);
      const [original, groupMessage] = await run(
        seed,
        'messages.upsert.text',
        'messages.upsert.group',
      );
      expect(groupMessage?.data).toMatchObject({
        chat: { type: 'group', phone: null, name: null },
        sender: {
          chat_id: await chatIdForPhone(seed.ctx.instanceId, '+5511900003333'),
          phone: '+5511900003333',
          name: 'Participante Exemplo',
        },
        message: {
          type: 'text',
          text: 'Bom dia, grupo!',
          reply_to: (original?.data.message as { id: string } | undefined)?.id,
        },
      });
    });
  });

  describe('dedupe por key.id', () => {
    it('a mesma mensagem duas vezes gera um evento só', async () => {
      const seed = await newInstance(tenantA);
      const events = await run(seed, 'messages.upsert.text', 'messages.upsert.text');
      expect(events.map((e) => e.type)).toEqual(['message.received']);
    });

    it('undecryptable não publica; a cópia recovered vira message.received uma vez', async () => {
      const seed = await newInstance(tenantA);
      const events = await run(
        seed,
        'messages.undecryptable',
        'messages.upsert.recovered',
        'messages.upsert.recovered',
      );
      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({
        type: 'message.received',
        data: { message: { type: 'text', text: 'Mensagem que chegou na segunda cópia.' } },
      });
    });

    it('messages.set só registra: não publica e não repete o que já chegou ao vivo', async () => {
      const seed = await newInstance(tenantA);
      const events = await run(seed, 'messages.upsert.text', 'messages.set', 'messages.set.latest');
      expect(events.map((e) => e.type)).toEqual(['message.received']);
      const [row] = await db.withTenant(seed.ctx.tenantId, (tx) =>
        tx.query<{ n: number }>(
          `SELECT count(*)::int AS n FROM provider_messages
            WHERE tenant_id = $1 AND instance_id = $2 AND state = 'history'`,
          [seed.ctx.tenantId, seed.ctx.instanceId],
        ),
      );
      expect(row?.n).toBe(1);
    });

    it('reprocessar a mesma entrega (retry da fila) repete os mesmos evt_ e msg_', async () => {
      const seed = await newInstance(tenantA);
      const sink = new MemorySink();
      const message = ingress(seed.ref, 'messages.upsert.text');
      sink.failNext = true;
      await expect(processIngressEvent(deps(sink), message)).rejects.toThrow('destino fora');
      await processIngressEvent(deps(sink), message);
      // A falha desfez a transação: o dedupe não engoliu a mensagem, e os ids se repetem.
      expect(sink.delivered.map((d) => d.event)).toEqual(sink.rejected);
      expect(sink.rejected[0]?.id).toMatch(/^evt_[A-Za-z0-9]{22}$/);
      // Já entregue: a mesma entrega de novo não publica nada.
      const again = new MemorySink();
      await processIngressEvent(deps(again), message);
      expect(again.delivered).toHaveLength(0);
    });
  });

  describe('LID e telefone (D-19)', () => {
    it('contato só por LID: phone null; quando o número aparece, mesmo chat_id', async () => {
      const seed = await newInstance(tenantA);
      const [lidOnly, withPhone] = await run(
        seed,
        'messages.upsert.lid-only',
        'messages.upsert.lid-with-phone',
      );
      const first = lidOnly?.data.chat as { chat_id: string; phone: string | null };
      expect(first.phone).toBeNull();
      expect(withPhone?.data.chat).toEqual({
        chat_id: first.chat_id,
        type: 'user',
        phone: '+5511900002222',
        name: 'Contato Sem Número',
      });
    });

    it('contacts.upsert ensina o mapeamento sem publicar evento', async () => {
      const seed = await newInstance(tenantA);
      const events = await run(seed, 'messages.upsert.lid-only', 'contacts.upsert');
      expect(events).toHaveLength(1);
      const chatId = (events[0]?.data.chat as { chat_id: string } | undefined)?.chat_id ?? '';
      const found = await db.withTenant(seed.ctx.tenantId, (tx) => findChat(tx, seed.ctx, chatId));
      expect(found?.chat.phone).toBe('+5511900002222');
      // Para responder, o endereço passa a ser o do telefone.
      expect(found?.address).toBe('5511900002222@s.whatsapp.net');
    });

    it('LID e telefone vistos separados viram uma conversa: a mais antiga fica', async () => {
      const seed = await newInstance(tenantA);
      const byLid = fixture('messages.upsert.lid-only');
      const byPhone = fixture('messages.upsert.lid-with-phone');
      const phoneOnly = structuredClone(byPhone) as { data: { key: Record<string, unknown> } };
      delete phoneOnly.data.key.remoteLid;
      phoneOnly.data.key.id = '3EB0EXEMPLOSOTELEFONE';

      const sink = new MemorySink();
      await processIngressEvent(deps(sink), ingress(seed.ref, 'lid', byLid));
      await processIngressEvent(deps(sink), ingress(seed.ref, 'phone', phoneOnly));
      const [a, b] = sink.delivered.map((d) => (d.event.data.chat as { chat_id: string }).chat_id);
      expect(a).not.toBe(b);

      // Agora os dois juntos: funde na mais antiga (a do LID).
      await processIngressEvent(deps(sink), ingress(seed.ref, 'both', byPhone));
      const merged = sink.delivered.at(-1)?.event.data.chat as { chat_id: string };
      expect(merged.chat_id).toBe(a);
      // O chat_id fundido continua resolvendo, para a conversa certa.
      const viaOld = await db.withTenant(seed.ctx.tenantId, (tx) =>
        findChat(tx, seed.ctx, b as string),
      );
      expect(viaOld?.chat.chat_id).toBe(a);
      expect(viaOld?.chat.phone).toBe('+5511900002222');
    });
  });

  describe('eco fromMe e status (D-122.3)', () => {
    it('envio da API: eco confirma message.sent com o msg_ e a source do envio', async () => {
      const seed = await newInstance(tenantA);
      const chatId = await chatIdForPhone(seed.ctx.instanceId, '+5511900001111');
      await db.withTenant(seed.ctx.tenantId, (tx) =>
        registerOutgoing(tx, seed.ctx, {
          messageId: API_MSG,
          providerMessageId: '3EB0EXEMPLOENVIADA0001',
          chatId,
          source: 'mcp',
        }),
      );
      const events = await run(
        seed,
        'messages.upsert.from-me',
        'messages.upsert.from-me',
        'messages.update.delivered',
        'messages.update.read',
        'messages.update.delivered',
      );
      expect(events.map((e) => [e.type, e.data.status, e.source, e.from_me])).toEqual([
        ['message.sent', 'sent', 'mcp', true],
        ['message.status', 'delivered', 'mcp', true],
        ['message.status', 'read', 'mcp', true],
      ]);
      for (const event of events) {
        expect(event.data.message_id).toBe(API_MSG);
      }
      expect(events[0]?.data.chat).toMatchObject({ chat_id: chatId });
    });

    it('status fora de ordem: read antes de delivered não regride', async () => {
      const seed = await newInstance(tenantA);
      const events = await run(
        seed,
        'messages.upsert.from-me',
        'messages.update.read',
        'messages.update.delivered',
      );
      expect(events.map((e) => [e.type, e.data.status])).toEqual([
        ['message.sent', 'sent'],
        ['message.status', 'read'],
      ]);
    });

    it('entregue antes do eco: sent sai primeiro, depois o status', async () => {
      const seed = await newInstance(tenantA);
      await db.withTenant(seed.ctx.tenantId, (tx) =>
        registerOutgoing(tx, seed.ctx, {
          messageId: 'msg_EnvioDaApi000000000002',
          providerMessageId: '3EB0EXEMPLOENVIADA0001',
          chatId: 'chat_0000000000000000000000',
          source: 'api',
        }),
      );
      const events = await run(seed, 'messages.update.delivered', 'messages.upsert.from-me');
      expect(events.map((e) => [e.type, e.data.status])).toEqual([
        ['message.sent', 'sent'],
        ['message.status', 'delivered'],
      ]);
    });

    it('status só com o LID fica na conversa do telefone para onde o envio foi', async () => {
      const seed = await newInstance(tenantA);
      const phoneChat = await chatIdForPhone(seed.ctx.instanceId, '+5511900001111');
      await outgoingRecorder(() => db)(
        { tenantId: seed.ctx.tenantId },
        { id: seed.ctx.instanceId, projectId: seed.ctx.projectId, mode: 'live' },
        {
          messageId: 'msg_EnvioDaApi000000000009',
          providerMessageId: '3EB0EXEMPLOENVIADA0001',
          chatId: phoneChat,
          phone: '+5511900001111',
        },
      );
      const payload = fixture('messages.update.delivered') as { data: Record<string, unknown> };
      const sink = new MemorySink();
      await processIngressEvent(
        deps(sink),
        ingress(seed.ref, '', {
          ...payload,
          data: { ...payload.data, remoteJid: '100000000000002@lid' },
        }),
      );
      expect(sink.delivered.map(({ event }) => [event.type, event.data.chat])).toEqual([
        ['message.sent', expect.objectContaining({ chat_id: phoneChat, phone: '+5511900001111' })],
        ['message.status', expect.objectContaining({ chat_id: phoneChat })],
      ]);
      const chats = await db.withTenant(seed.ctx.tenantId, (tx) =>
        tx.query('SELECT lid FROM chats WHERE tenant_id = $1 AND instance_id = $2', [
          seed.ctx.tenantId,
          seed.ctx.instanceId,
        ]),
      );
      expect(chats).toEqual([{ lid: '100000000000002@lid' }]);
    });

    it('status desconhecido não publica e deixa só o nome dele no log', async () => {
      const seed = await newInstance(tenantA);
      const payload = fixture('messages.update.delivered') as { data: Record<string, unknown> };
      const sink = new MemorySink();
      await processIngressEvent(
        deps(sink),
        ingress(seed.ref, '', { ...payload, data: { ...payload.data, status: 'SERVER_ACK' } }),
      );
      expect(sink.delivered).toHaveLength(0);
      const entry = logs.at(-1);
      expect(entry?.status_hint).toContain('status=SERVER_ACK');
      expect(JSON.stringify(entry)).not.toMatch(/5511|3EB0|@/);
    });

    it('eco sem envio registrado: mensagem do celular, source phone, com o conteúdo', async () => {
      const seed = await newInstance(tenantA);
      const [event] = await run(seed, 'messages.upsert.from-phone');
      expect(event).toMatchObject({
        type: 'message.sent',
        from_me: true,
        source: 'phone',
        data: { status: 'sent', message: { type: 'text', text: 'Respondi pelo celular.' } },
      });
    });

    it('sem eco em 60 s e número fora: message.failed uma vez; eco atrasado ainda confirma o sent', async () => {
      const seed = await newInstance(tenantA);
      const chatId = await chatIdForPhone(seed.ctx.instanceId, '+5511900001111');
      await run(seed, 'messages.upsert.text');
      await db.withTenant(seed.ctx.tenantId, (tx) =>
        registerOutgoing(tx, seed.ctx, {
          messageId: 'msg_EnvioSemEco00000000001',
          providerMessageId: '3EB0EXEMPLOENVIADA0001',
          chatId,
          source: 'api',
        }),
      );
      await db.withTenant(seed.ctx.tenantId, (tx) =>
        tx.query(`UPDATE instances SET status = 'disconnected' WHERE tenant_id = $1 AND id = $2`, [
          seed.ctx.tenantId,
          seed.ctx.instanceId,
        ]),
      );
      const sink = new MemorySink();
      const early = await settleWithoutEcho(db, sink, seed.ctx, '3EB0EXEMPLOENVIADA0001');
      expect(early).toBe(false);
      const later = new Date(Date.now() + ECHO_TIMEOUT_MS + 1_000);
      expect(await settleWithoutEcho(db, sink, seed.ctx, '3EB0EXEMPLOENVIADA0001', later)).toBe(
        true,
      );
      expect(await settleWithoutEcho(db, sink, seed.ctx, '3EB0EXEMPLOENVIADA0001', later)).toBe(
        false,
      );
      const failed = sink.delivered[0]?.event;
      expect(validateEvent(failed), JSON.stringify(validateEvent.errors)).toBe(true);
      expect(failed).toMatchObject({
        type: 'message.failed',
        source: 'api',
        data: {
          message_id: 'msg_EnvioSemEco00000000001',
          status: 'failed',
          chat: { chat_id: chatId, phone: '+5511900001111' },
          error: { code: 'provider_unavailable' },
        },
      });

      const [late] = await run(seed, 'messages.upsert.from-me');
      expect(late).toMatchObject({ type: 'message.sent', source: 'api' });
    });

    it('sem eco em 60 s com o número conectado: message.sent, e a entrega chega depois', async () => {
      const seed = await newInstance(tenantA);
      const chatId = await chatIdForPhone(seed.ctx.instanceId, '+5511900001111');
      await run(seed, 'messages.upsert.text');
      await db.withTenant(seed.ctx.tenantId, (tx) =>
        registerOutgoing(tx, seed.ctx, {
          messageId: 'msg_EnvioSemEco00000000002',
          providerMessageId: '3EB0EXEMPLOENVIADA0001',
          chatId,
          source: 'api',
        }),
      );
      const sink = new MemorySink();
      const later = new Date(Date.now() + ECHO_TIMEOUT_MS + 1_000);
      expect(await settleWithoutEcho(db, sink, seed.ctx, '3EB0EXEMPLOENVIADA0001', later)).toBe(
        true,
      );
      const sent = sink.delivered[0]?.event;
      expect(validateEvent(sent), JSON.stringify(validateEvent.errors)).toBe(true);
      expect(sent).toMatchObject({
        type: 'message.sent',
        data: { message_id: 'msg_EnvioSemEco00000000002', status: 'sent' },
      });
      expect(sent?.data.error).toBeUndefined();

      // O corpo real da entrega vem sem `fromMe`.
      const payload = fixture('messages.update.delivered') as { data: Record<string, unknown> };
      const { fromMe: _absent, ...data } = payload.data;
      const after = new MemorySink();
      await processIngressEvent(deps(after), ingress(seed.ref, '', { ...payload, data }));
      expect(after.delivered.map(({ event }) => [event.type, event.data.status])).toEqual([
        ['message.status', 'delivered'],
      ]);
    });
  });

  describe('edição, apagar e grupos', () => {
    it('edição e apagar usam o msg_ da mensagem original', async () => {
      const seed = await newInstance(tenantA);
      const [received, edited, deleted] = await run(
        seed,
        'messages.upsert.text',
        'messages.edited',
        'messages.delete',
      );
      const id = (received?.data.message as { id: string } | undefined)?.id;
      expect(edited).toMatchObject({
        type: 'message.edited',
        from_me: false,
        data: { message: { id, type: 'text', text: 'Texto editado' } },
      });
      expect(deleted).toMatchObject({ type: 'message.deleted', data: { message_id: id } });
    });

    it('participantes: LID e telefone unificados; autor só por LID fica sem phone', async () => {
      const seed = await newInstance(tenantA);
      const [event] = await run(seed, 'group-participants.update');
      expect(event).toMatchObject({
        type: 'group.participants_changed',
        from_me: null,
        source: null,
        data: {
          chat: { type: 'group' },
          action: 'promote',
          participants: [
            {
              chat_id: await chatIdForPhone(seed.ctx.instanceId, '+5511900003333'),
              phone: '+5511900003333',
            },
          ],
          author: { type: 'user', phone: null },
        },
      });
    });

    it('ligação (D-119) não vira evento', async () => {
      const seed = await newInstance(tenantA);
      expect(await run(seed, 'call.offer')).toEqual([]);
    });
  });

  describe('conexão (D-93.7, D-93.12)', () => {
    it('connected, queda com reason unknown e repetições sem evento', async () => {
      const seed = await newInstance(tenantA);
      const events = await run(
        seed,
        'connection.update.open',
        'connection.update.open',
        'messages.upsert.text',
        'connection.update.close',
        'connection.update.close',
      );
      expect(events.map((e) => [e.type, e.connected_phone, e.data])).toEqual([
        ['instance.connected', '+5511900009999', { phone: '+5511900009999' }],
        ['message.received', '+5511900009999', expect.anything()],
        ['instance.disconnected', null, { reason: 'unknown' }],
      ]);
      expect(logs).toContainEqual(
        expect.objectContaining({ event: 'events_disconnect_code', disconnect_code: 408 }),
      );
    });

    it('outro wuid na mesma instância: instance.phone_changed e depois connected', async () => {
      const seed = await newInstance(tenantA);
      const events = await run(
        seed,
        'connection.update.open',
        'connection.update.close',
        'connection.update.open-other-number',
      );
      expect(events.map((e) => [e.type, e.connected_phone, e.data])).toEqual([
        ['instance.connected', '+5511900009999', { phone: '+5511900009999' }],
        ['instance.disconnected', null, { reason: 'unknown' }],
        [
          'instance.phone_changed',
          '+5511900008888',
          { previous_phone: '+5511900009999', phone: '+5511900008888' },
        ],
        ['instance.connected', '+5511900008888', { phone: '+5511900008888' }],
      ]);
    });

    it('reconectar o mesmo número não gera phone_changed', async () => {
      const seed = await newInstance(tenantA);
      const events = await run(
        seed,
        'connection.update.open',
        'connection.update.close',
        'connection.update.open',
      );
      expect(events.map((e) => e.type)).toEqual([
        'instance.connected',
        'instance.disconnected',
        'instance.connected',
      ]);
    });
  });

  describe('tenant e fila', () => {
    it('o tenant B não vê o estado do tenant A (RLS e filtro por tenant)', async () => {
      const a = await newInstance(tenantA);
      const b = await newInstance(tenantB);
      await run(a, 'messages.upsert.text', 'connection.update.open');
      await run(b, 'messages.upsert.text');
      for (const table of ['chats', 'provider_messages', 'instance_connections']) {
        const rows = await db.withTenant(tenantB.tenantId, (tx) =>
          tx.query<{ tenant_id: string }>(`SELECT tenant_id FROM ${table}`),
        );
        expect(rows.every((r) => r.tenant_id === tenantB.tenantId)).toBe(true);
      }
      const chatA = await chatIdForPhone(a.ctx.instanceId, '+5511900001111');
      const crossed = await db.withTenant(tenantB.tenantId, (tx) =>
        findChat(tx, { ...a.ctx, tenantId: tenantB.tenantId }, chatA),
      );
      expect(crossed).toBeNull();
    });

    it('instância desconhecida, de teste ou mensagem inválida: confirma sem evento', async () => {
      const sink = new MemorySink();
      const testSeed = await newInstance(tenantA, 'test');
      expect(
        await processIngressEvent(deps(sink), ingress('zp_naoexiste', 'messages.upsert.text')),
      ).toBe('unknown_instance');
      expect(
        await processIngressEvent(deps(sink), ingress(testSeed.ref, 'messages.upsert.text')),
      ).toBe('test_instance');
      expect(await processIngressEvent(deps(sink), { v: 2 })).toBe('invalid_message');
      expect(sink.delivered).toEqual([]);
    });

    it('corpo grande no R2: lê, traduz e apaga; sumido conta como já consumido', async () => {
      const seed = await newInstance(tenantA);
      const sink = new MemorySink();
      const store = new Map<string, string>();
      const bucket: ConsumerDeps['bucket'] = {
        async get(key) {
          const text = store.get(key);
          return text === undefined ? null : { text: async () => text };
        },
        async delete(key) {
          store.delete(key);
        },
      };
      const key = `ingress-payloads/${seed.ref}/ing_grande.json`;
      store.set(key, JSON.stringify(fixture('messages.upsert.text')));
      const { payload: _, ...base } = ingress(seed.ref, 'messages.upsert.text');
      const message: IngressEvent = { ...base, payload_key: key };
      expect(await processIngressEvent(deps(sink, bucket), message)).toBe('processed');
      expect(sink.delivered).toHaveLength(1);
      expect(store.has(key)).toBe(false);
      expect(await processIngressEvent(deps(sink, bucket), message)).toBe('payload_missing');
    });

    it('lote: sucesso confirma, falha temporária volta para a fila', async () => {
      const seed = await newInstance(tenantA);
      const sink = new MemorySink();
      sink.failNext = true;
      const calls: string[] = [];
      const message = (body: unknown, name: string) => ({
        body,
        ack: () => calls.push(`ack:${name}`),
        retry: () => calls.push(`retry:${name}`),
      });
      await handleIngressBatch(
        {
          messages: [
            message(ingress(seed.ref, 'messages.upsert.text'), 'texto'),
            message(ingress(seed.ref, 'messages.upsert.image'), 'imagem'),
          ],
        },
        deps(sink),
      );
      expect(calls).toEqual(['retry:texto', 'ack:imagem']);
    });

    it('inspetor ao vivo (F2-12): depois do commit, no DO do tenant + projeto do evento', async () => {
      const a = await newInstance(tenantA);
      const b = await newInstance(tenantB);
      const published: { name: string; event: WebhookEvent }[] = [];
      const live: LiveNamespace = {
        idFromName: (name) => name,
        get: (id) => ({
          fetch: async (request: Request) => {
            published.push({ name: String(id), event: (await request.json()) as WebhookEvent });
            return Response.json({ listeners: 1 });
          },
        }),
      };
      const sink = new MemorySink();
      const message = ingress(a.ref, 'messages.upsert.text');

      // Transação desfeita: o painel não vê nada.
      sink.failNext = true;
      await expect(processIngressEvent({ ...deps(sink), live }, message)).rejects.toThrow();
      expect(published).toHaveLength(0);

      await processIngressEvent({ ...deps(sink), live }, message);
      await processIngressEvent({ ...deps(sink), live }, ingress(b.ref, 'messages.upsert.text'));
      expect(published.map((p) => p.event)).toEqual(sink.delivered.map((d) => d.event));
      const ofA = published.filter(
        (p) => p.event.instance_id === toPublicId('inst', a.ctx.instanceId),
      );
      const ofB = published.filter(
        (p) => p.event.instance_id === toPublicId('inst', b.ctx.instanceId),
      );
      expect(ofA.length).toBeGreaterThan(0);
      expect(ofB.length).toBeGreaterThan(0);
      // O tenant B não vê o tenant A: cada evento vai só para o DO do próprio par.
      for (const p of ofA) expect(p.name).toBe(liveObjectName(a.ctx.tenantId, a.ctx.projectId));
      for (const p of ofB) expect(p.name).toBe(liveObjectName(b.ctx.tenantId, b.ctx.projectId));
    });

    it('entrega da F2-10: cria a entrega e enfileira na mesma transação; fila fora desfaz tudo', async () => {
      const owner = await seedTenant('Conta com webhook');
      const seed = await newInstance(owner);
      await db.withTenant(owner.tenantId, (tx) =>
        tx.query(
          `INSERT INTO webhook_endpoints
             (tenant_id, project_id, mode, url, secret_ciphertext, secret_prefix, created_at)
           VALUES ($1, $2, 'live', 'https://cliente.exemplo/webhook', 'v1:aXY=:Y2lmcmFkbw==',
                   'whsec_test', '2020-01-01T00:00:00Z')`,
          [owner.tenantId, owner.projectId],
        ),
      );
      const sent: WebhookQueueMessage[] = [];
      let down = true;
      const queue: WebhookQueue = {
        send: async (body) => {
          sent.push(body);
        },
        sendBatch: async (messages) => {
          if (down) throw new Error('fila fora');
          for (const m of messages) sent.push(m.body);
        },
      };
      const deliveries = () =>
        db.withTenant(owner.tenantId, (tx) =>
          tx.query<{ id: string; event_id: string; event_type: string; status: string }>(
            `SELECT id, event_id, event_type, status FROM webhook_deliveries WHERE tenant_id = $1`,
            [owner.tenantId],
          ),
        );
      const message = ingress(seed.ref, 'messages.upsert.text');

      await expect(processIngressEvent(deps(webhookSink(queue)), message)).rejects.toThrow(
        'fila fora',
      );
      expect(await deliveries()).toEqual([]);

      down = false;
      expect(await processIngressEvent(deps(webhookSink(queue)), message)).toBe('processed');
      const rows = await deliveries();
      expect(rows).toEqual([
        expect.objectContaining({ event_type: 'message.received', status: 'pending' }),
      ]);
      expect(rows[0]?.event_id).toMatch(/^evt_[A-Za-z0-9]{22}$/);
      expect(sent).toEqual([
        expect.objectContaining({
          kind: 'deliver',
          tenant_id: owner.tenantId,
          delivery_id: String(rows[0]?.id),
          attempt: 0,
        }),
      ]);

      // A mesma entrega de novo (at-least-once): nenhuma entrega nova.
      await processIngressEvent(deps(webhookSink(queue)), message);
      expect(await deliveries()).toHaveLength(1);
      expect(sent).toHaveLength(1);
    });

    it('log só com metadados: sem telefone, nome, JID ou texto', () => {
      const text = JSON.stringify(logs);
      expect(text).not.toMatch(/5511900|@s\.whatsapp|@lid|Contato|pedido/);
    });
  });
});
