// F3-11: operações além do envio (D-120). Contrato na OpenAPI e cada operação de ponta a ponta
// pela API: sandbox (keys `zp_test_`) e produção com o `FakeProvider` (nada de chamada real; a
// prova no fornecedor é a rodada real do tenant interno). App inteiro contra o PGlite.
import { PROBLEM_CONTENT_TYPE, type Problem } from '@zapet/contracts';
import openapiYaml from '@zapet/contracts/openapi.yaml?raw';
import { createDb, type Db } from '@zapet/db';
import { delegateOperations, FakeProvider, type Provider, ProviderError } from '@zapet/provider';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { createApp } from '../app.js';
import { createMemoryMailer } from '../auth/mailer.js';
import { CURRENT_TERMS_VERSION } from '../auth/terms.js';
import { type LocalDatabase, startLocalDatabase } from '../auth/testing/harness.js';
import { fakeSiteverify } from '../auth/testing/siteverify.js';
import { TURNSTILE_TEST_SECRET_PASS, TURNSTILE_TEST_TOKEN } from '../auth/turnstile.js';
import type { Env } from '../env.js';
import { fromPublicId, toPublicId } from '../ids.js';
import { instancesRoutes } from '../instances/routes.js';
import { OPEN_SIGNUP_FLAGS } from '../invites/testing.js';
import type { LogEntry } from '../log.js';
import { RateLimitClient, type RateLimitNamespace } from '../ratelimit/client.js';
import { handleRateLimitRequest, RateLimitState } from '../ratelimit/durable-object.js';
import { SandboxClient, type SandboxNamespace } from '../sandbox/client.js';
import { MemorySandboxStorage, randomId, SandboxEngine } from '../sandbox/engine.js';
import { handleSandboxRequest } from '../sandbox/protocol.js';
import { schema } from '../test/openapi.js';
import { messagesRoutes } from './routes.js';

const BASE = 'http://localhost:8787';
/** Produção como `OPS`, com o rate limit de verdade (DO em memória). */
const LIMITED = '/v1/_rl/instances';

function rateLimitNamespace(): RateLimitNamespace {
  const states = new Map<string, RateLimitState>();
  return {
    idFromName: (name: string) => name,
    get: (id: never) => {
      const name = id as unknown as string;
      let state = states.get(name);
      if (!state) {
        state = new RateLimitState();
        states.set(name, state);
      }
      const current = state;
      return { fetch: (request: Request) => handleRateLimitRequest(current, request) };
    },
  };
}
/** Produção com o `FakeProvider` e a flag `instances.operations` ligada. */
const OPS = '/v1/_ops/instances';
/** Sandbox com o relógio 16 min à frente (janela de edição). */
const LATE = '/v1/_late/instances';

interface Session {
  cookie: string;
  tenantId: string;
  defaultProjectId: string;
}

function fakeNamespace(): SandboxNamespace {
  const objects = new Map<string, SandboxEngine>();
  return {
    idFromName: (name: string) => name,
    get: (id: never) => {
      const name = id as unknown as string;
      let engine = objects.get(name);
      if (!engine) {
        engine = new SandboxEngine(new MemorySandboxStorage());
        objects.set(name, engine);
      }
      const current = engine;
      return { fetch: (request: Request) => handleSandboxRequest(current, request) };
    },
  };
}

const chatIdOf = () => randomId('msg').replace(/^msg_/, 'chat_');

