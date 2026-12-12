// "Pronto quando" da F8-02 (parte da API): retenção por número (7/30/90, D-140) e busca de texto
// na Inbox. App inteiro (Hono) contra o Postgres local (PGlite, com `pg_trgm`) na role da
// aplicação (RLS valendo); toda resposta é validada contra a OpenAPI.
//   - instância de 7 dias não lê (nem grava) o 8º dia; a de 30 lê;
//   - a limpeza apaga só o vencido de cada instância, texto e mídia (R2 e linha);
//   - a busca acha por trecho (texto e legenda, sem diferenciar maiúsculas, `%` literal);
//   - o tenant B não vê nem busca a Inbox do tenant A.
// A função de limpeza do banco tem teste próprio em `packages/db/src/inbox-retention.test.ts`.
import type { WebhookEvent } from '@zapet/contracts';
import { createDb, createSubscription, type Db, setRetentionDays, type TenantTx } from '@zapet/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { type LocalDatabase, startLocalDatabase } from '../auth/testing/harness.js';
import type { Env } from '../env.js';
import { chatIdForPhone } from '../events/ids.js';
import { toPublicId } from '../ids.js';
import { createApiKey } from '../keys/store.js';
import { purgeExpiredMedia } from '../media/purge.js';
import { registerReceivedMedia } from '../media/store.js';
import { schema } from '../test/openapi.js';
import { runInboxMaintenance } from './maintenance.js';
import { recordInbox } from './record.js';

const BASE = 'http://localhost:8787';
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

interface MessageItem {
  id: string;
  chat_id: string;
  type: string;
  text?: string;
  created_at: string;
}

interface Owner {
  tenantId: string;
  projectId: string;
}

interface Instance extends Owner {
  instanceId: string;
  publicId: string;
}

let refCounter = 0;
let messageCounter = 0;

function messageId(): string {
  messageCounter += 1;
  return `msg_Reten${String(messageCounter).padStart(17, '0')}`;
}

