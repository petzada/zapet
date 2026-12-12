// "Pronto quando" da F3-06 (parte da API): a Inbox grava mensagens, conversas e contatos a partir
// dos eventos do fornecedor e expõe `GET .../chats`, `.../contacts` e `.../messages` com a
// paginação da D-50/D-93.14. App inteiro (Hono) contra o Postgres local (PGlite) na role da
// aplicação (RLS valendo); toda resposta é validada contra a OpenAPI. O expurgo por
// DROP PARTITION tem teste próprio em `packages/db/src/inbox-maintenance.test.ts`.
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
import type { EventSink } from '../events/sink.js';
import { toPublicId } from '../ids.js';
import { createApiKey } from '../keys/store.js';
import { schema } from '../test/openapi.js';
import { INBOX_RETENTION_MS, recordInbox } from './record.js';

const BASE = 'http://localhost:8787';
const FIXTURES = fileURLToPath(
  new URL('../../../../packages/provider/src/testing/fixtures/whatsmiau/', import.meta.url).href,
);
const HOUR = 60 * 60 * 1000;

interface ListBody<T> {
  data: T[];
  has_more: boolean;
}

interface MessageItem {
  id: string;
  chat_id: string;
  sender_chat_id: string | null;
  from_me: boolean;
  source: string;
  status: string | null;
  type: string;
  text?: string;
  created_at: string;
  edited_at: string | null;
  deleted_at: string | null;
}

interface ChatItem {
  id: string;
  type: 'user' | 'group';
  phone: string | null;
  name: string | null;
  last_message_at: string;
}

interface ContactItem {
  id: string;
  phone: string | null;
  name: string | null;
}

interface Owner {
  tenantId: string;
  projectId: string;
}

interface Instance extends Owner {
  /** Uuid interno. */
  instanceId: string;
  /** Id público `inst_...`. */
  publicId: string;
  ref: string;
}

/** Corpo de webhook do fornecedor com a data da mensagem trocada (a fixture é de 2025). */
function fixture(name: string, at: Date): Record<string, unknown> {
  const text = readFileSync(join(FIXTURES, `${name}.json`), 'utf8');
  return JSON.parse(text, (key, value) =>
    key === 'messageTimestamp' ? Math.floor(at.getTime() / 1000) : value,
  );
}

const noSink: EventSink = { deliver: async () => {} };
let refCounter = 0;
let ingressCounter = 0;
let messageCounter = 0;

/** `msg_...` válido e único. */
function messageId(): string {
  messageCounter += 1;
  return `msg_Inbox${String(messageCounter).padStart(17, '0')}`;
}

