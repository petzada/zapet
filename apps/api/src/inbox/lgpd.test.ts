// "Pronto quando" da F3-08: apagar e exportar os dados de um contato (D-63) e a Inbox desligada
// por instância, com o payload mascarado no log de entregas (D-93.11). App inteiro (Hono) contra
// o Postgres local (PGlite) na role da aplicação (RLS valendo); toda resposta JSON é validada
// contra a OpenAPI. A máscara é provada pela entrega real (fila → `deliverWebhook` → receptor
// falso): o receptor recebe o evento inteiro e o log guarda só os metadados do envelope.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { IngressEvent, WebhookEvent } from '@zapet/contracts';
import { createDb, type Db, type TenantTx } from '@zapet/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { type LocalDatabase, startLocalDatabase } from '../auth/testing/harness.js';
import type { Env } from '../env.js';
import { processIngressEvent } from '../events/consumer.js';
import { chatIdForPhone } from '../events/ids.js';
import { type EventSink, webhookSink } from '../events/sink.js';
import { fromPublicId, toPublicId } from '../ids.js';
import { createApiKey } from '../keys/store.js';
import type { MediaBucket, MediaObject } from '../media/config.js';
import { registerReceivedMedia } from '../media/store.js';
import { schema } from '../test/openapi.js';
import { deliverWebhook } from '../webhooks/deliver.js';
import type { DeliverMessage, WebhookQueue, WebhookQueueMessage } from '../webhooks/queue.js';
import { createEndpoint } from '../webhooks/store.js';
import { recordInbox } from './record.js';

const BASE = 'http://localhost:8787';
const FIXTURES = fileURLToPath(
  new URL('../../../../packages/provider/src/testing/fixtures/whatsmiau/', import.meta.url).href,
);
const HOUR = 60 * 60 * 1000;
const SECRETS_KEY = `${crypto.randomUUID()}${crypto.randomUUID()}`;
/** Telefone do contato da fixture `messages.upsert.text`. */
const FIXTURE_PHONE = '+5511900001111';
const FIXTURE_TEXT = 'Olá! Gostaria de saber o status do meu pedido.';

interface Owner {
  tenantId: string;
  projectId: string;
}

interface Instance extends Owner {
  instanceId: string;
  publicId: string;
  ref: string;
}

interface DeliveryRow {
  id: string;
  status: string;
  payload: unknown;
}

/** O `data` do envelope guardado no log de entregas. */
function dataOf(row: DeliveryRow | undefined): unknown {
  return (row?.payload as { data?: unknown } | undefined)?.data;
}

function fixture(name: string, at: Date): Record<string, unknown> {
  const text = readFileSync(join(FIXTURES, `${name}.json`), 'utf8');
  return JSON.parse(text, (key, value) =>
    key === 'messageTimestamp' ? Math.floor(at.getTime() / 1000) : value,
  );
}

/** Fila em memória: guarda as mensagens `deliver` para a entrega rodar no teste. */
class MemoryQueue implements WebhookQueue {
  readonly sent: WebhookQueueMessage[] = [];
  async send(body: WebhookQueueMessage) {
    this.sent.push(structuredClone(body));
  }
  async sendBatch(messages: Iterable<{ body: WebhookQueueMessage }>) {
    for (const m of messages) await this.send(m.body);
  }
}

/** R2 em memória: só o que a LGPD usa de verdade é `delete`. */
class MemoryBucket implements MediaBucket {
  readonly objects = new Set<string>();
  async put(key: string): Promise<void> {
    this.objects.add(key);
  }
  async get(): Promise<MediaObject | null> {
    return null;
  }
  async head(key: string): Promise<{ size: number } | null> {
    return this.objects.has(key) ? { size: 1 } : null;
  }
  async delete(keys: string | string[]): Promise<void> {
    for (const key of Array.isArray(keys) ? keys : [keys]) this.objects.delete(key);
  }
}

const noSink: EventSink = { deliver: async () => {} };
let refCounter = 0;
let ingressCounter = 0;
let messageCounter = 0;

function messageId(): string {
  messageCounter += 1;
  return `msg_Lgpd${String(messageCounter).padStart(18, '0')}`;
}