describe('Inbox: retenção por número e busca de texto (F8-02)', () => {
  let local: LocalDatabase;
  let db: Db;
  let env: Env;
  const app = createApp({
    reporter: { bindRequest: () => {}, capture: () => {} },
    logger: () => {},
  });

  let ownerA: Owner;
  let ownerB: Owner;
  let keyA: string;
  let keyB: string;

  const validateMessages = schema('InboxMessageList');
  const validateChats = schema('InboxChatList');
  const validateProblem = schema('Problem');

  const api = (key: string, path: string) =>
    app.request(
      new Request(new URL(path, BASE), { headers: { Authorization: `Bearer ${key}` } }),
      undefined,
      env,
    );

  async function messages(key: string, instance: Instance, query = ''): Promise<MessageItem[]> {
    const res = await api(key, `/v1/instances/${instance.publicId}/messages${query}`);
    const body = (await res.json()) as { data: MessageItem[] };
    expect(res.status, JSON.stringify(body)).toBe(200);
    expect(validateMessages(body), JSON.stringify(validateMessages.errors)).toBe(true);
    return body.data;
  }

  async function chatIds(key: string, instance: Instance): Promise<string[]> {
    const res = await api(key, `/v1/instances/${instance.publicId}/chats`);
    const body = (await res.json()) as { data: { id: string }[] };
    expect(res.status).toBe(200);
    expect(validateChats(body), JSON.stringify(validateChats.errors)).toBe(true);
    return body.data.map((c) => c.id);
  }

  async function problem(key: string, path: string, status: number, code: string) {
    const res = await api(key, path);
    expect(res.status).toBe(status);
    expect(res.headers.get('Content-Type')).toContain('application/problem+json');
    const body = await res.json();
    expect(validateProblem(body), JSON.stringify(validateProblem.errors)).toBe(true);
    expect(body).toMatchObject({ code });
    return body as Record<string, unknown>;
  }

  async function seedOwner(name: string, retentionDays?: 7 | 30 | 90): Promise<Owner> {
    const tenantId = crypto.randomUUID();
    const owner = await db.withTenant(tenantId, async (tx) => {
      await tx.query('INSERT INTO tenants (id, name) VALUES ($1, $2)', [tenantId, name]);
      const [project] = await tx.query<{ id: string }>(
        'INSERT INTO projects (tenant_id, name, is_default) VALUES ($1, $2, true) RETURNING id',
        [tenantId, 'Projeto padrão'],
      );
      return { tenantId, projectId: String(project?.id) };
    });
    if (retentionDays) {
      await createSubscription(db, tenantId, { plan: 'api', quantity: 3, retentionDays });
    }
    return owner;
  }

  async function newInstance(owner: Owner): Promise<Instance> {
    refCounter += 1;
    const ref = `zp_01JZRETEN${String(refCounter).padStart(16, '0')}`;
    const instanceId = await db.withTenant(owner.tenantId, async (tx) => {
      const [row] = await tx.query<{ id: string }>(
        `INSERT INTO instances (tenant_id, project_id, mode, name, provider_instance_name, status)
         VALUES ($1, $2, 'live', 'Loja', $3, 'connected') RETURNING id`,
        [owner.tenantId, owner.projectId, ref],
      );
      return String(row?.id);
    });
    return { ...owner, instanceId, publicId: toPublicId('inst', instanceId) };
  }

  async function newChat(instance: Instance, phone: string): Promise<string> {
    const id = await chatIdForPhone(instance.instanceId, phone);
    await db.withTenant(instance.tenantId, (tx) =>
      tx.query(
        `INSERT INTO chats (tenant_id, instance_id, id, type, phone, address)
         VALUES ($1, $2, $3, 'user', $4, $5)`,
        [instance.tenantId, instance.instanceId, id, phone, `${phone.slice(1)}@s.whatsapp.net`],
      ),
    );
    return id;
  }

  function received(
    instance: Instance,
    chatId: string,
    at: Date,
    message: Record<string, unknown>,
  ): WebhookEvent {
    return {
      id: `evt_${crypto.randomUUID().replaceAll('-', '').slice(0, 22)}`,
      type: 'message.received',
      created_at: at.toISOString(),
      livemode: true,
      project_id: toPublicId('proj', instance.projectId),
      instance_id: instance.publicId,
      connected_phone: null,
      api_version: 'v1',
      from_me: false,
      source: 'phone',
      redelivered: false,
      data: {
        chat: { chat_id: chatId, type: 'user', phone: null, name: null },
        message: { id: messageId(), ...message },
      },
    };
  }

  const text = (instance: Instance, chatId: string, at: Date, body: string) =>
    received(instance, chatId, at, { type: 'text', text: body });

  async function record(instance: Instance, events: WebhookEvent[], now = new Date()) {
    return db.withTenant(instance.tenantId, (tx: TenantTx) =>
      recordInbox(tx, instance.tenantId, events, now),
    );
  }

  /** Grava direto no banco (mensagem antiga gravada antes de a retenção mudar). */
  async function insertMessage(instance: Instance, chatId: string, at: Date, body: string) {
    const id = messageId();
    await db.withTenant(instance.tenantId, (tx) =>
      tx.query(
        `INSERT INTO inbox_messages
           (tenant_id, instance_id, id, chat_id, from_me, source, type, content, created_at)
         VALUES ($1, $2, $3, $4, false, 'phone', 'text', $5::text::jsonb, $6)`,
        [
          instance.tenantId,
          instance.instanceId,
          id,
          chatId,
          JSON.stringify({ type: 'text', text: body }),
          at.toISOString(),
        ],
      ),
    );
    await db.withTenant(instance.tenantId, (tx) =>
      tx.query(
        `UPDATE chats SET last_message_at = GREATEST(COALESCE(last_message_at, $3), $3)
          WHERE tenant_id = $1 AND id = $2`,
        [instance.tenantId, chatId, at.toISOString()],
      ),
    );
    return id;
  }

  async function storedIds(instance: Instance): Promise<string[]> {
    const rows = await db.withTenant(instance.tenantId, (tx) =>
      tx.query<{ id: string }>(
        'SELECT id FROM inbox_messages WHERE tenant_id = $1 AND instance_id = $2 ORDER BY id',
        [instance.tenantId, instance.instanceId],
      ),
    );
    return rows.map((r) => r.id);
  }

  beforeAll(async () => {
    local = await startLocalDatabase();
    db = createDb({ connectionString: local.url, max: 1 });
    env = { DATABASE_URL: local.url } as Env;
    ownerA = await seedOwner('Conta A');
    ownerB = await seedOwner('Conta B', 30);
    keyA = (await createApiKey(db, ownerA.tenantId, { mode: 'live' })).secret;
    keyB = (await createApiKey(db, ownerB.tenantId, { mode: 'live' })).secret;
  }, 60_000);

  afterAll(async () => {
    await db?.end();
    await local?.stop();
  });

  it('instância de 7 dias não lê nem grava o 8º dia; a de 30 lê', async () => {
    const seven = await newInstance(ownerA); // sem add-on: 7 dias
    const thirty = await newInstance(ownerB); // add-on de 30 dias
    const now = Date.now();
    const day7 = new Date(now - 7 * DAY + HOUR);
    const day8 = new Date(now - 8 * DAY);

    const chat7 = await newChat(seven, '+5511900007001');
    // Gravação: o 8º dia já nasce fora da retenção da instância de 7 dias.
    expect(await record(seven, [text(seven, chat7, day8, 'oitavo dia')])).toEqual({
      stored: 0,
      updated: 0,
    });
    expect(await record(seven, [text(seven, chat7, day7, 'sétimo dia')])).toEqual({
      stored: 1,
      updated: 0,
    });
    // Leitura: o 8º dia gravado antes (ainda não limpo) não aparece.
    await insertMessage(seven, chat7, day8, 'oitavo dia');
    expect((await messages(keyA, seven)).map((m) => m.text)).toEqual(['sétimo dia']);

    const chat30 = await newChat(thirty, '+5511900030001');
    expect(await record(thirty, [text(thirty, chat30, day8, 'oitavo dia')])).toEqual({
      stored: 1,
      updated: 0,
    });
    expect((await messages(keyB, thirty)).map((m) => m.text)).toEqual(['oitavo dia']);

    // A conversa só com mensagem no 8º dia some da lista de 7 dias.
    const old7 = await newChat(seven, '+5511900007002');
    await insertMessage(seven, old7, day8, 'só antiga');
    expect(await chatIds(keyA, seven)).toEqual([chat7]);

    // O cursor de uma mensagem fora do corte não vale.
    const outside = await insertMessage(seven, chat7, new Date(now - 9 * DAY), 'fora');
    await problem(
      keyA,
      `/v1/instances/${seven.publicId}/messages?starting_after=${outside}`,
      422,
      'validation_failed',
    );

    // Reduzir o add-on (30 → 7) corta a leitura na hora, para todos os números do plano.
    await setRetentionDays(db, ownerB.tenantId, 7);
    expect(await messages(keyB, thirty)).toEqual([]);
    await setRetentionDays(db, ownerB.tenantId, 30);
    expect((await messages(keyB, thirty)).map((m) => m.text)).toEqual(['oitavo dia']);
  });

  it('a limpeza apaga só o vencido de cada instância: texto e mídia (R2 e linha)', async () => {
    const owner7 = await seedOwner('Conta 7 dias', 7);
    const owner30 = await seedOwner('Conta 30 dias', 30);
    const seven = await newInstance(owner7);
    const thirty = await newInstance(owner30);
    const now = Date.now();
    const chat7 = await newChat(seven, '+5511900007101');
    const chat30 = await newChat(thirty, '+5511900030101');

    const keep7 = await insertMessage(seven, chat7, new Date(now - 2 * DAY), 'recente');
    await insertMessage(seven, chat7, new Date(now - 8 * DAY), 'vencida');
    const keep30 = await insertMessage(thirty, chat30, new Date(now - 8 * DAY), 'no prazo');
    await insertMessage(thirty, chat30, new Date(now - 31 * DAY), 'vencida');

    // Mídia recebida: registrada com a retenção da instância (aqui, 30 dias nas duas).
    await setRetentionDays(db, owner7.tenantId, 30);
    const register = (instance: Instance, key: string, daysAgo: number) =>
      db.withTenant(instance.tenantId, (tx) =>
        registerReceivedMedia(
          tx,
          { ...instance, mode: 'live' },
          {
            key,
            kind: 'image',
            mimeType: 'image/jpeg',
            filename: null,
            receivedAt: new Date(now - daysAgo * DAY).toISOString(),
            chatId: null,
          },
        ),
      );
    expect(await register(seven, 'inbound-media/r7-old.jpg', 8)).not.toBeNull();
    expect(await register(seven, 'inbound-media/r7-new.jpg', 2)).not.toBeNull();
    expect(await register(thirty, 'inbound-media/r30-old.jpg', 8)).not.toBeNull();
    // Na de 7 dias, a mídia do 8º dia já nasceria vencida.
    await setRetentionDays(db, owner7.tenantId, 7);
    expect(await register(seven, 'inbound-media/r7-born-dead.jpg', 8)).toBeNull();

    const result = await runInboxMaintenance(
      env,
      () => {},
      () => db,
      false,
    );
    expect(result.purgedRetentionMessages).toBeGreaterThanOrEqual(2);
    expect(result.retentionMore).toBe(false);
    expect(await storedIds(seven)).toEqual([keep7]);
    expect(await storedIds(thirty)).toEqual([keep30]);

    const deleted: string[] = [];
    const purge = await purgeExpiredMedia(db, {
      delete: async (keys: string | string[]) => {
        deleted.push(...(Array.isArray(keys) ? keys : [keys]));
      },
    });
    expect(deleted).toEqual(['inbound-media/r7-old.jpg']);
    expect(purge).toEqual({ purged: 1, more: false });
    const left = await db.withTenant(owner7.tenantId, (tx) =>
      tx.query<{ r2_key: string }>('SELECT r2_key FROM media WHERE tenant_id = $1', [
        owner7.tenantId,
      ]),
    );
    expect(left.map((m) => m.r2_key)).toEqual(['inbound-media/r7-new.jpg']);
  });

  it('busca acha por trecho no texto e na legenda, sem diferenciar maiúsculas', async () => {
    const instance = await newInstance(ownerA);
    const chat = await newChat(instance, '+5511900007201');
    const other = await newChat(instance, '+5511900007202');
    const at = (h: number) => new Date(Date.now() - h * HOUR);
    await record(instance, [
      text(instance, chat, at(5), 'Seu PEDIDO 4521 saiu para entrega'),
      received(instance, chat, at(4), {
        type: 'image',
        image: { caption: 'Foto do pedido embalado' },
      }),
      text(instance, chat, at(3), 'Bom dia, tudo bem?'),
      text(instance, other, at(2), 'Desconto de 50% no pedido'),
      text(instance, other, at(1), 'Desconto de 50 reais'),
    ]);

    const found = await messages(keyA, instance, '?q=pedido');
    expect(found.map((m) => m.type)).toEqual(['text', 'image', 'text']);
    expect(found[0]?.text).toBe('Desconto de 50% no pedido');
    // Trecho no meio de palavra e de número.
    expect((await messages(keyA, instance, '?q=452')).map((m) => m.text)).toEqual([
      'Seu PEDIDO 4521 saiu para entrega',
    ]);
    // `%` e `_` são literais, não curingas.
    expect((await messages(keyA, instance, `?q=${encodeURIComponent('50%')}`)).length).toBe(1);
    expect(await messages(keyA, instance, '?q=50_r')).toEqual([]);
    // Combina com `chat_id` e com a paginação.
    expect((await messages(keyA, instance, `?q=pedido&chat_id=${other}`)).length).toBe(1);
    const first = await messages(keyA, instance, '?q=pedido&limit=1');
    const next = await messages(keyA, instance, `?q=pedido&limit=2&starting_after=${first[0]?.id}`);
    expect(next.map((m) => m.type)).toEqual(['image', 'text']);
    expect(await messages(keyA, instance, '?q=inexistente')).toEqual([]);

    // Fora de 3 a 100 caracteres: 422, e o termo não volta no erro.
    const short = await problem(
      keyA,
      `/v1/instances/${instance.publicId}/messages?q=ab`,
      422,
      'validation_failed',
    );
    expect(JSON.stringify(short)).not.toContain('"ab"');
    await problem(
      keyA,
      `/v1/instances/${instance.publicId}/messages?q=${'x'.repeat(101)}`,
      422,
      'validation_failed',
    );
  });

  it('busca sem diferenciar maiúsculas também nas letras acentuadas (ÁGUA acha água)', async () => {
    const instance = await newInstance(ownerA);
    const chat = await newChat(instance, '+5511900007211');
    const at = (h: number) => new Date(Date.now() - h * HOUR);
    await record(instance, [
      text(instance, chat, at(3), 'Faltou ÁGUA na entrega'),
      text(instance, chat, at(2), 'Manda uma garrafa de água'),
      text(instance, chat, at(1), 'Sem relação'),
    ]);
    for (const q of ['ÁGUA', 'água', 'Água']) {
      const found = await messages(keyA, instance, `?q=${encodeURIComponent(q)}`);
      expect(found.map((m) => m.text)).toEqual([
        'Manda uma garrafa de água',
        'Faltou ÁGUA na entrega',
      ]);
    }
  });

  it('a exportação LGPD só traz o que está na retenção da instância', async () => {
    const instance = await newInstance(ownerA); // sem add-on: 7 dias
    const chat = await newChat(instance, '+5511900007221');
    const now = Date.now();
    const kept = await insertMessage(instance, chat, new Date(now - 2 * DAY), 'no prazo');
    await insertMessage(instance, chat, new Date(now - 8 * DAY), 'vencida, ainda não limpa');
    const res = await api(keyA, `/v1/instances/${instance.publicId}/chats/${chat}/data`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { messages: { id: string }[] };
    expect(body.messages.map((m) => m.id)).toEqual([kept]);
  });

  it('o tenant B não vê nem busca a Inbox do tenant A', async () => {
    const instanceA = await newInstance(ownerA);
    const instanceB = await newInstance(ownerB);
    const chatA = await newChat(instanceA, '+5511900007301');
    const chatB = await newChat(instanceB, '+5511900030301');
    const at = new Date(Date.now() - HOUR);
    await record(instanceA, [text(instanceA, chatA, at, 'segredo do tenant A')]);
    await record(instanceB, [text(instanceB, chatB, at, 'conversa do tenant B')]);

    await problem(keyB, `/v1/instances/${instanceA.publicId}/messages?q=segredo`, 404, 'not_found');
    expect(await messages(keyB, instanceB, '?q=segredo')).toEqual([]);
    expect((await messages(keyB, instanceB, '?q=tenant')).map((m) => m.text)).toEqual([
      'conversa do tenant B',
    ]);
    expect((await messages(keyA, instanceA, '?q=tenant')).map((m) => m.text)).toEqual([
      'segredo do tenant A',
    ]);
    // Na transação do tenant B, a RLS esconde as linhas de A até da busca crua.
    const raw = await db.withTenant(ownerB.tenantId, (tx) =>
      tx.query(
        `SELECT id FROM inbox_messages WHERE app.inbox_search_text(content) LIKE '%segredo%'`,
      ),
    );
    expect(raw).toEqual([]);
  });
});