describe('operações além do envio (F3-11, D-120)', () => {
  let local: LocalDatabase;
  let env: Env;
  let db: Db;
  const mailer = createMemoryMailer();
  const logs: LogEntry[] = [];
  const namespace = fakeNamespace();
  const sandboxClient = new SandboxClient(namespace);
  const fake = new FakeProvider({ autoConnect: { phone: '+5511987650000' } });
  const refs = new Map<string, string>();
  const real = (ref: string) => refs.get(ref) ?? 'desconhecida';
  let providerCalls = 0;
  const provider: Provider = {
    name: 'fake',
    create: () => fake.create(),
    connect: (ref, options) => fake.connect(real(ref), options),
    qr: (ref) => fake.qr(real(ref)),
    status: (ref) => fake.status(real(ref)),
    send: (ref, message) => fake.send(real(ref), message),
    disconnect: (ref) => fake.disconnect(real(ref)),
    delete: (ref) => fake.delete(real(ref)),
    ...delegateOperations(fake, (ref) => {
      providerCalls += 1;
      return real(ref);
    }),
  };

  const app = createApp({
    reporter: { bindRequest: () => {}, capture: () => {} },
    logger: (entry) => logs.push(entry),
    auth: { mailer, fetch: fakeSiteverify(), signupFlags: OPEN_SIGNUP_FLAGS },
  });
  const operations = { provider: () => provider, enabled: () => true };
  app.route(OPS, instancesRoutes({ live: () => provider, operations }));
  app.route(OPS, messagesRoutes({ operations }));
  app.route(
    LIMITED,
    instancesRoutes({
      live: () => provider,
      operations,
      rateLimit: { client: new RateLimitClient(rateLimitNamespace()) },
    }),
  );
  app.route(
    LATE,
    messagesRoutes({
      sandbox: sandboxClient,
      now: () => new Date(Date.now() + 16 * 60 * 1000),
    }),
  );

  let ip = 0;
  const request = (path: string, init?: RequestInit) => {
    const req = new Request(new URL(path, BASE), init);
    ip += 1;
    req.headers.set('cf-connecting-ip', `10.9.${Math.floor(ip / 250)}.${(ip % 250) + 1}`);
    return app.request(req, undefined, env);
  };
  const api = (key: string, method: string, path: string, body?: unknown) =>
    request(path, {
      method,
      headers: {
        Authorization: `Bearer ${key}`,
        ...(body !== undefined && { 'Content-Type': 'application/json' }),
      },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });

  async function signIn(email: string): Promise<Session> {
    const sent = await request('/auth/signup/magic-link', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: BASE },
      body: JSON.stringify({
        email,
        terms_accepted: true,
        terms_version: CURRENT_TERMS_VERSION,
        turnstile_token: TURNSTILE_TEST_TOKEN,
        callback_url: `${BASE}/painel`,
      }),
    });
    expect(sent.status).toBe(202);
    const message = mailer.outbox.findLast((m) => m.to === email);
    if (!message) throw new Error(`nenhum e-mail para ${email}`);
    const link = new URL(message.url);
    const verified = await request(`${link.pathname}${link.search}`, { redirect: 'manual' });
    const cookie = verified.headers
      .getSetCookie()
      .map((c) => c.split(';')[0])
      .find((c) => c?.includes('session_token'));
    if (!cookie) throw new Error('login sem cookie de sessão');
    const me = await request('/auth/me', { headers: { Cookie: cookie } });
    const body = (await me.json()) as {
      account: { tenant_id: string; default_project_id: string } | null;
    };
    if (!body.account) throw new Error('login sem conta');
    return {
      cookie,
      tenantId: body.account.tenant_id,
      defaultProjectId: body.account.default_project_id,
    };
  }

  async function createKey(session: Session, mode: 'test' | 'live'): Promise<string> {
    const response = await request('/dashboard/keys', {
      method: 'POST',
      headers: { Cookie: session.cookie, Origin: BASE, 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode }),
    });
    expect(response.status).toBe(201);
    return String(((await response.json()) as { key: string }).key);
  }

  async function expectProblem(response: Response, status: number, code: string) {
    expect(response.status).toBe(status);
    expect(response.headers.get('Content-Type')).toBe(PROBLEM_CONTENT_TYPE);
    const body = (await response.json()) as Problem;
    const validate = schema('Problem');
    expect(validate(body), JSON.stringify(validate.errors)).toBe(true);
    expect(body.code).toBe(code);
    return body;
  }

  async function expectBody<T>(response: Response, status: number, name: string): Promise<T> {
    expect(response.status).toBe(status);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    const body = (await response.json()) as T;
    const validate = schema(name);
    expect(validate(body), JSON.stringify(validate.errors)).toBe(true);
    return body;
  }

  // ---- Produção: o que o consumidor de eventos (F3-03/F3-06) teria gravado ----

  interface LiveWorld {
    instanceId: string;
    uuid: string;
    ref: string;
    contact: { chatId: string; address: string };
    group: { chatId: string; address: string };
    member: { chatId: string; address: string };
    /** Enviada pela API há 1 min, com texto na Inbox. */
    sent: string;
    /** Enviada há 20 min (fora da janela de edição). */
    old: string;
    /** Recebida do contato. */
    received: string;
    /** Recebida no grupo, do membro. */
    groupReceived: string;
  }

  async function addLiveWorld(session: Session): Promise<LiveWorld> {
    const created = await fake.create();
    await fake.connect(created.ref);
    const ref = `zp_${crypto.randomUUID().replace(/-/g, '').slice(0, 26)}`;
    refs.set(ref, created.ref);
    const projectId = fromPublicId('proj', session.defaultProjectId);
    const world = {
      ref,
      contact: { chatId: chatIdOf(), address: '5511955554444@s.whatsapp.net' },
      group: { chatId: chatIdOf(), address: '120363000000000077@g.us' },
      member: { chatId: chatIdOf(), address: '5511933332222@s.whatsapp.net' },
      sent: randomId('msg'),
      old: randomId('msg'),
      received: randomId('msg'),
      groupReceived: randomId('msg'),
    };
    const uuid = await db.withTenant(session.tenantId, async (tx) => {
      const [row] = await tx.query<{ id: string }>(
        `INSERT INTO instances (tenant_id, project_id, mode, name, status, provider_instance_name)
         VALUES ($1, $2, 'live', 'Loja', 'connected', $3) RETURNING id`,
        [session.tenantId, projectId, ref],
      );
      const id = String(row?.id);
      const chat = (chatId: string, type: string, phone: string | null, address: string) =>
        tx.query(
          `INSERT INTO chats (tenant_id, instance_id, id, type, phone, address)
           VALUES ($1, $2, $3, $4, $5, $6)`,
          [session.tenantId, id, chatId, type, phone, address],
        );
      await chat(world.contact.chatId, 'user', '+5511955554444', world.contact.address);
      await chat(world.group.chatId, 'group', null, world.group.address);
      await chat(world.member.chatId, 'user', '+5511933332222', world.member.address);
      const message = async (
        messageId: string,
        providerId: string,
        chatId: string,
        fromMe: boolean,
        state: string,
        minutesAgo: number,
        sender: string | null,
      ) => {
        const at = new Date(Date.now() - minutesAgo * 60 * 1000);
        await tx.query(
          `INSERT INTO provider_messages
             (tenant_id, instance_id, provider_message_id, message_id, chat_id, from_me, source,
              state, created_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
          [
            session.tenantId,
            id,
            providerId,
            messageId,
            chatId,
            fromMe,
            fromMe ? 'api' : 'phone',
            state,
            at,
          ],
        );
        await tx.query(
          `INSERT INTO inbox_messages
             (tenant_id, instance_id, id, chat_id, sender_chat_id, from_me, source, type, status,
              content, created_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, 'text', $8, $9::text::jsonb, $10)`,
          [
            session.tenantId,
            id,
            messageId,
            chatId,
            sender,
            fromMe,
            fromMe ? 'api' : 'phone',
            fromMe ? 'sent' : null,
            JSON.stringify({ type: 'text', text: 'Pedido saiu para entrega' }),
            at,
          ],
        );
      };
      await message(world.sent, '3EB0SENT', world.contact.chatId, true, 'sent', 1, null);
      await message(world.old, '3EB0OLD', world.contact.chatId, true, 'sent', 20, null);
      await message(world.received, '3EB0RECV', world.contact.chatId, false, 'received', 2, null);
      await message(
        world.groupReceived,
        '3EB0GRP',
        world.group.chatId,
        false,
        'received',
        3,
        world.member.chatId,
      );
      return id;
    });
    return { ...world, uuid, instanceId: toPublicId('inst', uuid) };
  }

  const opsOf = (world: LiveWorld) => fake.operations(real(world.ref));

  let ana: Session;
  let bia: Session;
  let anaTest: string;
  let anaLive: string;
  let biaTest: string;
  let biaLive: string;
  let anaInstance: string;
  let world: LiveWorld;

  beforeAll(async () => {
    local = await startLocalDatabase();
    env = {
      DATABASE_URL: local.url,
      BETTER_AUTH_SECRET: `${crypto.randomUUID()}${crypto.randomUUID()}`,
      BETTER_AUTH_URL: BASE,
      TURNSTILE_SECRET_KEY: TURNSTILE_TEST_SECRET_PASS,
      SANDBOX: namespace as unknown as DurableObjectNamespace,
    };
    db = createDb({ connectionString: local.url, max: 1 });
    ana = await signIn('ana.ops@exemplo.test');
    bia = await signIn('bia.ops@exemplo.test');
    anaTest = await createKey(ana, 'test');
    anaLive = await createKey(ana, 'live');
    biaTest = await createKey(bia, 'test');
    biaLive = await createKey(bia, 'live');
    const created = await api(anaTest, 'POST', '/v1/instances');
    anaInstance = ((await created.json()) as { id: string }).id;
    world = await addLiveWorld(ana);
  }, 60_000);

  afterAll(async () => {
    await db?.end();
    await local?.stop();
  });

  describe('contrato (OpenAPI)', () => {
    const doc = parse(openapiYaml) as {
      paths: Record<string, Record<string, { operationId?: string; responses?: object }>>;
    };
    it.each([
      ['/v1/instances/{instance_id}/messages/{message_id}', 'patch', 'editMessage', '200'],
      ['/v1/instances/{instance_id}/messages/{message_id}', 'delete', 'deleteMessage', '204'],
      ['/v1/instances/{instance_id}/chats/{chat_id}/read', 'post', 'markChatRead', '204'],
      ['/v1/instances/{instance_id}/chats/{chat_id}/presence', 'post', 'sendChatPresence', '204'],
      ['/v1/instances/{instance_id}/chats/{chat_id}/picture', 'get', 'getChatPicture', '200'],
      ['/v1/instances/{instance_id}/numbers/check', 'post', 'checkNumbers', '200'],
      ['/v1/instances/{instance_id}/settings', 'get', 'getInstanceSettings', '200'],
      ['/v1/instances/{instance_id}/settings', 'patch', 'updateInstanceSettings', '200'],
    ])('%s %s (%s) responde %s, 4XX e 5XX', (path, method, operationId, ok) => {
      const operation = doc.paths[path]?.[method];
      expect(operation?.operationId).toBe(operationId);
      expect(Object.keys(operation?.responses ?? {}).sort()).toEqual([ok, '4XX', '5XX']);
    });

    it('buttons e poll seguem fechados até a prova do payload de resposta (D-120)', async () => {
      for (const body of [
        { to: '11 95555-4444', buttons: [{ id: 'a', text: 'Sim' }], text: 'Confirma?' },
        { to: '11 95555-4444', poll: { name: 'Qual?', options: ['A', 'B'] } },
      ]) {
        await expectProblem(
          await api(anaTest, 'POST', `/v1/instances/${anaInstance}/messages`, body),
          422,
          'validation_failed',
        );
      }
    });
  });

  describe('sandbox (zp_test_)', () => {
    async function sendText(): Promise<{ id: string; chatId: string }> {
      const response = await api(anaTest, 'POST', `/v1/instances/${anaInstance}/messages`, {
        to: '11 95555-4444',
        text: 'Olá do sandbox',
      });
      expect(response.status).toBe(201);
      const body = (await response.json()) as { id: string; chat: { chat_id: string } };
      return { id: body.id, chatId: body.chat.chat_id };
    }

    it('edita e apaga para todos a mensagem enviada; desconhecida é 404', async () => {
      const { id } = await sendText();
      const edit = await expectBody<{ id: string; instance_id: string; edited_at: string }>(
        await api(anaTest, 'PATCH', `/v1/instances/${anaInstance}/messages/${id}`, {
          text: 'Olá (editada)',
        }),
        200,
        'MessageEdit',
      );
      expect(edit).toMatchObject({ id, instance_id: anaInstance });
      const deleted = await api(anaTest, 'DELETE', `/v1/instances/${anaInstance}/messages/${id}`);
      expect(deleted.status).toBe(204);

      const unknown = randomId('msg');
      await expectProblem(
        await api(anaTest, 'PATCH', `/v1/instances/${anaInstance}/messages/${unknown}`, {
          text: 'x',
        }),
        404,
        'not_found',
      );
      await expectProblem(
        await api(anaTest, 'DELETE', `/v1/instances/${anaInstance}/messages/nao-e-id`),
        404,
        'not_found',
      );
    });

    it('edição: texto vazio ou campo a mais é 422; depois de 15 min também', async () => {
      const { id } = await sendText();
      const path = `/v1/instances/${anaInstance}/messages/${id}`;
      await expectProblem(
        await api(anaTest, 'PATCH', path, { text: '  ' }),
        422,
        'validation_failed',
      );
      await expectProblem(
        await api(anaTest, 'PATCH', path, { text: 'x', type: 'image' }),
        422,
        'validation_failed',
      );
      const late = await expectProblem(
        await api(anaTest, 'PATCH', `${LATE}/${anaInstance}/messages/${id}`, { text: 'x' }),
        422,
        'validation_failed',
      );
      expect(late.detail).toContain('15 minutos');
    });

    it('lida, digitando/gravando e foto na conversa; conversa desconhecida é 404', async () => {
      const { chatId } = await sendText();
      const chat = `/v1/instances/${anaInstance}/chats/${chatId}`;
      expect((await api(anaTest, 'POST', `${chat}/read`)).status).toBe(204);
      expect((await api(anaTest, 'POST', `${chat}/presence`, { type: 'typing' })).status).toBe(204);
      expect(
        (await api(anaTest, 'POST', `${chat}/presence`, { type: 'recording', duration_ms: 5_000 }))
          .status,
      ).toBe(204);
      await expectProblem(
        await api(anaTest, 'POST', `${chat}/presence`, { type: 'paused' }),
        422,
        'validation_failed',
      );
      await expectProblem(
        await api(anaTest, 'POST', `${chat}/presence`, { type: 'typing', duration_ms: 120_000 }),
        422,
        'validation_failed',
      );
      const picture = await expectBody<{ chat_id: string; url: string | null }>(
        await api(anaTest, 'GET', `${chat}/picture`),
        200,
        'ChatPicture',
      );
      expect(picture).toEqual({ chat_id: chatId, url: null });
      await expectProblem(
        await api(anaTest, 'POST', `/v1/instances/${anaInstance}/chats/${chatIdOf()}/read`),
        404,
        'not_found',
      );
    });

    it('opções: começam desligadas, o PATCH muda só o que veio e o GET devolve', async () => {
      const path = `/v1/instances/${anaInstance}/settings`;
      expect(await expectBody(await api(anaTest, 'GET', path), 200, 'InstanceSettings')).toEqual({
        reject_calls: false,
        reject_call_message: null,
        ignore_groups: false,
        always_online: false,
        auto_read: false,
      });
      const changed = await expectBody(
        await api(anaTest, 'PATCH', path, {
          reject_calls: true,
          reject_call_message: 'Só por mensagem, obrigado!',
          auto_read: true,
        }),
        200,
        'InstanceSettings',
      );
      expect(changed).toEqual({
        reject_calls: true,
        reject_call_message: 'Só por mensagem, obrigado!',
        ignore_groups: false,
        always_online: false,
        auto_read: true,
      });
      expect(
        await expectBody(
          await api(anaTest, 'PATCH', path, { reject_call_message: null }),
          200,
          'InstanceSettings',
        ),
      ).toMatchObject({ reject_calls: true, reject_call_message: null, auto_read: true });
      for (const body of [{}, { reject_calls: 'sim' }, { reject_call_message: '' }, { x: true }]) {
        await expectProblem(await api(anaTest, 'PATCH', path, body), 422, 'validation_failed');
      }
    });

    it('verificar números: um por número, na ordem; formato ruim diz qual item', async () => {
      const path = `/v1/instances/${anaInstance}/numbers/check`;
      const body = await expectBody<{ data: unknown[] }>(
        await api(anaTest, 'POST', path, { phones: ['(11) 95555-4444', '+1 415 555 2671'] }),
        200,
        'NumberCheckList',
      );
      expect(body.data).toEqual([
        {
          input: '(11) 95555-4444',
          phone: '+5511955554444',
          exists: true,
          whatsapp_phone: '+5511955554444',
        },
        {
          input: '+1 415 555 2671',
          phone: '+14155552671',
          exists: true,
          whatsapp_phone: '+14155552671',
        },
      ]);
      const bad = await expectProblem(
        await api(anaTest, 'POST', path, { phones: ['11 95555-4444', '95555-4444'] }),
        422,
        'invalid_phone',
      );
      expect(bad.detail).toContain('Item 1');
      await expectProblem(
        await api(anaTest, 'POST', path, { phones: [] }),
        422,
        'validation_failed',
      );
      await expectProblem(
        await api(anaTest, 'POST', path, { phones: Array(21).fill('11 95555-4444') }),
        422,
        'validation_failed',
      );
    });
  });

  describe('produção (FakeProvider, flag ligada)', () => {
    const live = (path: string) => `${OPS}/${world.instanceId}${path}`;

    it('edita a mensagem enviada: chave opaca ao fornecedor e texto novo na Inbox', async () => {
      const body = await expectBody<{ id: string; edited_at: string }>(
        await api(anaLive, 'PATCH', live(`/messages/${world.sent}`), { text: 'Saiu às 14h' }),
        200,
        'MessageEdit',
      );
      expect(body.id).toBe(world.sent);
      expect(opsOf(world).at(-1)).toEqual({
        kind: 'edit',
        text: 'Saiu às 14h',
        message: {
          chat: { address: world.contact.address },
          providerMessageId: '3EB0SENT',
          fromMe: true,
        },
      });
      const [row] = await db.withTenant(ana.tenantId, (tx) =>
        tx.query<{ content: { text: string }; edited_at: Date | null }>(
          'SELECT content, edited_at FROM inbox_messages WHERE tenant_id = $1 AND id = $2',
          [ana.tenantId, world.sent],
        ),
      );
      expect(row?.content.text).toBe('Saiu às 14h');
      expect(row?.edited_at).not.toBeNull();
    });

    it('edição de recebida, de mensagem velha ou de quem não existe não chega ao fornecedor', async () => {
      const before = providerCalls;
      await expectProblem(
        await api(anaLive, 'PATCH', live(`/messages/${world.received}`), { text: 'x' }),
        422,
        'validation_failed',
      );
      await expectProblem(
        await api(anaLive, 'PATCH', live(`/messages/${world.old}`), { text: 'x' }),
        422,
        'validation_failed',
      );
      await expectProblem(
        await api(anaLive, 'PATCH', live(`/messages/${randomId('msg')}`), { text: 'x' }),
        404,
        'not_found',
      );
      expect(providerCalls).toBe(before);
    });

    it('apaga para todos a enviada; repetir não chama o fornecedor de novo', async () => {
      const response = await api(anaLive, 'DELETE', live(`/messages/${world.old}`));
      expect(response.status).toBe(204);
      expect(opsOf(world).at(-1)).toMatchObject({
        kind: 'delete',
        message: { providerMessageId: '3EB0OLD', fromMe: true },
      });
      const [row] = await db.withTenant(ana.tenantId, (tx) =>
        tx.query<{ content: unknown; deleted_at: Date | null }>(
          'SELECT content, deleted_at FROM inbox_messages WHERE tenant_id = $1 AND id = $2',
          [ana.tenantId, world.old],
        ),
      );
      expect(row).toMatchObject({ content: null });
      expect(row?.deleted_at).not.toBeNull();
      const before = providerCalls;
      expect((await api(anaLive, 'DELETE', live(`/messages/${world.old}`))).status).toBe(204);
      expect(providerCalls).toBe(before);
    });

    it('recebida: no individual é 422; no grupo vai com o remetente', async () => {
      await expectProblem(
        await api(anaLive, 'DELETE', live(`/messages/${world.received}`)),
        422,
        'validation_failed',
      );
      expect((await api(anaLive, 'DELETE', live(`/messages/${world.groupReceived}`))).status).toBe(
        204,
      );
      expect(opsOf(world).at(-1)).toEqual({
        kind: 'delete',
        message: {
          chat: { address: world.group.address },
          providerMessageId: '3EB0GRP',
          fromMe: false,
          sender: { address: world.member.address },
        },
      });
    });

    it('marca como lida as recebidas da conversa; em grupo, com o remetente', async () => {
      expect((await api(anaLive, 'POST', live(`/chats/${world.contact.chatId}/read`))).status).toBe(
        204,
      );
      expect(opsOf(world).at(-1)).toEqual({
        kind: 'read',
        messages: [
          {
            chat: { address: world.contact.address },
            providerMessageId: '3EB0RECV',
            fromMe: false,
          },
        ],
      });
      expect((await api(anaLive, 'POST', live(`/chats/${world.group.chatId}/read`))).status).toBe(
        204,
      );
      expect(opsOf(world).at(-1)).toMatchObject({
        kind: 'read',
        messages: [{ providerMessageId: '3EB0GRP', sender: { address: world.member.address } }],
      });
      // Conversa sem recebida: nada a marcar, nada chega ao fornecedor.
      const before = providerCalls;
      expect((await api(anaLive, 'POST', live(`/chats/${world.member.chatId}/read`))).status).toBe(
        204,
      );
      expect(providerCalls).toBe(before);
    });

    it('gravando… vai ao endereço da conversa; foto de perfil volta a URL', async () => {
      const presence = await api(anaLive, 'POST', live(`/chats/${world.contact.chatId}/presence`), {
        type: 'recording',
        duration_ms: 4_000,
      });
      expect(presence.status).toBe(204);
      expect(opsOf(world).at(-1)).toEqual({
        kind: 'presence',
        to: { address: world.contact.address },
        presence: { kind: 'recording', durationMs: 4_000 },
      });

      fake.simulateProfilePicture(world.contact.address, 'https://pps.whatsapp.net/v/foto.jpg');
      const picture = await expectBody<{ url: string | null }>(
        await api(anaLive, 'GET', live(`/chats/${world.contact.chatId}/picture`)),
        200,
        'ChatPicture',
      );
      expect(picture.url).toBe('https://pps.whatsapp.net/v/foto.jpg');
      expect(
        (
          await expectBody<{ url: string | null }>(
            await api(anaLive, 'GET', live(`/chats/${world.group.chatId}/picture`)),
            200,
            'ChatPicture',
          )
        ).url,
      ).toBeNull();
    });

    it('verificar números: sem WhatsApp, 9º dígito e repetido perguntado uma vez só', async () => {
      fake.simulateUnregistered('+5511900000000');
      fake.simulateRegisteredAs('+5581988887777', '+558188887777');
      const body = await expectBody<{ data: unknown[] }>(
        await api(anaLive, 'POST', live('/numbers/check'), {
          phones: ['(81) 98888-7777', '11 90000-0000', '+55 81 98888-7777'],
        }),
        200,
        'NumberCheckList',
      );
      expect(body.data).toEqual([
        {
          input: '(81) 98888-7777',
          phone: '+5581988887777',
          exists: true,
          whatsapp_phone: '+558188887777',
        },
        { input: '11 90000-0000', phone: '+5511900000000', exists: false, whatsapp_phone: null },
        {
          input: '+55 81 98888-7777',
          phone: '+5581988887777',
          exists: true,
          whatsapp_phone: '+558188887777',
        },
      ]);
    });

    it('verificar números gasta uma ficha de envio por número distinto, não por chamada', async () => {
      const path = `${LIMITED}/${world.instanceId}/numbers/check`;
      const first = await api(anaLive, 'POST', path, {
        phones: ['11 95555-4441', '11 95555-4442', '11 95555-4443', '(11) 95555-4441'],
      });
      await expectBody(first, 200, 'NumberCheckList');
      // Rajada de 20: três números distintos deixam 17.
      expect(first.headers.get('RateLimit-Remaining')).toBe('17');
      const before = providerCalls;
      const phones = Array.from({ length: 20 }, (_, i) => `11 9${String(5000_0000 + i)}`);
      const limited = await expectProblem(
        await api(anaLive, 'POST', path, { phones }),
        429,
        'rate_limited',
      );
      expect(limited.retry_after).toBeGreaterThanOrEqual(1);
      // Recusada antes do fornecedor: nenhum número foi verificado.
      expect(providerCalls).toBe(before);
    });

    it('opções: vão ao fornecedor e só ficam gravadas se ele aceitar', async () => {
      const path = live('/settings');
      const changed = await expectBody(
        await api(anaLive, 'PATCH', path, {
          reject_calls: true,
          reject_call_message: 'Atendemos só por mensagem.',
          ignore_groups: true,
          always_online: true,
        }),
        200,
        'InstanceSettings',
      );
      expect(changed).toMatchObject({
        reject_calls: true,
        ignore_groups: true,
        always_online: true,
      });
      expect(fake.optionsOf(real(world.ref))).toEqual({
        rejectCalls: true,
        rejectCallMessage: 'Atendemos só por mensagem.',
        ignoreGroups: true,
        alwaysOnline: true,
        autoRead: false,
      });

      fake.failNext(
        'settings',
        new ProviderError('provider_unavailable', 'fora', { retryAfter: 9 }),
      );
      const failed = await expectProblem(
        await api(anaLive, 'PATCH', path, { auto_read: true }),
        503,
        'provider_unavailable',
      );
      expect(failed.retry_after).toBe(9);
      expect(await (await api(anaLive, 'GET', path)).json()).toMatchObject({ auto_read: false });
    });

    it('instância desconectada no WhatsApp: 409 instance_disconnected', async () => {
      const other = await addLiveWorld(ana);
      fake.simulateDisconnect(real(other.ref));
      await expectProblem(
        await api(anaLive, 'PATCH', `${OPS}/${other.instanceId}/messages/${other.sent}`, {
          text: 'x',
        }),
        409,
        'instance_disconnected',
      );
      await expectProblem(
        await api(anaLive, 'POST', `${OPS}/${other.instanceId}/numbers/check`, {
          phones: ['11 95555-4444'],
        }),
        409,
        'instance_disconnected',
      );
    });

    it('conta suspensa (kill-switch): 403 em toda operação de produção; leitura das opções segue', async () => {
      const setStatus = (status: string) =>
        db.withTenant(ana.tenantId, (tx) =>
          tx.query('UPDATE tenants SET status = $2 WHERE id = $1', [ana.tenantId, status]),
        );
      await setStatus('suspended');
      const before = providerCalls;
      try {
        for (const [method, path, body] of [
          ['PATCH', `/messages/${world.sent}`, { text: 'x' }],
          ['DELETE', `/messages/${world.sent}`, undefined],
          ['POST', `/chats/${world.contact.chatId}/read`, undefined],
          ['POST', `/chats/${world.contact.chatId}/presence`, { type: 'typing' }],
          ['GET', `/chats/${world.contact.chatId}/picture`, undefined],
          ['POST', '/numbers/check', { phones: ['11 95555-4444'] }],
          ['PATCH', '/settings', { auto_read: true }],
        ] as const) {
          await expectProblem(
            await api(anaLive, method, live(path), body),
            403,
            'account_suspended',
          );
        }
        expect((await api(anaLive, 'GET', live('/settings'))).status).toBe(200);
        // O sandbox continua.
        expect(
          (
            await api(anaTest, 'PATCH', `/v1/instances/${anaInstance}/settings`, {
              auto_read: false,
            })
          ).status,
        ).toBe(200);
      } finally {
        await setStatus('active');
      }
      expect(providerCalls).toBe(before);
    });

    it('flag desligada (padrão do app): 503 sem tocar o fornecedor', async () => {
      const before = providerCalls;
      await expectProblem(
        await api(anaLive, 'PATCH', `/v1/instances/${world.instanceId}/messages/${world.sent}`, {
          text: 'x',
        }),
        503,
        'provider_unavailable',
      );
      await expectProblem(
        await api(anaLive, 'POST', `/v1/instances/${world.instanceId}/numbers/check`, {
          phones: ['11 95555-4444'],
        }),
        503,
        'provider_unavailable',
      );
      expect(providerCalls).toBe(before);
    });
  });

  describe('alcance da key e isolamento entre tenants', () => {
    it('o tenant B não alcança instância, mensagem nem conversa do tenant A (404)', async () => {
      for (const [method, path] of [
        ['PATCH', `/messages/${world.sent}`],
        ['DELETE', `/messages/${world.sent}`],
        ['POST', `/chats/${world.contact.chatId}/read`],
        ['GET', `/chats/${world.contact.chatId}/picture`],
        ['GET', '/settings'],
        ['POST', '/numbers/check'],
      ] as const) {
        await expectProblem(
          await api(
            biaLive,
            method,
            `${OPS}/${world.instanceId}${path}`,
            method === 'GET' ? undefined : { text: 'x' },
          ),
          404,
          'not_found',
        );
      }
      // Com a instância dela, os ids do tenant A não existem.
      const bWorld = await addLiveWorld(bia);
      await expectProblem(
        await api(biaLive, 'PATCH', `${OPS}/${bWorld.instanceId}/messages/${world.sent}`, {
          text: 'x',
        }),
        404,
        'not_found',
      );
      await expectProblem(
        await api(
          biaLive,
          'POST',
          `${OPS}/${bWorld.instanceId}/chats/${world.contact.chatId}/read`,
        ),
        404,
        'not_found',
      );
      await expectProblem(
        await api(biaTest, 'GET', `/v1/instances/${anaInstance}/settings`),
        404,
        'not_found',
      );
    });

    it('key de produção com instância de teste: 409 instance_mode_mismatch', async () => {
      await expectProblem(
        await api(anaLive, 'GET', `/v1/instances/${anaInstance}/settings`),
        409,
        'instance_mode_mismatch',
      );
    });
  });

  it('nenhum log com telefone ou conteúdo de mensagem (D-40)', () => {
    const dump = JSON.stringify(logs);
    for (const needle of ['95555', '98888', 'Saiu às', 'Olá', 'mensagem', '3EB0']) {
      expect(dump).not.toContain(needle);
    }
  });
});