describe('LGPD por contato e Inbox desligada (F3-08)', () => {
  let local: LocalDatabase;
  let db: Db;
  let env: Env;
  const app = createApp({
    reporter: { bindRequest: () => {}, capture: () => {} },
    logger: () => {},
  });

  let ownerA: Owner;
  let ownerB: Owner;
  let liveKeyA: string;
  let liveKeyB: string;
  const bucket = new MemoryBucket();

  const validateExport = schema('InboxChatExport');
  const validateDeletion = schema('InboxChatDeletion');
  const validateSettings = schema('InboxSettings');
  const validateMessages = schema('InboxMessageList');
  const validateProblem = schema('Problem');

  const call = (key: string, method: string, path: string, body?: unknown) =>
    app.request(
      new Request(new URL(path, BASE), {
        method,
        headers: {
          Authorization: `Bearer ${key}`,
          ...(body !== undefined && { 'Content-Type': 'application/json' }),
        },
        ...(body !== undefined && { body: JSON.stringify(body) }),
      }),
      undefined,
      env,
    );

  async function ok<T>(res: Response, validate: ReturnType<typeof schema>): Promise<T> {
    const body = (await res.json()) as T;
    expect(res.status, JSON.stringify(body)).toBe(200);
    expect(validate(body), JSON.stringify(validate.errors)).toBe(true);
    return body;
  }

  async function problem(res: Response, status: number, code: string) {
    expect(res.status).toBe(status);
    expect(res.headers.get('Content-Type')).toContain('application/problem+json');
    const body = await res.json();
    expect(validateProblem(body), JSON.stringify(validateProblem.errors)).toBe(true);
    expect(body).toMatchObject({ code });
  }

  async function messageTexts(instance: Instance, query = ''): Promise<string[]> {
    const res = await call(liveKeyA, 'GET', `/v1/instances/${instance.publicId}/messages${query}`);
    const body = await ok<{ data: { text?: string }[] }>(res, validateMessages);
    return body.data.map((m) => m.text ?? '');
  }

  async function seedOwner(name: string): Promise<Owner> {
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

  async function newInstance(owner: Owner): Promise<Instance> {
    refCounter += 1;
    const ref = `zp_01JZLGPD${String(refCounter).padStart(17, '0')}`;
    const instanceId = await db.withTenant(owner.tenantId, async (tx) => {
      const [row] = await tx.query<{ id: string }>(
        `INSERT INTO instances (tenant_id, project_id, mode, name, provider_instance_name, status)
         VALUES ($1, $2, 'live', 'Loja', $3, 'connected') RETURNING id`,
        [owner.tenantId, owner.projectId, ref],
      );
      return String(row?.id);
    });
    return { ...owner, instanceId, publicId: toPublicId('inst', instanceId), ref };
  }

  async function newChat(
    instance: Instance,
    phone: string,
    extra: { name?: string; type?: 'user' | 'group'; mergedInto?: string } = {},
  ): Promise<string> {
    const id = await chatIdForPhone(instance.instanceId, phone);
    const type = extra.type ?? 'user';
    await db.withTenant(instance.tenantId, (tx) =>
      tx.query(
        `INSERT INTO chats (tenant_id, instance_id, id, type, phone, address, name, merged_into)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [
          instance.tenantId,
          instance.instanceId,
          id,
          type,
          type === 'user' && !extra.mergedInto ? phone : null,
          `${phone.slice(1)}@${type === 'group' ? 'g.us' : 's.whatsapp.net'}`,
          extra.name ?? null,
          extra.mergedInto ?? null,
        ],
      ),
    );
    return id;
  }

  function event(
    instance: Instance,
    type: WebhookEvent['type'],
    at: Date,
    data: Record<string, unknown>,
  ): WebhookEvent {
    return {
      id: `evt_${crypto.randomUUID().replaceAll('-', '').slice(0, 22)}`,
      type,
      created_at: at.toISOString(),
      livemode: true,
      project_id: toPublicId('proj', instance.projectId),
      instance_id: instance.publicId,
      connected_phone: null,
      api_version: 'v1',
      from_me: type !== 'message.received',
      source: 'phone',
      redelivered: false,
      data,
    };
  }

  function received(
    instance: Instance,
    chatId: string,
    at: Date,
    text: string,
    sender?: string,
  ): WebhookEvent {
    const id = messageId();
    return event(instance, 'message.received', at, {
      chat: { chat_id: chatId, type: sender ? 'group' : 'user', phone: null, name: null },
      ...(sender && { sender: { chat_id: sender, type: 'user', phone: null, name: null } }),
      message: { id, type: 'text', text },
    });
  }

  async function record(instance: Instance, events: WebhookEvent[]) {
    return db.withTenant(instance.tenantId, (tx: TenantTx) =>
      recordInbox(tx, instance.tenantId, events),
    );
  }

  /** Entrega do fornecedor pelo consumidor da fila, como em produção. */
  async function ingest(
    instance: Instance,
    name: string,
    at: Date,
    sink: EventSink = noSink,
  ): Promise<void> {
    ingressCounter += 1;
    const payload = fixture(name, at);
    const message: IngressEvent = {
      v: 1,
      id: `ing_LGPD${String(ingressCounter).padStart(22, '0')}`,
      received_at: at.toISOString(),
      source: 'whatsmiau',
      instance_ref: instance.ref,
      provider_event: String(payload.event),
      payload,
      media: [],
    };
    const outcome = await processIngressEvent(
      { db, bucket: null, sink, logger: () => {} },
      message,
    );
    expect(outcome).toBe('processed');
  }

  /** Foto recebida pelo consumidor da fila, com a cópia no R2 anunciada pelo ingress. */
  async function ingestImage(instance: Instance, at: Date): Promise<string> {
    ingressCounter += 1;
    const id = `ing_LGPD${String(ingressCounter).padStart(22, '0')}`;
    const key = `inbound-media/${instance.ref}/${id}/0`;
    await bucket.put(key);
    const payload = fixture('messages.upsert.image', at);
    const outcome = await processIngressEvent(
      { db, bucket: null, sink: noSink, logger: () => {} },
      {
        v: 1,
        id,
        received_at: at.toISOString(),
        source: 'whatsmiau',
        instance_ref: instance.ref,
        provider_event: String(payload.event),
        payload,
        media: [{ index: 0, key, mime_type: 'image/jpeg' }],
      },
    );
    expect(outcome).toBe('processed');
    return key;
  }

  /** Mídia recebida gravada direto (com o objeto no R2): devolve o `med_...` e a chave. */
  async function seedMedia(
    instance: Instance,
    at: Date,
    chats: { chatId?: string | null; senderChatId?: string | null } = {},
  ): Promise<{ id: string; key: string }> {
    const key = `inbound-media/${instance.ref}/${crypto.randomUUID()}/0`;
    await bucket.put(key);
    const id = await db.withTenant(instance.tenantId, (tx) =>
      registerReceivedMedia(
        tx,
        { ...instance, mode: 'live' },
        {
          key,
          kind: 'image',
          mimeType: 'image/jpeg',
          filename: null,
          receivedAt: at.toISOString(),
          chatId: chats.chatId ?? null,
          senderChatId: chats.senderChatId ?? null,
        },
      ),
    );
    return { id: String(id), key };
  }

  /** As `med_...` que ainda existem na instância. */
  async function mediaLeft(instance: Instance): Promise<string[]> {
    const rows = await db.withTenant(instance.tenantId, (tx) =>
      tx.query<{ id: string }>('SELECT id FROM media WHERE tenant_id = $1 AND instance_id = $2', [
        instance.tenantId,
        instance.instanceId,
      ]),
    );
    return rows.map((row) => toPublicId('med', row.id)).sort();
  }

  /** Grava uma entrega de webhook direto no banco, no mesmo formato da fila (`webhooks/queue.ts`). */
  async function seedDelivery(
    owner: Owner,
    endpointId: string,
    payload: WebhookEvent,
    status: string,
  ): Promise<string> {
    return db.withTenant(owner.tenantId, async (tx) => {
      const [row] = await tx.query<{ id: string }>(
        `INSERT INTO webhook_deliveries
           (tenant_id, endpoint_id, event_id, event_type, event_created_at, payload, status)
         VALUES ($1, $2, $3, $4, $5, $6::json, $7) RETURNING id`,
        [
          owner.tenantId,
          endpointId,
          payload.id,
          payload.type,
          payload.created_at,
          JSON.stringify(payload),
          status,
        ],
      );
      return String(row?.id);
    });
  }

  async function deliveries(owner: Owner): Promise<DeliveryRow[]> {
    return db.withTenant(owner.tenantId, async (tx) => {
      const rows = await tx.query<{ id: string; status: string; payload: unknown }>(
        'SELECT id, status, payload FROM webhook_deliveries WHERE tenant_id = $1',
        [owner.tenantId],
      );
      return rows.map((row) => ({
        id: row.id,
        status: row.status,
        payload: typeof row.payload === 'string' ? JSON.parse(row.payload) : row.payload,
      }));
    });
  }

  /** O endpoint de produção da conta (um por projeto e modo, D-80), criado na 1ª vez. */
  async function endpointFor(owner: Owner): Promise<string> {
    const existing = () =>
      db.withTenant(owner.tenantId, (tx) =>
        tx.query<{ id: string }>(
          `SELECT id FROM webhook_endpoints WHERE tenant_id = $1 AND mode = 'live'`,
          [owner.tenantId],
        ),
      );
    let [row] = await existing();
    if (!row) {
      await createEndpoint(db, owner.tenantId, SECRETS_KEY, {
        mode: 'live',
        url: 'https://receptor.exemplo.com.br/zapet',
      });
      // Endpoint "antigo": só recebe eventos posteriores à criação, e as fixtures são de antes.
      await db.withTenant(owner.tenantId, (tx) =>
        tx.query(
          `UPDATE webhook_endpoints SET created_at = '2020-01-01T00:00:00Z' WHERE tenant_id = $1`,
          [owner.tenantId],
        ),
      );
      [row] = await existing();
    }
    return String(row?.id);
  }

  beforeAll(async () => {
    local = await startLocalDatabase();
    db = createDb({ connectionString: local.url, max: 1 });
    env = {
      DATABASE_URL: local.url,
      MEDIA_BUCKET: bucket,
      MEDIA_URL_SECRET: `${crypto.randomUUID()}${crypto.randomUUID()}`,
    } as unknown as Env;
    ownerA = await seedOwner('Conta A');
    ownerB = await seedOwner('Conta B');
    liveKeyA = (await createApiKey(db, ownerA.tenantId, { mode: 'live' })).secret;
    liveKeyB = (await createApiKey(db, ownerB.tenantId, { mode: 'live' })).secret;
  }, 60_000);

  afterAll(async () => {
    await db?.end();
    await local?.stop();
  });

  describe('exportar (GET .../chats/{chat_id}/data)', () => {
    it('traz a conversa, as fundidas nela e o que o contato mandou em grupo, em ordem', async () => {
      const instance = await newInstance(ownerA);
      const winner = await newChat(instance, '+5511955550001', { name: 'Dora' });
      const loser = await newChat(instance, '+5511955550002', { mergedInto: winner });
      const group = await newChat(instance, '+5511955550003', {
        type: 'group',
        name: 'Clientes',
      });
      const other = await newChat(instance, '+5511955550004', { name: 'Edu' });
      const at = Date.now() - 5 * HOUR;
      await record(instance, [
        received(instance, loser, new Date(at), 'pelo LID'),
        received(instance, winner, new Date(at + HOUR), 'pelo telefone, com "aspas", e vírgula'),
        received(instance, group, new Date(at + 2 * HOUR), 'no grupo', winner),
        received(instance, other, new Date(at + 3 * HOUR), 'de outra pessoa'),
      ]);

      for (const id of [winner, loser]) {
        const res = await call(
          liveKeyA,
          'GET',
          `/v1/instances/${instance.publicId}/chats/${id}/data`,
        );
        expect(res.headers.get('Cache-Control')).toBe('no-store');
        const body = await ok<{
          chat: Record<string, unknown>;
          merged_chat_ids: string[];
          messages: { text?: string; chat_id: string; sender_chat_id: string | null }[];
          truncated: boolean;
        }>(res, validateExport);
        expect(body.chat).toMatchObject({
          id: winner,
          type: 'user',
          phone: '+5511955550001',
          name: 'Dora',
        });
        expect(body.merged_chat_ids).toEqual([loser]);
        expect(body.truncated).toBe(false);
        // Da mais antiga para a mais nova; a de outra pessoa não entra.
        expect(body.messages.map((m) => m.text)).toEqual([
          'pelo LID',
          'pelo telefone, com "aspas", e vírgula',
          'no grupo',
        ]);
        expect(body.messages[2]).toMatchObject({ chat_id: group, sender_chat_id: winner });
      }

      const csv = await call(
        liveKeyA,
        'GET',
        `/v1/instances/${instance.publicId}/chats/${winner}/data?format=csv`,
      );
      expect(csv.status).toBe(200);
      expect(csv.headers.get('Content-Type')).toContain('text/csv');
      expect(csv.headers.get('Content-Disposition')).toBe(`attachment; filename="${winner}.csv"`);
      const lines = (await csv.text()).trimEnd().split('\r\n');
      expect(lines[0]).toBe(
        'id,chat_id,sender_chat_id,from_me,source,type,status,created_at,edited_at,deleted_at,content',
      );
      expect(lines).toHaveLength(4);
      expect(lines[2]).toContain(winner);
      // Conteúdo em JSON, com as aspas dobradas do CSV.
      expect(lines[2]).toContain('"{""text"":""pelo telefone, com \\""aspas\\"", e vírgula""}"');
    });

    it('conversa desconhecida, id malformado ou formato errado: problem+json', async () => {
      const instance = await newInstance(ownerA);
      const unknown = await chatIdForPhone(instance.instanceId, '+5511955559999');
      const base = `/v1/instances/${instance.publicId}/chats`;
      await problem(await call(liveKeyA, 'GET', `${base}/${unknown}/data`), 404, 'not_found');
      await problem(await call(liveKeyA, 'GET', `${base}/chat_x/data`), 404, 'not_found');
      const chatId = await newChat(instance, '+5511955558888');
      await problem(
        await call(liveKeyA, 'GET', `${base}/${chatId}/data?format=xml`),
        422,
        'validation_failed',
      );
    });
  });

  describe('apagar (DELETE .../chats/{chat_id}/data)', () => {
    it('apaga mensagens, contato e o data das entregas terminadas; o resto fica', async () => {
      const instance = await newInstance(ownerA);
      const winner = await newChat(instance, '+5511966660001', { name: 'Fabi' });
      const loser = await newChat(instance, '+5511966660002', { mergedInto: winner });
      const group = await newChat(instance, '+5511966660003', { type: 'group' });
      const other = await newChat(instance, '+5511966660004', { name: 'Gil' });
      const at = Date.now() - 5 * HOUR;
      const mine = received(instance, winner, new Date(at), 'meu pedido');
      const inGroup = received(instance, group, new Date(at + HOUR), 'eu no grupo', winner);
      const theirs = received(instance, other, new Date(at + 2 * HOUR), 'pedido do Gil');
      await record(instance, [
        received(instance, loser, new Date(at - HOUR), 'pelo LID'),
        mine,
        inGroup,
        theirs,
      ]);
      const endpointId = await endpointFor(ownerA);
      const delivered = await seedDelivery(ownerA, endpointId, mine, 'succeeded');
      const groupDelivered = await seedDelivery(ownerA, endpointId, inGroup, 'failed');
      const inFlight = await seedDelivery(
        ownerA,
        endpointId,
        received(instance, winner, new Date(at + 3 * HOUR), 'ainda na fila'),
        'pending',
      );
      const otherDelivered = await seedDelivery(ownerA, endpointId, theirs, 'succeeded');

      // O tenant B não alcança a conversa do tenant A (a instância é de outra conta).
      await problem(
        await call(liveKeyB, 'DELETE', `/v1/instances/${instance.publicId}/chats/${winner}/data`),
        404,
        'not_found',
      );
      expect(await messageTexts(instance)).toHaveLength(4);

      const res = await call(
        liveKeyA,
        'DELETE',
        `/v1/instances/${instance.publicId}/chats/${loser}/data`,
      );
      const body = await ok<Record<string, unknown>>(res, validateDeletion);
      expect(body).toEqual({
        chat_id: loser,
        deleted: true,
        deleted_chat_ids: [winner, loser].sort(),
        deleted_messages: 3,
        deleted_media: 0,
        masked_deliveries: 2,
      });

      // Só a mensagem da outra pessoa ficou; a conversa e o contato sumiram das listas.
      expect(await messageTexts(instance)).toEqual(['pedido do Gil']);
      const chatList = await call(liveKeyA, 'GET', `/v1/instances/${instance.publicId}/chats`);
      // O grupo continua (só as mensagens do contato saíram dele).
      expect(((await chatList.json()) as { data: { id: string }[] }).data.map((c) => c.id)).toEqual(
        [other, group],
      );
      const left = await db.withTenant(ownerA.tenantId, (tx) =>
        tx.query<{ id: string }>(
          'SELECT id FROM chats WHERE tenant_id = $1 AND instance_id = $2 ORDER BY id',
          [ownerA.tenantId, instance.instanceId],
        ),
      );
      expect(left.map((r) => r.id).sort()).toEqual([group, other].sort());

      const rows = new Map((await deliveries(ownerA)).map((row) => [row.id, row]));
      for (const id of [delivered, groupDelivered]) {
        const payload = rows.get(id)?.payload as Record<string, unknown>;
        expect(payload.data).toEqual({ masked: true });
        expect(payload).toMatchObject({ instance_id: instance.publicId });
        expect(JSON.stringify(payload)).not.toContain('pedido');
      }
      // Entrega ainda na fila segue inteira (as novas tentativas precisam dela).
      expect(JSON.stringify(rows.get(inFlight)?.payload)).toContain('ainda na fila');
      expect(JSON.stringify(rows.get(otherDelivered)?.payload)).toContain('pedido do Gil');

      // Repetir: já não há o que apagar.
      await problem(
        await call(liveKeyA, 'DELETE', `/v1/instances/${instance.publicId}/chats/${winner}/data`),
        404,
        'not_found',
      );
    });

    it('o contato que volta a escrever reaparece com o mesmo chat_id', async () => {
      const instance = await newInstance(ownerA);
      const at = new Date(Date.now() - 2 * HOUR);
      await ingest(instance, 'messages.upsert.text', at);
      const chatId = await chatIdForPhone(instance.instanceId, FIXTURE_PHONE);
      const del = await call(
        liveKeyA,
        'DELETE',
        `/v1/instances/${instance.publicId}/chats/${chatId}/data`,
      );
      expect(await ok<{ deleted_messages: number }>(del, validateDeletion)).toMatchObject({
        deleted_messages: 1,
      });
      expect(await messageTexts(instance)).toEqual([]);

      // Outra mensagem do mesmo contato (outro `key.id`): volta com o mesmo `chat_id`.
      const again = fixture('messages.upsert.text', new Date(at.getTime() + HOUR));
      const data = again.data as { key: { id: string } };
      data.key.id = `${data.key.id}X`;
      ingressCounter += 1;
      await processIngressEvent(
        { db, bucket: null, sink: noSink, logger: () => {} },
        {
          v: 1,
          id: `ing_LGPD${String(ingressCounter).padStart(22, '0')}`,
          received_at: new Date(at.getTime() + HOUR).toISOString(),
          source: 'whatsmiau',
          instance_ref: instance.ref,
          provider_event: String(again.event),
          payload: again,
          media: [],
        },
      );
      const res = await call(liveKeyA, 'GET', `/v1/instances/${instance.publicId}/chats`);
      expect(((await res.json()) as { data: { id: string }[] }).data.map((c) => c.id)).toEqual([
        chatId,
      ]);
    });
  });

  describe('apagar também as mídias do contato (linha em media e objeto no R2)', () => {
    it('a da conversa, a que ele mandou em grupo e a citada pela mensagem; as dos outros ficam', async () => {
      const instance = await newInstance(ownerA);
      const at = new Date(Date.now() - 4 * HOUR);
      // Foto pelo caminho de produção: o consumidor grava a mídia com a conversa.
      const ingestedKey = await ingestImage(instance, at);
      const contact = await chatIdForPhone(instance.instanceId, FIXTURE_PHONE);
      const group = await newChat(instance, '+5511955550001', { type: 'group' });
      const other = await newChat(instance, '+5511955550002', { name: 'Ivo' });
      const inGroup = await seedMedia(instance, at, { chatId: group, senderChatId: contact });
      // Mídia sem a conversa gravada, alcançada pelo `media_id` da mensagem guardada.
      const cited = await seedMedia(instance, at);
      await record(instance, [
        event(instance, 'message.received', new Date(at.getTime() + HOUR), {
          chat: { chat_id: contact, type: 'user', phone: null, name: null },
          message: { id: messageId(), type: 'image', image: { media_id: cited.id } },
        }),
      ]);
      const othersInGroup = await seedMedia(instance, at, { chatId: group, senderChatId: other });
      const othersChat = await seedMedia(instance, at, { chatId: other });
      // Outra conta, mesma forma: nada muda lá.
      const foreign = await newInstance(ownerB);
      const foreignChat = await chatIdForPhone(foreign.instanceId, FIXTURE_PHONE);
      const foreignMedia = await seedMedia(foreign, at, { chatId: foreignChat });
      expect(await mediaLeft(instance)).toHaveLength(5);

      const res = await call(
        liveKeyA,
        'DELETE',
        `/v1/instances/${instance.publicId}/chats/${contact}/data`,
      );
      expect(await ok(res, validateDeletion)).toMatchObject({
        deleted_messages: 2,
        deleted_media: 3,
      });
      expect(await mediaLeft(instance)).toEqual([othersInGroup.id, othersChat.id].sort());
      for (const key of [ingestedKey, inGroup.key, cited.key]) {
        expect(bucket.objects.has(key)).toBe(false);
      }
      for (const key of [othersInGroup.key, othersChat.key, foreignMedia.key]) {
        expect(bucket.objects.has(key)).toBe(true);
      }
      expect(await mediaLeft(foreign)).toEqual([foreignMedia.id]);
      // O `media_id` apagado responde 404 na API de mídia.
      await problem(await call(liveKeyA, 'GET', `/v1/media/${cited.id}`), 404, 'not_found');
    });

    it('no modo só relay a mídia também sai, mesmo sem a mensagem guardada', async () => {
      const instance = await newInstance(ownerA);
      await call(liveKeyA, 'PATCH', `/v1/instances/${instance.publicId}/inbox`, {
        enabled: false,
      });
      const key = await ingestImage(instance, new Date(Date.now() - HOUR));
      const contact = await chatIdForPhone(instance.instanceId, FIXTURE_PHONE);
      expect(await messageTexts(instance)).toEqual([]);
      expect(await mediaLeft(instance)).toHaveLength(1);

      const res = await call(
        liveKeyA,
        'DELETE',
        `/v1/instances/${instance.publicId}/chats/${contact}/data`,
      );
      expect(await ok(res, validateDeletion)).toMatchObject({
        deleted_messages: 0,
        deleted_media: 1,
      });
      expect(await mediaLeft(instance)).toEqual([]);
      expect(bucket.objects.has(key)).toBe(false);
    });

    it('sem o R2 na hora, a mídia já fica vencida (404) e o Cron termina o serviço', async () => {
      const instance = await newInstance(ownerA);
      const contact = await newChat(instance, '+5511955550003');
      await record(instance, [received(instance, contact, new Date(Date.now() - HOUR), 'oi')]);
      const media = await seedMedia(instance, new Date(Date.now() - HOUR), { chatId: contact });
      const failing: MediaBucket = {
        ...bucket,
        put: bucket.put.bind(bucket),
        get: bucket.get.bind(bucket),
        head: bucket.head.bind(bucket),
        delete: async () => {
          throw new Error('R2 fora');
        },
      };
      const res = await app.request(
        new Request(new URL(`/v1/instances/${instance.publicId}/chats/${contact}/data`, BASE), {
          method: 'DELETE',
          headers: { Authorization: `Bearer ${liveKeyA}` },
        }),
        undefined,
        { ...env, MEDIA_BUCKET: failing } as unknown as Env,
      );
      expect(await ok(res, validateDeletion)).toMatchObject({ deleted_media: 1 });
      await problem(await call(liveKeyA, 'GET', `/v1/media/${media.id}`), 404, 'not_found');
      const [row] = await db.withTenant(ownerA.tenantId, (tx) =>
        tx.query<{ expired: boolean }>(
          'SELECT expires_at <= now() AS expired FROM media WHERE tenant_id = $1 AND id = $2',
          [ownerA.tenantId, fromPublicId('med', media.id)],
        ),
      );
      expect(row?.expired).toBe(true);
      expect(bucket.objects.has(media.key)).toBe(true);
    });
  });

  describe('Inbox desligada por instância (modo só relay)', () => {
    it('GET/PATCH .../inbox liga e desliga; o corpo é validado', async () => {
      const instance = await newInstance(ownerA);
      const path = `/v1/instances/${instance.publicId}/inbox`;
      expect(await ok(await call(liveKeyA, 'GET', path), validateSettings)).toEqual({
        instance_id: instance.publicId,
        enabled: true,
      });
      expect(
        await ok(await call(liveKeyA, 'PATCH', path, { enabled: false }), validateSettings),
      ).toEqual({ instance_id: instance.publicId, enabled: false });
      expect(await ok(await call(liveKeyA, 'GET', path), validateSettings)).toMatchObject({
        enabled: false,
      });

      await problem(await call(liveKeyA, 'PATCH', path, {}), 422, 'validation_failed');
      await problem(
        await call(liveKeyA, 'PATCH', path, { enabled: 'no' }),
        422,
        'validation_failed',
      );
      await problem(
        await call(liveKeyA, 'PATCH', path, { enabled: false, existing_data: 'keep' }),
        422,
        'validation_failed',
      );
      await problem(
        await call(liveKeyA, 'PATCH', path, { enabled: false, retention: 7 }),
        422,
        'validation_failed',
      );
      await problem(await call(liveKeyA, 'PATCH', path, [1]), 400, 'invalid_request');
      // O tenant B não lê nem muda a Inbox do tenant A.
      await problem(await call(liveKeyB, 'GET', path), 404, 'not_found');
      await problem(await call(liveKeyB, 'PATCH', path, { enabled: true }), 404, 'not_found');
      expect(await ok(await call(liveKeyA, 'GET', path), validateSettings)).toMatchObject({
        enabled: false,
      });
    });

    it('nada é guardado; o webhook recebe tudo e o log mascara o payload depois da entrega', async () => {
      const relay = await newInstance(ownerB);
      const normal = await newInstance(ownerB);
      const off = await call(liveKeyB, 'PATCH', `/v1/instances/${relay.publicId}/inbox`, {
        enabled: false,
      });
      await ok(off, validateSettings);
      await endpointFor(ownerB);

      const queue = new MemoryQueue();
      const at = new Date(Date.now() - HOUR);
      await ingest(relay, 'messages.upsert.text', at, webhookSink(queue));
      await ingest(normal, 'messages.upsert.text', at, webhookSink(queue));

      // Inbox: nada da instância só relay; a outra guardou normalmente.
      const list = async (instance: Instance) => {
        const res = await call(liveKeyB, 'GET', `/v1/instances/${instance.publicId}/messages`);
        return ok<{ data: { text?: string }[] }>(res, validateMessages);
      };
      expect((await list(relay)).data).toEqual([]);
      expect((await list(normal)).data.map((m) => m.text)).toEqual([FIXTURE_TEXT]);

      // Antes da entrega, o payload está inteiro (as tentativas precisam dele).
      const before = await deliveries(ownerB);
      expect(before).toHaveLength(2);
      for (const row of before) expect(JSON.stringify(row.payload)).toContain(FIXTURE_TEXT);

      // Entrega real: o receptor recebe o evento inteiro das duas instâncias.
      const bodies: string[] = [];
      const fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
        bodies.push(String(init?.body));
        return new Response('{"ok":true}', { status: 200 });
      }) as typeof globalThis.fetch;
      const deliver = queue.sent.filter((m): m is DeliverMessage => m.kind === 'deliver');
      expect(deliver).toHaveLength(2);
      for (const message of deliver) {
        const outcome = await deliverWebhook(
          { db, queue, secretsKey: SECRETS_KEY, logger: () => {}, fetch },
          message,
        );
        expect(outcome).toBe('succeeded');
      }
      expect(bodies).toHaveLength(2);
      for (const body of bodies) expect(body).toContain(FIXTURE_TEXT);

      // Depois da entrega: o log da só relay guarda só os metadados do envelope.
      const after = await deliveries(ownerB);
      const byInstance = (instance: Instance) =>
        after.find(
          (row) => (row.payload as { instance_id: string }).instance_id === instance.publicId,
        );
      const masked = byInstance(relay);
      expect(masked?.status).toBe('succeeded');
      expect(masked?.payload).toMatchObject({
        type: 'message.received',
        instance_id: relay.publicId,
        data: { masked: true },
      });
      expect(JSON.stringify(masked?.payload)).not.toContain(FIXTURE_TEXT);
      expect(JSON.stringify(masked?.payload)).not.toContain(FIXTURE_PHONE);
      expect(JSON.stringify(byInstance(normal)?.payload)).toContain(FIXTURE_TEXT);
    });

    it('a máscara vale para todo estado final e não para quem ainda vai tentar de novo', async () => {
      const instance = await newInstance(ownerA);
      await call(liveKeyA, 'PATCH', `/v1/instances/${instance.publicId}/inbox`, {
        enabled: false,
      });
      const chatId = await newChat(instance, '+5511977770001');
      const endpointId = await endpointFor(ownerA);
      const at = Date.now() - HOUR;
      const ids: Record<string, string> = {};
      for (const [i, status] of [
        'succeeded',
        'failed',
        'discarded',
        'expired',
        'pending',
      ].entries()) {
        const evt = received(instance, chatId, new Date(at + i * 1000), `texto ${status}`);
        const id = await seedDelivery(ownerA, endpointId, evt, 'sending');
        ids[status] = id;
        await db.withTenant(ownerA.tenantId, (tx) =>
          tx.query('UPDATE webhook_deliveries SET status = $2 WHERE tenant_id = $1 AND id = $3', [
            ownerA.tenantId,
            status,
            id,
          ]),
        );
      }
      const rows = new Map((await deliveries(ownerA)).map((row) => [row.id, row]));
      for (const status of ['succeeded', 'failed', 'discarded', 'expired']) {
        expect(dataOf(rows.get(String(ids[status])))).toEqual({
          masked: true,
        });
      }
      expect(JSON.stringify(rows.get(String(ids.pending))?.payload)).toContain('texto pending');
    });

    it('a máscara trata o payload guardado como texto JSON e como objeto, sem mudar o formato', async () => {
      const instance = await newInstance(ownerA);
      await call(liveKeyA, 'PATCH', `/v1/instances/${instance.publicId}/inbox`, {
        enabled: false,
      });
      const chatId = await newChat(instance, '+5511977770002');
      const endpointId = await endpointFor(ownerA);
      const at = Date.now() - HOUR;
      const seedAs = async (form: 'text' | 'object', text: string, status: string) => {
        const evt = received(instance, chatId, new Date(at), text);
        return db.withTenant(ownerA.tenantId, async (tx) => {
          const [row] = await tx.query<{ id: string }>(
            `INSERT INTO webhook_deliveries
               (tenant_id, endpoint_id, event_id, event_type, event_created_at, payload, status)
             VALUES ($1, $2, $3, $4, $5,
                     CASE WHEN $8 = 'text' THEN to_json($6::text) ELSE $6::json END, $7)
             RETURNING id`,
            [
              ownerA.tenantId,
              endpointId,
              evt.id,
              evt.type,
              evt.created_at,
              JSON.stringify(evt),
              status,
              form,
            ],
          );
          return String(row?.id);
        });
      };
      const shape = async (id: string) => {
        const [row] = await db.withTenant(ownerA.tenantId, (tx) =>
          tx.query<{ kind: string; envelope: Record<string, unknown> }>(
            `SELECT json_typeof(payload) AS kind, app.event_payload(payload) AS envelope
               FROM webhook_deliveries WHERE tenant_id = $1 AND id = $2`,
            [ownerA.tenantId, id],
          ),
        );
        const envelope =
          typeof row?.envelope === 'string' ? JSON.parse(row.envelope) : row?.envelope;
        return { kind: row?.kind, envelope: envelope as Record<string, unknown> };
      };

      // Pelo gatilho (a entrega termina no modo só relay).
      const asText = await seedAs('text', 'em texto', 'sending');
      const asObject = await seedAs('object', 'em objeto', 'sending');
      await db.withTenant(ownerA.tenantId, (tx) =>
        tx.query(
          `UPDATE webhook_deliveries SET status = 'succeeded'
            WHERE tenant_id = $1 AND id = ANY($2::uuid[])`,
          [ownerA.tenantId, [asText, asObject]],
        ),
      );
      for (const [id, kind] of [
        [asText, 'string'],
        [asObject, 'object'],
      ] as const) {
        const got = await shape(id);
        expect(got.kind).toBe(kind);
        expect(got.envelope.data).toEqual({ masked: true });
        expect(got.envelope).toMatchObject({
          instance_id: instance.publicId,
          type: 'message.received',
        });
      }

      // Pelo apagar do contato (entregas terminadas antes, nos dois formatos).
      await call(liveKeyA, 'PATCH', `/v1/instances/${instance.publicId}/inbox`, { enabled: true });
      const doneText = await seedAs('text', 'apagar em texto', 'succeeded');
      const doneObject = await seedAs('object', 'apagar em objeto', 'failed');
      const res = await call(
        liveKeyA,
        'DELETE',
        `/v1/instances/${instance.publicId}/chats/${chatId}/data`,
      );
      expect(await ok(res, validateDeletion)).toMatchObject({ masked_deliveries: 2 });
      expect(await shape(doneText)).toMatchObject({
        kind: 'string',
        envelope: { data: { masked: true } },
      });
      expect(await shape(doneObject)).toMatchObject({
        kind: 'object',
        envelope: { data: { masked: true } },
      });
    });

    it('desligar com existing_data=delete apaga o guardado; com expire, fica até expirar', async () => {
      const endpointId = await endpointFor(ownerB);
      const keep = await newInstance(ownerB);
      const purge = await newInstance(ownerB);
      const at = Date.now() - 3 * HOUR;
      const seeded: Record<string, string> = {};
      const media: Record<string, { id: string; key: string }> = {};
      for (const instance of [keep, purge]) {
        const chatId = await newChat(instance, '+5511988880001', { name: 'Hana' });
        const evt = received(instance, chatId, new Date(at), 'guardada antes');
        await record(instance, [evt]);
        seeded[instance.publicId] = await seedDelivery(ownerB, endpointId, evt, 'succeeded');
        media[instance.publicId] = await seedMedia(instance, new Date(at), { chatId });
      }

      const keepOff = await call(liveKeyB, 'PATCH', `/v1/instances/${keep.publicId}/inbox`, {
        enabled: false,
        existing_data: 'expire',
      });
      await ok(keepOff, validateSettings);
      const purgeOff = await call(liveKeyB, 'PATCH', `/v1/instances/${purge.publicId}/inbox`, {
        enabled: false,
        existing_data: 'delete',
      });
      await ok(purgeOff, validateSettings);

      const texts = async (instance: Instance) => {
        const res = await call(liveKeyB, 'GET', `/v1/instances/${instance.publicId}/messages`);
        return (await ok<{ data: { text?: string }[] }>(res, validateMessages)).data.map(
          (m) => m.text,
        );
      };
      expect(await texts(keep)).toEqual(['guardada antes']);
      expect(await texts(purge)).toEqual([]);
      const chats = await call(liveKeyB, 'GET', `/v1/instances/${purge.publicId}/chats`);
      expect(((await chats.json()) as { data: unknown[] }).data).toEqual([]);

      const rows = new Map((await deliveries(ownerB)).map((row) => [row.id, row]));
      expect(JSON.stringify(rows.get(String(seeded[keep.publicId]))?.payload)).toContain(
        'guardada antes',
      );
      expect(dataOf(rows.get(String(seeded[purge.publicId])))).toEqual({ masked: true });

      // A mídia recebida sai junto com `delete` (linha e objeto no R2); com `expire`, fica.
      expect(await mediaLeft(purge)).toEqual([]);
      expect(bucket.objects.has(String(media[purge.publicId]?.key))).toBe(false);
      expect(await mediaLeft(keep)).toEqual([String(media[keep.publicId]?.id)]);
      expect(bucket.objects.has(String(media[keep.publicId]?.key))).toBe(true);

      // Desligada, a exclusão para todos ainda tira o conteúdo do que ficou de antes.
      const [stored] = await db.withTenant(ownerB.tenantId, (tx) =>
        tx.query<{ id: string; chat_id: string }>(
          'SELECT id, chat_id FROM inbox_messages WHERE tenant_id = $1 AND instance_id = $2',
          [ownerB.tenantId, keep.instanceId],
        ),
      );
      await record(keep, [
        event(keep, 'message.deleted', new Date(at + HOUR), {
          message_id: stored?.id,
          chat: { chat_id: stored?.chat_id, type: 'user', phone: null, name: null },
        }),
        received(keep, String(stored?.chat_id), new Date(at + 2 * HOUR), 'não guarda'),
      ]);
      expect(await texts(keep)).toEqual([undefined]);

      // Religar volta a guardar dali em diante.
      await call(liveKeyB, 'PATCH', `/v1/instances/${keep.publicId}/inbox`, { enabled: true });
      await record(keep, [
        received(keep, String(stored?.chat_id), new Date(at + 3 * HOUR), 'guardada depois'),
      ]);
      expect(await texts(keep)).toEqual(['guardada depois', undefined]);
    });
  });
});