describe('Inbox da API pública (F3-06)', () => {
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
  let testKeyA: string;
  let liveKeyB: string;

  const validateMessages = schema('InboxMessageList');
  const validateChats = schema('InboxChatList');
  const validateContacts = schema('InboxContactList');
  const validateProblem = schema('Problem');

  const api = (key: string, path: string) =>
    app.request(
      new Request(new URL(path, BASE), { headers: { Authorization: `Bearer ${key}` } }),
      undefined,
      env,
    );

  async function messages(
    key: string,
    instance: Instance,
    query = '',
  ): Promise<ListBody<MessageItem>> {
    const res = await api(key, `/v1/instances/${instance.publicId}/messages${query}`);
    const body = (await res.json()) as ListBody<MessageItem>;
    expect(res.status, JSON.stringify(body)).toBe(200);
    expect(validateMessages(body), JSON.stringify(validateMessages.errors)).toBe(true);
    return body;
  }

  async function chats(key: string, instance: Instance, query = ''): Promise<ListBody<ChatItem>> {
    const res = await api(key, `/v1/instances/${instance.publicId}/chats${query}`);
    const body = (await res.json()) as ListBody<ChatItem>;
    expect(res.status, JSON.stringify(body)).toBe(200);
    expect(validateChats(body), JSON.stringify(validateChats.errors)).toBe(true);
    return body;
  }

  async function contacts(
    key: string,
    instance: Instance,
    query = '',
  ): Promise<ListBody<ContactItem>> {
    const res = await api(key, `/v1/instances/${instance.publicId}/contacts${query}`);
    const body = (await res.json()) as ListBody<ContactItem>;
    expect(res.status, JSON.stringify(body)).toBe(200);
    expect(validateContacts(body), JSON.stringify(validateContacts.errors)).toBe(true);
    return body;
  }

  async function problem(key: string, path: string, status: number, code: string) {
    const res = await api(key, path);
    expect(res.status).toBe(status);
    expect(res.headers.get('Content-Type')).toContain('application/problem+json');
    const body = await res.json();
    expect(validateProblem(body), JSON.stringify(validateProblem.errors)).toBe(true);
    expect(body).toMatchObject({ code });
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

  async function newInstance(owner: Owner, mode: 'live' | 'test' = 'live'): Promise<Instance> {
    refCounter += 1;
    const ref = `zp_01JZINBOX${String(refCounter).padStart(16, '0')}`;
    const instanceId = await db.withTenant(owner.tenantId, async (tx) => {
      const [row] = await tx.query<{ id: string }>(
        `INSERT INTO instances (tenant_id, project_id, mode, name, provider_instance_name, status)
         VALUES ($1, $2, $3, 'Loja', $4, 'connected') RETURNING id`,
        [owner.tenantId, owner.projectId, mode, mode === 'live' ? ref : null],
      );
      return String(row?.id);
    });
    return { ...owner, instanceId, publicId: toPublicId('inst', instanceId), ref };
  }

  /** Entrega do fornecedor pelo consumidor da fila, como em produção. */
  async function ingest(instance: Instance, name: string, at: Date): Promise<void> {
    ingressCounter += 1;
    const payload = fixture(name, at);
    const message: IngressEvent = {
      v: 1,
      id: `ing_INBOX${String(ingressCounter).padStart(21, '0')}`,
      received_at: at.toISOString(),
      source: 'whatsmiau',
      instance_ref: instance.ref,
      provider_event: String(payload.event),
      payload,
      media: [],
    };
    const outcome = await processIngressEvent(
      { db, bucket: null, sink: noSink, logger: () => {} },
      message,
    );
    expect(outcome).toBe('processed');
  }

  /** Conversa de um contato por telefone, criada direto no banco. */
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

  function received(
    instance: Instance,
    chatId: string,
    at: Date,
    text: string,
    id = messageId(),
  ): WebhookEvent {
    return event(instance, 'message.received', at, {
      chat: { chat_id: chatId, type: 'user', phone: null, name: null },
      message: { id, type: 'text', text },
    });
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

  async function record(instance: Instance, events: WebhookEvent[]) {
    return db.withTenant(instance.tenantId, (tx: TenantTx) =>
      recordInbox(tx, instance.tenantId, events),
    );
  }

  beforeAll(async () => {
    local = await startLocalDatabase();
    db = createDb({ connectionString: local.url, max: 1 });
    env = { DATABASE_URL: local.url } as Env;
    ownerA = await seedOwner('Conta A');
    ownerB = await seedOwner('Conta B');
    liveKeyA = (await createApiKey(db, ownerA.tenantId, { mode: 'live' })).secret;
    testKeyA = (await createApiKey(db, ownerA.tenantId, { mode: 'test' })).secret;
    liveKeyB = (await createApiKey(db, ownerB.tenantId, { mode: 'live' })).secret;
  }, 60_000);

  afterAll(async () => {
    await db?.end();
    await local?.stop();
  });

  it('eventos do fornecedor viram mensagens, conversa e contato na Inbox', async () => {
    const instance = await newInstance(ownerA);
    const at = new Date(Date.now() - 2 * HOUR);
    await ingest(instance, 'messages.upsert.text', at);
    await ingest(instance, 'messages.upsert.from-me', new Date(at.getTime() + 60_000));
    await ingest(instance, 'messages.update.delivered', new Date(at.getTime() + 120_000));
    await ingest(instance, 'messages.update.read', new Date(at.getTime() + 180_000));
    // Repetição da mesma entrega: nada duplica.
    await ingest(instance, 'messages.upsert.text', at);

    const chatId = await chatIdForPhone(instance.instanceId, '+5511900001111');
    const page = await messages(liveKeyA, instance);
    expect(page.has_more).toBe(false);
    expect(page.data).toHaveLength(2);
    const [sent, got] = page.data;
    expect(sent).toMatchObject({
      chat_id: chatId,
      from_me: true,
      source: 'phone',
      status: 'read',
      sender_chat_id: null,
    });
    expect(got).toMatchObject({
      chat_id: chatId,
      from_me: false,
      source: 'phone',
      status: null,
      type: 'text',
      text: 'Olá! Gostaria de saber o status do meu pedido.',
      created_at: new Date(Math.floor(at.getTime() / 1000) * 1000).toISOString(),
      edited_at: null,
      deleted_at: null,
    });

    const chatPage = await chats(liveKeyA, instance);
    expect(chatPage.data).toEqual([
      expect.objectContaining({
        id: chatId,
        type: 'user',
        phone: '+5511900001111',
        name: 'Contato Exemplo',
      }),
    ]);
    expect(chatPage.data[0]?.last_message_at).toBe(sent?.created_at);
    expect((await contacts(liveKeyA, instance)).data).toEqual([
      expect.objectContaining({ id: chatId, phone: '+5511900001111', name: 'Contato Exemplo' }),
    ]);

    // Editada e depois apagada pelo contato: conteúdo novo, e então sem conteúdo.
    await ingest(instance, 'messages.edited', new Date(at.getTime() + 240_000));
    const edited = (await messages(liveKeyA, instance)).data.find((m) => m.id === got?.id);
    expect(edited?.edited_at).not.toBeNull();
    expect(edited?.text).not.toBe(got?.text);
    await ingest(instance, 'messages.delete', new Date(at.getTime() + 300_000));
    const deleted = (await messages(liveKeyA, instance)).data.find((m) => m.id === got?.id);
    expect(deleted?.deleted_at).not.toBeNull();
    expect(deleted?.text).toBeUndefined();
    expect(deleted?.type).toBe('text');
  });

  describe('paginação de mensagens (D-50, D-93.14)', () => {
    let instance: Instance;
    let chatA: string;
    let chatB: string;
    /** Do mais novo para o mais antigo, como a API devolve. */
    let expected: string[];
    const base = Date.now() - 10 * HOUR;

    beforeAll(async () => {
      instance = await newInstance(ownerA);
      chatA = await newChat(instance, '+5511911110001', { name: 'Ana' });
      chatB = await newChat(instance, '+5511911110002', { name: 'Bia' });
      const events: WebhookEvent[] = [];
      for (let i = 0; i < 7; i++) {
        events.push(
          received(instance, i % 2 === 0 ? chatA : chatB, new Date(base + i * HOUR), `m${i}`),
        );
      }
      // Duas mensagens no mesmo instante: o desempate é pelo `id`.
      const tie = new Date(base + 3 * HOUR);
      events.push(received(instance, chatB, tie, 'empate'));
      expect(await record(instance, events)).toEqual({ stored: 8, updated: 0 });
      const all = await messages(liveKeyA, instance, '?limit=100');
      expected = all.data.map((m) => m.id);
    });

    it('devolve da mais nova para a mais antiga, com desempate estável', async () => {
      const all = await messages(liveKeyA, instance);
      expect(all.has_more).toBe(false);
      expect(all.data.map((m) => m.text)).toEqual([
        'm6',
        'm5',
        'm4',
        ...['m3', 'empate'].sort((a, b) => {
          const ia = all.data.find((m) => m.text === a)?.id ?? '';
          const ib = all.data.find((m) => m.text === b)?.id ?? '';
          return ib.localeCompare(ia);
        }),
        'm2',
        'm1',
        'm0',
      ]);
      const times = all.data.map((m) => Date.parse(m.created_at));
      expect([...times].sort((a, b) => b - a)).toEqual(times);
    });

    it('starting_after percorre as páginas sem repetir nem pular', async () => {
      const seen: string[] = [];
      const pages: boolean[] = [];
      let cursor = '';
      for (let guard = 0; guard < 10; guard++) {
        const page = await messages(
          liveKeyA,
          instance,
          `?limit=3${cursor ? `&starting_after=${cursor}` : ''}`,
        );
        seen.push(...page.data.map((m) => m.id));
        pages.push(page.has_more);
        if (!page.has_more) break;
        cursor = page.data.at(-1)?.id ?? '';
      }
      expect(seen).toEqual(expected);
      expect(pages).toEqual([true, true, false]);
    });

    it('ending_before volta para a página anterior, na mesma ordem', async () => {
      const second = await messages(liveKeyA, instance, `?limit=3&starting_after=${expected[2]}`);
      expect(second.data.map((m) => m.id)).toEqual(expected.slice(3, 6));
      const back = await messages(liveKeyA, instance, `?limit=3&ending_before=${expected[3]}`);
      expect(back.data.map((m) => m.id)).toEqual(expected.slice(0, 3));
      expect(back.has_more).toBe(false);
      const partial = await messages(liveKeyA, instance, `?limit=2&ending_before=${expected[3]}`);
      expect(partial.data.map((m) => m.id)).toEqual(expected.slice(1, 3));
      expect(partial.has_more).toBe(true);
    });

    it('since traz só o que é a partir do instante, e combina com o cursor', async () => {
      const since = new Date(base + 4 * HOUR).toISOString();
      const page = await messages(liveKeyA, instance, `?since=${since}`);
      expect(page.data.map((m) => m.text)).toEqual(['m6', 'm5', 'm4']);
      const next = await messages(
        liveKeyA,
        instance,
        `?since=${since}&limit=1&starting_after=${page.data[0]?.id}`,
      );
      expect(next.data.map((m) => m.text)).toEqual(['m5']);
      expect(next.has_more).toBe(true);
    });

    it('chat_id filtra a conversa', async () => {
      const a = await messages(liveKeyA, instance, `?chat_id=${chatA}`);
      expect(a.data.map((m) => m.text)).toEqual(['m6', 'm4', 'm2', 'm0']);
      const firstTwo = await messages(liveKeyA, instance, `?chat_id=${chatA}&limit=2`);
      expect(firstTwo.has_more).toBe(true);
      const rest = await messages(
        liveKeyA,
        instance,
        `?chat_id=${chatA}&limit=2&starting_after=${firstTwo.data[1]?.id}`,
      );
      expect(rest.data.map((m) => m.text)).toEqual(['m2', 'm0']);
      expect(rest.has_more).toBe(false);
      // Conversa que não existe nesta instância: lista vazia.
      const other = await chatIdForPhone(instance.instanceId, '+5511999999999');
      expect((await messages(liveKeyA, instance, `?chat_id=${other}`)).data).toEqual([]);
    });

    it('conversas pela última mensagem, contatos pela data em que o Zapet os viu', async () => {
      const page = await chats(liveKeyA, instance, '?limit=1');
      expect(page.data.map((c) => c.id)).toEqual([chatA]);
      expect(page.has_more).toBe(true);
      const next = await chats(liveKeyA, instance, `?limit=1&starting_after=${chatA}`);
      expect(next.data.map((c) => c.id)).toEqual([chatB]);
      expect(next.has_more).toBe(false);
      const back = await chats(liveKeyA, instance, `?ending_before=${chatB}`);
      expect(back.data.map((c) => c.id)).toEqual([chatA]);
      // `since` pela última mensagem: a da Bia foi na 5ª hora.
      const recent = await chats(
        liveKeyA,
        instance,
        `?since=${new Date(base + 5.5 * HOUR).toISOString()}`,
      );
      expect(recent.data.map((c) => c.id)).toEqual([chatA]);

      const people = await contacts(liveKeyA, instance);
      expect(people.data.map((c) => c.name).sort()).toEqual(['Ana', 'Bia']);
      const one = await contacts(liveKeyA, instance, '?limit=1');
      const two = await contacts(liveKeyA, instance, `?limit=1&starting_after=${one.data[0]?.id}`);
      expect([...one.data, ...two.data].map((c) => c.id).sort()).toEqual([chatA, chatB].sort());
      expect(two.has_more).toBe(false);
    });

    it('parâmetros errados respondem 422 validation_failed', async () => {
      const path = `/v1/instances/${instance.publicId}/messages`;
      await problem(liveKeyA, `${path}?limit=0`, 422, 'validation_failed');
      await problem(liveKeyA, `${path}?limit=101`, 422, 'validation_failed');
      await problem(liveKeyA, `${path}?since=ontem`, 422, 'validation_failed');
      await problem(liveKeyA, `${path}?chat_id=abc`, 422, 'validation_failed');
      await problem(
        liveKeyA,
        `${path}?starting_after=${expected[0]}&ending_before=${expected[1]}`,
        422,
        'validation_failed',
      );
      // Cursor que não é desta lista (outra conversa, ou inexistente).
      await problem(
        liveKeyA,
        `${path}?chat_id=${chatB}&starting_after=${expected[0]}`,
        422,
        'validation_failed',
      );
      await problem(liveKeyA, `${path}?starting_after=${messageId()}`, 422, 'validation_failed');
      await problem(
        liveKeyA,
        `/v1/instances/${instance.publicId}/chats?starting_after=chat_x`,
        422,
        'validation_failed',
      );
    });
  });

  it('status só avança, edição e exclusão valem para a enviada', async () => {
    const instance = await newInstance(ownerA);
    const chatId = await newChat(instance, '+5511922220001');
    const id = messageId();
    const at = new Date(Date.now() - HOUR);
    const later = (minutes: number) => new Date(at.getTime() + minutes * 60_000);
    await record(instance, [
      event(instance, 'message.sent', at, {
        message_id: id,
        status: 'sent',
        type: 'text',
        chat: { chat_id: chatId, type: 'user', phone: null, name: null },
        message: { id, type: 'text', text: 'Pedido enviado' },
      }),
      event(instance, 'message.status', later(1), { message_id: id, status: 'read' }),
      // Fora de ordem: `delivered` depois de `read` não volta o status.
      event(instance, 'message.status', later(2), { message_id: id, status: 'delivered' }),
      event(instance, 'message.failed', later(3), { message_id: id }),
    ]);
    let [item] = (await messages(liveKeyA, instance)).data;
    expect(item).toMatchObject({ id, status: 'read', from_me: true, text: 'Pedido enviado' });

    await record(instance, [
      event(instance, 'message.edited', later(4), {
        chat: { chat_id: chatId, type: 'user', phone: null, name: null },
        message: { id, type: 'text', text: 'Pedido entregue' },
      }),
    ]);
    [item] = (await messages(liveKeyA, instance)).data;
    expect(item).toMatchObject({ text: 'Pedido entregue', edited_at: later(4).toISOString() });

    await record(instance, [
      event(instance, 'message.deleted', later(5), {
        message_id: id,
        chat: { chat_id: chatId, type: 'user', phone: null, name: null },
      }),
    ]);
    [item] = (await messages(liveKeyA, instance)).data;
    expect(item).toMatchObject({ deleted_at: later(5).toISOString(), type: 'text' });
    expect(item?.text).toBeUndefined();
  });

  it('conversa fundida (LID + telefone): o chat_id que ficou traz as mensagens das duas', async () => {
    const instance = await newInstance(ownerA);
    const winner = await newChat(instance, '+5511933330001', { name: 'Caio' });
    const loser = await newChat(instance, '+5511933330002', { mergedInto: winner });
    const at = Date.now() - 3 * HOUR;
    await record(instance, [
      received(instance, loser, new Date(at), 'pelo LID'),
      received(instance, winner, new Date(at + HOUR), 'pelo telefone'),
    ]);
    const byWinner = await messages(liveKeyA, instance, `?chat_id=${winner}`);
    expect(byWinner.data.map((m) => m.text)).toEqual(['pelo telefone', 'pelo LID']);
    const byLoser = await messages(liveKeyA, instance, `?chat_id=${loser}`);
    expect(byLoser.data.map((m) => m.text)).toEqual(['pelo telefone', 'pelo LID']);
    // A fundida não aparece como conversa nem como contato.
    expect((await chats(liveKeyA, instance)).data.map((c) => c.id)).toEqual([winner]);
    expect((await contacts(liveKeyA, instance)).data.map((c) => c.id)).toEqual([winner]);
  });

  it('teto de 90 dias: o que passou do corte não é gravado nem listado', async () => {
    const instance = await newInstance(ownerA);
    // O maior add-on (D-140); a retenção por número tem teste próprio em `retention.test.ts`.
    await db.withTenant(instance.tenantId, (tx) =>
      tx.query('UPDATE instances SET retention_days = 90 WHERE tenant_id = $1 AND id = $2', [
        instance.tenantId,
        instance.instanceId,
      ]),
    );
    const chatId = await newChat(instance, '+5511944440001');
    const old = new Date(Date.now() - INBOX_RETENTION_MS - HOUR);
    expect(await record(instance, [received(instance, chatId, old, 'antiga')])).toEqual({
      stored: 0,
      updated: 0,
    });
    // Gravada antes de passar do corte e ainda não expurgada: some da lista do mesmo jeito.
    const stale = messageId();
    await db.withTenant(instance.tenantId, (tx) =>
      tx.query(
        `INSERT INTO inbox_messages
           (tenant_id, instance_id, id, chat_id, from_me, source, type, content, created_at)
         VALUES ($1, $2, $3, $4, false, 'phone', 'text', '{"type":"text","text":"x"}', $5)`,
        [instance.tenantId, instance.instanceId, stale, chatId, old.toISOString()],
      ),
    );
    await db.withTenant(instance.tenantId, (tx) =>
      tx.query('UPDATE chats SET last_message_at = $3 WHERE tenant_id = $1 AND id = $2', [
        instance.tenantId,
        chatId,
        old.toISOString(),
      ]),
    );
    expect((await messages(liveKeyA, instance)).data).toEqual([]);
    expect((await chats(liveKeyA, instance)).data).toEqual([]);
    await problem(
      liveKeyA,
      `/v1/instances/${instance.publicId}/messages?starting_after=${stale}`,
      422,
      'validation_failed',
    );
  });

  it('o tenant B não vê a Inbox do tenant A; a key alcança só o projeto e o modo dela', async () => {
    const instance = await newInstance(ownerA);
    const chatId = await newChat(instance, '+5511955550001');
    await record(instance, [received(instance, chatId, new Date(Date.now() - HOUR), 'segredo')]);
    expect((await messages(liveKeyA, instance)).data).toHaveLength(1);

    for (const path of ['messages', 'chats', 'contacts']) {
      const url = `/v1/instances/${instance.publicId}/${path}`;
      await problem(liveKeyB, url, 404, 'not_found');
      await problem(testKeyA, url, 409, 'instance_mode_mismatch');
      await problem('zp_live_semkey', url, 401, 'invalid_api_key');
    }
    await problem(liveKeyA, '/v1/instances/inst_naoexiste/messages', 404, 'not_found');

    // Pela RLS, mesmo sem o filtro: a transação do tenant B não enxerga nada do A.
    const leaked = await db.withTenant(ownerB.tenantId, (tx) =>
      tx.query('SELECT id FROM inbox_messages'),
    );
    expect(leaked).toEqual([]);

    // Instância de teste (sandbox) não tem Inbox: listas vazias.
    const sandbox = await newInstance(ownerA, 'test');
    expect((await messages(testKeyA, sandbox)).data).toEqual([]);
    expect((await chats(testKeyA, sandbox)).data).toEqual([]);
    expect((await contacts(testKeyA, sandbox)).data).toEqual([]);
  });
});
