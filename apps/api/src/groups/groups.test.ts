// "Pronto quando" da F8-06 (parte da API): grupos e comunidades em `/v1/instances/:id/...`
// contra o `FakeProvider`, e `mentions_me` no `message.received` de grupo a partir das fixtures
// do fornecedor (menção por telefone e por `@lid`). App inteiro (Hono) contra o Postgres local
// (PGlite) com RLS; respostas validadas contra a OpenAPI. Atrás da flag `groups.live`.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { IngressEvent, WebhookEvent } from '@zapet/contracts';
import { createDb, type Db } from '@zapet/db';
import { FakeProvider, type GroupProvider, type Provider } from '@zapet/provider';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { memoryAlerter } from '../abuse/alert.js';
import { KILL_SWITCH_CONFIG } from '../abuse/config.js';
import { createKillSwitch } from '../abuse/killswitch.js';
import { createApp } from '../app.js';
import { type LocalDatabase, startLocalDatabase } from '../auth/testing/harness.js';
import type { Env } from '../env.js';
import { findChat } from '../events/chats.js';
import { processIngressEvent } from '../events/consumer.js';
import { chatIdForPhone } from '../events/ids.js';
import { outgoingRecorder } from '../events/outgoing.js';
import type { EventSink } from '../events/sink.js';
import { toPublicId } from '../ids.js';
import { createApiKey } from '../keys/store.js';
import { messagesRoutes } from '../messages/routes.js';
import { schema } from '../test/openapi.js';
import { contextFor } from './service.js';

const BASE = 'http://localhost:8787';
/** Envio com kill-switch de limiar baixo, para o aviso em massa em grupo (F6-05, D-142). */
const GUARDED = '/v1/_guarded/instances';
const FIXTURES = fileURLToPath(
  new URL('../../../../packages/provider/src/testing/fixtures/whatsmiau/', import.meta.url).href,
);
const OWN = '+5511900009999';
const ALICE = '+5511900001111';
const BOB = '+5511900002222';

interface Owner {
  tenantId: string;
  projectId: string;
  key: string;
}

interface Instance extends Owner {
  instanceId: string;
  publicId: string;
  /** Ref no formato do fornecedor real (`zp_...`), como fica no banco. */
  ref: string;
}

interface GroupBody {
  chat_id: string;
  name: string | null;
  description: string | null;
  is_community: boolean;
  community_chat_id: string | null;
  size: number | null;
  settings: Record<string, unknown>;
}

/**
 * O `FakeProvider` com refs `zp_...` (o `CHECK` de `instances.provider_instance_name`): toda
 * chamada tira o prefixo do primeiro argumento.
 */
function zpProvider(fake: FakeProvider): Provider & GroupProvider {
  return new Proxy(fake, {
    get(target, prop, receiver) {
      const value = Reflect.get(target, prop, receiver);
      if (typeof value !== 'function') return value;
      return (...args: unknown[]) => {
        const [first, ...rest] = args;
        const ref = typeof first === 'string' ? first.replace(/^zp_/, '') : first;
        return value.apply(target, [ref, ...rest]);
      };
    },
  });
}

const noSink: EventSink = { deliver: async () => {} };

describe('Grupos e comunidades na API (F8-06)', () => {
  let local: LocalDatabase;
  let db: Db;
  let env: Env;
  const fake = new FakeProvider();
  const provider = zpProvider(fake);
  const app = createApp({
    reporter: { bindRequest: () => {}, capture: () => {} },
    logger: () => {},
    groups: { live: () => provider },
  });
  const killAlerts = memoryAlerter();
  app.route(
    GUARDED,
    messagesRoutes({
      live: {
        provider: () => provider,
        registerOutgoing: outgoingRecorder(() => db),
        // `chat_id` → endereço pela tabela `chats`, como fazem as rotas de grupos.
        resolveChat: async (auth, instance, chatId) => {
          const found = await db.withTenant(auth.tenantId, (tx) =>
            findChat(tx, contextFor(auth, instance), chatId),
          );
          return found ? { recipient: { address: found.address }, chat: found.chat } : null;
        },
      },
      waitMs: 5_000,
      killSwitch: createKillSwitch({
        config: {
          ...KILL_SWITCH_CONFIG,
          groupBroadcast: { windowMs: 60 * 60 * 1000, pauseAt: 2 },
        },
        alerter: killAlerts,
        logger: () => {},
      }),
    }),
  );

  let ownerA: Owner;
  let ownerB: Owner;
  let ownerOff: Owner;
  let testKeyA: string;
  let ingressCounter = 0;

  const validateGroup = schema('Group');
  const validateGroupList = schema('GroupList');
  const validateParticipants = schema('GroupParticipantList');
  const validateInvite = schema('GroupInvite');
  const validateInviteInfo = schema('GroupInviteInfo');
  const validateJoinRequests = schema('CommunityJoinRequestList');
  const validateProblem = schema('Problem');

  async function call(
    key: string,
    method: string,
    path: string,
    body?: unknown,
  ): Promise<{ status: number; body: unknown; headers: Headers }> {
    const res = await app.request(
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
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null, headers: res.headers };
  }

  async function ok<T>(
    key: string,
    method: string,
    path: string,
    body: unknown,
    status: number,
    validate: ReturnType<typeof schema> | null,
  ): Promise<T> {
    const res = await call(key, method, path, body);
    expect(res.status, JSON.stringify(res.body)).toBe(status);
    if (validate) expect(validate(res.body), JSON.stringify(validate.errors)).toBe(true);
    return res.body as T;
  }

  async function problem(
    key: string,
    method: string,
    path: string,
    body: unknown,
    status: number,
    code: string,
  ) {
    const res = await call(key, method, path, body);
    expect(res.status, JSON.stringify(res.body)).toBe(status);
    expect(res.headers.get('Content-Type')).toContain('application/problem+json');
    expect(validateProblem(res.body), JSON.stringify(validateProblem.errors)).toBe(true);
    expect(res.body).toMatchObject({ code });
    return res.body as { detail: string };
  }

  async function seedOwner(name: string): Promise<Owner> {
    const tenantId = crypto.randomUUID();
    const projectId = await db.withTenant(tenantId, async (tx) => {
      await tx.query('INSERT INTO tenants (id, name) VALUES ($1, $2)', [tenantId, name]);
      const [project] = await tx.query<{ id: string }>(
        'INSERT INTO projects (tenant_id, name, is_default) VALUES ($1, $2, true) RETURNING id',
        [tenantId, 'Projeto padrão'],
      );
      return String(project?.id);
    });
    const key = (await createApiKey(db, tenantId, { mode: 'live' })).secret;
    return { tenantId, projectId, key };
  }

  /** Instância de produção já conectada no fornecedor falso com `phone`. */
  async function newInstance(owner: Owner, phone = OWN): Promise<Instance> {
    const created = await fake.create();
    await fake.connect(created.ref);
    fake.simulateScan(created.ref, phone);
    const ref = `zp_${created.ref}`;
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

  /** Entrega do fornecedor pelo consumidor da fila, capturando os eventos publicados. */
  async function ingest(
    instance: Instance,
    name: string,
    options: { groupMentions?: boolean; messageId?: string } = {},
  ): Promise<WebhookEvent[]> {
    ingressCounter += 1;
    const payload = JSON.parse(
      readFileSync(join(FIXTURES, `${name}.json`), 'utf8'),
      (key, value) => {
        if (key === 'messageTimestamp') return Math.floor(Date.now() / 1000);
        if (
          key === 'id' &&
          options.messageId &&
          typeof value === 'string' &&
          value.startsWith('3EB0')
        )
          return options.messageId;
        return value;
      },
    ) as Record<string, unknown>;
    const message: IngressEvent = {
      v: 1,
      id: `ing_GROUPS${String(ingressCounter).padStart(20, '0')}`,
      received_at: new Date().toISOString(),
      source: 'whatsmiau',
      instance_ref: instance.ref,
      provider_event: String(payload.event),
      payload,
      media: [],
    };
    const delivered: WebhookEvent[] = [];
    const sink: EventSink = {
      deliver: async (_tx, _tenant, events) => {
        delivered.push(...events);
      },
    };
    const outcome = await processIngressEvent(
      {
        db,
        bucket: null,
        sink,
        logger: () => {},
        ...(options.groupMentions !== undefined && {
          groupMentions: () => options.groupMentions === true,
        }),
      },
      message,
    );
    expect(outcome).toBe('processed');
    return delivered;
  }

  const base = (instance: Instance) => `/v1/instances/${instance.publicId}`;

  beforeAll(async () => {
    local = await startLocalDatabase();
    db = createDb({ connectionString: local.url, max: 1 });
    ownerA = await seedOwner('Conta A');
    ownerB = await seedOwner('Conta B');
    ownerOff = await seedOwner('Conta sem grupos');
    testKeyA = (await createApiKey(db, ownerA.tenantId, { mode: 'test' })).secret;
    env = {
      DATABASE_URL: local.url,
      INTERNAL_TENANT_IDS: `${ownerA.tenantId}, ${ownerB.tenantId}`,
    } as Env;
    void noSink;
  }, 60_000);

  afterAll(async () => {
    await db?.end();
    await local?.stop();
  });

  it('grupo: criar, ler, listar, mudar tudo e os participantes', async () => {
    const instance = await newInstance(ownerA);
    const key = ownerA.key;
    const aliceChat = await chatIdForPhone(instance.instanceId, ALICE);

    const created = await ok<GroupBody>(
      key,
      'POST',
      `${base(instance)}/groups`,
      {
        name: 'Clientes VIP',
        description: 'Avisos',
        participants: ['(11) 90000-1111', '+55 11 90000-2222'],
      },
      201,
      validateGroup,
    );
    expect(created).toMatchObject({
      name: 'Clientes VIP',
      description: 'Avisos',
      is_community: false,
      community_chat_id: null,
      size: 3,
      settings: {
        send_messages: 'all',
        edit_info: 'all',
        add_members: 'admins',
        disappearing_messages: 0,
      },
    });
    expect(created.chat_id).toMatch(/^chat_/);
    // Nada do fornecedor vaza: nem endereço do grupo nem das pessoas.
    expect(JSON.stringify(created)).not.toMatch(/fakegroup|@g\.us|@s\.whatsapp|@lid|fake:/);

    const read = await ok<GroupBody>(
      key,
      'GET',
      `${base(instance)}/groups/${created.chat_id}`,
      undefined,
      200,
      validateGroup,
    );
    expect(read).toEqual(created);
    const list = await ok<{ data: GroupBody[]; has_more: boolean }>(
      key,
      'GET',
      `${base(instance)}/groups`,
      undefined,
      200,
      validateGroupList,
    );
    expect(list).toEqual({ data: [created], has_more: false });

    const updated = await ok<GroupBody>(
      key,
      'PATCH',
      `${base(instance)}/groups/${created.chat_id}`,
      {
        name: 'VIP Centro',
        description: '',
        picture: { url: 'https://exemplo.test/logo.jpg' },
        settings: { send_messages: 'admins', add_members: 'all' },
        disappearing_messages: 604800,
      },
      200,
      validateGroup,
    );
    expect(updated).toMatchObject({
      chat_id: created.chat_id,
      name: 'VIP Centro',
      description: null,
      settings: {
        send_messages: 'admins',
        edit_info: 'all',
        add_members: 'all',
        disappearing_messages: 604800,
      },
    });

    const participants = `${base(instance)}/groups/${created.chat_id}/participants`;
    // A lista de participantes cria o `chat_id` de cada pessoa; depois ele serve de entrada.
    await ok(key, 'GET', participants, undefined, 200, validateParticipants);
    await ok(
      key,
      'POST',
      participants,
      { action: 'promote', participants: [aliceChat] },
      204,
      null,
    );
    await ok(key, 'POST', participants, { action: 'remove', participants: [BOB] }, 204, null);
    const people = await ok<{
      data: { chat: { chat_id: string; phone: string | null }; role: string }[];
    }>(key, 'GET', participants, undefined, 200, validateParticipants);
    expect(people.data.map((p) => [p.chat.phone, p.role])).toEqual([
      [OWN, 'owner'],
      [ALICE, 'admin'],
    ]);
    // O `chat_id` da pessoa é o mesmo dos eventos e do envio (D-19).
    expect(people.data[1]?.chat.chat_id).toBe(aliceChat);
    await ok(key, 'POST', participants, { action: 'demote', participants: [ALICE] }, 204, null);
  });

  it('convite: código, troca, dados sem entrar, sair e entrar de novo', async () => {
    const instance = await newInstance(ownerA);
    const key = ownerA.key;
    const group = await ok<GroupBody>(
      key,
      'POST',
      `${base(instance)}/groups`,
      { name: 'Clube' },
      201,
      validateGroup,
    );
    const path = `${base(instance)}/groups/${group.chat_id}`;

    const invite = await ok<{ code: string; url: string }>(
      key,
      'GET',
      `${path}/invite`,
      undefined,
      200,
      validateInvite,
    );
    expect(invite.url).toBe(`https://chat.whatsapp.com/${invite.code}`);
    const renewed = await ok<{ code: string }>(
      key,
      'POST',
      `${path}/invite/revoke`,
      undefined,
      200,
      validateInvite,
    );
    expect(renewed.code).not.toBe(invite.code);
    await problem(
      key,
      'GET',
      `${base(instance)}/group-invites/${invite.code}`,
      undefined,
      404,
      'not_found',
    );
    expect(
      await ok(
        key,
        'GET',
        `${base(instance)}/group-invites/${renewed.code}`,
        undefined,
        200,
        validateInviteInfo,
      ),
    ).toEqual({ name: 'Clube', description: null, size: 1 });
    await problem(
      key,
      'GET',
      `${base(instance)}/group-invites/abc-def`,
      undefined,
      404,
      'not_found',
    );

    await ok(key, 'POST', `${path}/leave`, undefined, 204, null);
    await problem(key, 'GET', path, undefined, 404, 'not_found');
    const joined = await ok<GroupBody>(
      key,
      'POST',
      `${base(instance)}/group-invites/${renewed.code}/accept`,
      undefined,
      200,
      validateGroup,
    );
    expect(joined.chat_id).toBe(group.chat_id);
    // Voltou como membro comum: o WhatsApp recusa mudar o nome (precisa ser admin).
    const refused = await problem(key, 'PATCH', path, { name: 'Outro' }, 422, 'validation_failed');
    expect(refused.detail).toBe('O WhatsApp recusou o pedido.');
  });

  it('comunidade: criar, subgrupo, vincular, desvincular, aprovação e pedidos de entrada', async () => {
    const instance = await newInstance(ownerA);
    const key = ownerA.key;
    const community = await ok<GroupBody>(
      key,
      'POST',
      `${base(instance)}/communities`,
      { name: 'Bairro', description: 'Moradores' },
      201,
      validateGroup,
    );
    expect(community).toMatchObject({ is_community: true, community_chat_id: null });
    const path = `${base(instance)}/communities/${community.chat_id}`;

    const sub = await ok<GroupBody>(
      key,
      'POST',
      `${path}/groups`,
      { name: 'Feira', participants: [ALICE] },
      201,
      validateGroup,
    );
    expect(sub.community_chat_id).toBe(community.chat_id);
    const loose = await ok<GroupBody>(
      key,
      'POST',
      `${base(instance)}/groups`,
      { name: 'Avulso' },
      201,
      validateGroup,
    );
    await ok(key, 'PUT', `${path}/groups/${loose.chat_id}`, undefined, 204, null);
    let groups = await ok<{ data: GroupBody[] }>(
      key,
      'GET',
      `${path}/groups`,
      undefined,
      200,
      validateGroupList,
    );
    // Grupo de avisos (criado com a comunidade), o subgrupo e o vinculado.
    expect(groups.data).toHaveLength(3);
    expect(groups.data.every((g) => g.community_chat_id === community.chat_id)).toBe(true);
    await ok(key, 'DELETE', `${path}/groups/${loose.chat_id}`, undefined, 204, null);
    groups = await ok(key, 'GET', `${path}/groups`, undefined, 200, validateGroupList);
    expect(groups.data.map((g) => g.chat_id)).not.toContain(loose.chat_id);

    await ok(key, 'PATCH', path, { join_approval: true, add_groups: 'all' }, 200, validateGroup);

    const ref = instance.ref.replace(/^zp_/, '');
    const address = fake.groups(ref).find((g) => g.isCommunity)?.address ?? '';
    fake.simulateJoinRequest(ref, address, BOB, '2026-12-10T10:00:00.000Z');
    fake.simulateJoinRequest(ref, address, ALICE, '2026-12-10T11:00:00.000Z');
    const requests = await ok<{
      data: { chat: { chat_id: string; phone: string }; requested_at: string }[];
    }>(key, 'GET', `${path}/join-requests`, undefined, 200, validateJoinRequests);
    expect(requests.data.map((r) => [r.chat.phone, r.requested_at])).toEqual([
      [BOB, '2026-12-10T10:00:00.000Z'],
      [ALICE, '2026-12-10T11:00:00.000Z'],
    ]);
    await ok(
      key,
      'POST',
      `${path}/join-requests`,
      { action: 'approve', participants: [requests.data[0]?.chat.chat_id] },
      204,
      null,
    );
    const left = await ok<{ data: unknown[] }>(
      key,
      'GET',
      `${path}/join-requests`,
      undefined,
      200,
      validateJoinRequests,
    );
    expect(left.data).toHaveLength(1);
    await ok(key, 'POST', `${path}/join-requests`, { action: 'reject' }, 204, null);
    expect(
      (
        await ok<{ data: unknown[] }>(
          key,
          'GET',
          `${path}/join-requests`,
          undefined,
          200,
          validateJoinRequests,
        )
      ).data,
    ).toEqual([]);
    await problem(
      key,
      'POST',
      `${path}/join-requests`,
      { action: 'approve', participants: [ALICE] },
      422,
      'validation_failed',
    );
  });

  it('validação: corpo fora do contrato vira 422 sem ir ao fornecedor', async () => {
    const instance = await newInstance(ownerA);
    const key = ownerA.key;
    const before = fake.groups(instance.ref.replace(/^zp_/, '')).length;
    await problem(key, 'POST', `${base(instance)}/groups`, { name: '' }, 422, 'validation_failed');
    await problem(
      key,
      'POST',
      `${base(instance)}/groups`,
      { name: 'x'.repeat(26) },
      422,
      'validation_failed',
    );
    await problem(
      key,
      'POST',
      `${base(instance)}/groups`,
      { name: 'Ok', extra: 1 },
      422,
      'validation_failed',
    );
    await problem(
      key,
      'POST',
      `${base(instance)}/groups`,
      { name: 'Ok', participants: ['123'] },
      422,
      'invalid_phone',
    );
    await problem(
      key,
      'POST',
      `${base(instance)}/groups`,
      { name: 'Ok', participants: ['chat_Nada'] },
      404,
      'not_found',
    );
    expect(fake.groups(instance.ref.replace(/^zp_/, '')).length).toBe(before);

    const group = await ok<GroupBody>(
      key,
      'POST',
      `${base(instance)}/groups`,
      { name: 'Ok' },
      201,
      validateGroup,
    );
    const path = `${base(instance)}/groups/${group.chat_id}`;
    await problem(key, 'PATCH', path, {}, 422, 'validation_failed');
    await problem(key, 'PATCH', path, { disappearing_messages: 3600 }, 422, 'validation_failed');
    await problem(
      key,
      'PATCH',
      path,
      { settings: { send_messages: 'todos' } },
      422,
      'validation_failed',
    );
    await problem(
      key,
      'PATCH',
      path,
      { picture: { url: 'http://inseguro.test/a.jpg' } },
      422,
      'validation_failed',
    );
    await problem(
      key,
      'POST',
      `${path}/participants`,
      { action: 'kick', participants: [ALICE] },
      422,
      'validation_failed',
    );
    // Um `chat_id` de contato não é grupo.
    const aliceChat = await ok<{ data: { chat: { chat_id: string } }[] }>(
      key,
      'POST',
      `${base(instance)}/groups`,
      { name: 'Com Alice', participants: [ALICE] },
      201,
      null,
    ).then(() => chatIdForPhone(instance.instanceId, ALICE));
    await problem(key, 'GET', `${base(instance)}/groups/${aliceChat}`, undefined, 404, 'not_found');
  });

  it('tenant B não vê nem mexe em grupo do A', async () => {
    const mine = await newInstance(ownerA);
    const theirs = await newInstance(ownerB, '+5511900005555');
    const group = await ok<GroupBody>(
      ownerA.key,
      'POST',
      `${base(mine)}/groups`,
      { name: 'Do A' },
      201,
      validateGroup,
    );

    // Pela instância do A com a key do B: a instância não existe para B.
    await problem(ownerB.key, 'GET', `${base(mine)}/groups`, undefined, 404, 'not_found');
    await problem(
      ownerB.key,
      'PATCH',
      `${base(mine)}/groups/${group.chat_id}`,
      { name: 'Invadido' },
      404,
      'not_found',
    );
    // Pela instância do B com o `chat_id` do grupo do A: o grupo não existe ali.
    await problem(
      ownerB.key,
      'GET',
      `${base(theirs)}/groups/${group.chat_id}`,
      undefined,
      404,
      'not_found',
    );
    await problem(
      ownerB.key,
      'POST',
      `${base(theirs)}/groups/${group.chat_id}/leave`,
      undefined,
      404,
      'not_found',
    );
    await problem(
      ownerB.key,
      'POST',
      `${base(theirs)}/groups/${group.chat_id}/participants`,
      { action: 'add', participants: ['+5511900007777'] },
      404,
      'not_found',
    );
    const still = await ok<GroupBody>(
      ownerA.key,
      'GET',
      `${base(mine)}/groups/${group.chat_id}`,
      undefined,
      200,
      validateGroup,
    );
    expect(still.name).toBe('Do A');
    expect(still.size).toBe(1);
  });

  it('flag desligada, sandbox, conta suspensa e instância desconectada', async () => {
    const off = await newInstance(ownerOff);
    const body = await problem(
      ownerOff.key,
      'GET',
      `${base(off)}/groups`,
      undefined,
      404,
      'not_found',
    );
    expect(body.detail).toContain('ainda não estão liberados');
    await problem(
      ownerOff.key,
      'POST',
      `${base(off)}/communities`,
      { name: 'X' },
      404,
      'not_found',
    );

    // Sandbox: instância de teste não tem grupos.
    const sandboxId = await db.withTenant(ownerA.tenantId, async (tx) => {
      const [row] = await tx.query<{ id: string }>(
        `INSERT INTO instances (tenant_id, project_id, mode, name, status)
         VALUES ($1, $2, 'test', 'Sandbox', 'connected') RETURNING id`,
        [ownerA.tenantId, ownerA.projectId],
      );
      return String(row?.id);
    });
    await problem(
      testKeyA,
      'GET',
      `/v1/instances/${toPublicId('inst', sandboxId)}/groups`,
      undefined,
      404,
      'not_found',
    );

    // Desconectada no fornecedor.
    const offline = await newInstance(ownerA);
    fake.simulateDisconnect(offline.ref.replace(/^zp_/, ''));
    await problem(
      ownerA.key,
      'GET',
      `${base(offline)}/groups`,
      undefined,
      409,
      'instance_disconnected',
    );

    // Conta suspensa: lê, mas não escreve.
    const suspended = await newInstance(ownerB, '+5511900006666');
    await db.withTenant(ownerB.tenantId, (tx) =>
      tx.query(`UPDATE tenants SET status = 'suspended' WHERE id = $1`, [ownerB.tenantId]),
    );
    try {
      await ok(ownerB.key, 'GET', `${base(suspended)}/groups`, undefined, 200, validateGroupList);
      await problem(
        ownerB.key,
        'POST',
        `${base(suspended)}/groups`,
        { name: 'X' },
        403,
        'account_suspended',
      );
    } finally {
      await db.withTenant(ownerB.tenantId, (tx) =>
        tx.query(`UPDATE tenants SET status = 'active' WHERE id = $1`, [ownerB.tenantId]),
      );
    }

    // Sem fornecedor de produção configurado: 503.
    const bare = createApp({
      reporter: { bindRequest: () => {}, capture: () => {} },
      logger: () => {},
      groups: { live: () => null },
    });
    const instance = await newInstance(ownerA);
    const res = await bare.request(
      new Request(new URL(`${base(instance)}/groups`, BASE), {
        headers: { Authorization: `Bearer ${ownerA.key}` },
      }),
      undefined,
      env,
    );
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({ code: 'provider_unavailable' });
  });

  it('aviso em massa nos grupos da API alimenta o kill-switch e a pausa bloqueia a escrita', async () => {
    // Os grupos criados aqui recebem mensagem pela rota de envio, que grava o sinal
    // `group_broadcast` (D-142). Passou do limiar: a conta pausa e grupos viram só leitura.
    const owner = await seedOwner('Conta do aviso em grupo');
    env = { ...env, INTERNAL_TENANT_IDS: `${env.INTERNAL_TENANT_IDS}, ${owner.tenantId}` };
    const instance = await newInstance(owner, '+5511900007777');
    const groups: GroupBody[] = [];
    for (const name of ['Turma 1', 'Turma 2']) {
      groups.push(
        await ok<GroupBody>(
          owner.key,
          'POST',
          `${base(instance)}/groups`,
          { name, participants: [ALICE] },
          201,
          validateGroup,
        ),
      );
    }
    for (const group of groups) {
      const sent = await call(owner.key, 'POST', `${GUARDED}/${instance.publicId}/messages`, {
        to: group.chat_id,
        text: 'Promoção de hoje',
      });
      expect(sent.status, JSON.stringify(sent.body)).toBe(201);
      expect(sent.body).toMatchObject({ chat: { chat_id: group.chat_id, type: 'group' } });
    }
    const signals = await db.withTenant(owner.tenantId, (tx) =>
      tx.query<{ kind: string }>('SELECT kind FROM abuse_signals WHERE tenant_id = $1', [
        owner.tenantId,
      ]),
    );
    expect(signals.map((row) => row.kind)).toEqual(['group_broadcast', 'group_broadcast']);
    expect(killAlerts.sent).toEqual([
      expect.objectContaining({ tenantId: owner.tenantId, signal: 'group_broadcast' }),
    ]);
    // Conta pausada: lê os grupos, mas não cria nem muda.
    await ok(owner.key, 'GET', `${base(instance)}/groups`, undefined, 200, validateGroupList);
    await problem(
      owner.key,
      'POST',
      `${base(instance)}/groups`,
      { name: 'Turma 3' },
      403,
      'account_suspended',
    );
    await problem(
      owner.key,
      'PATCH',
      `${base(instance)}/groups/${groups[0]?.chat_id}`,
      { name: 'Outro nome' },
      403,
      'account_suspended',
    );
  });

  describe('menção em grupo para o agente (mentions_me)', () => {
    const received = (events: WebhookEvent[]) => {
      const found = events.find((e) => e.type === 'message.received');
      expect(found).toBeDefined();
      return found?.data as Record<string, unknown>;
    };

    it('por telefone: mentionedJid com o número conectado', async () => {
      const instance = await newInstance(ownerA);
      await ingest(instance, 'connection.update.open', { groupMentions: true });
      const data = received(
        await ingest(instance, 'messages.upsert.group-mention', { groupMentions: true }),
      );
      expect(data.mentions_me).toBe(true);
      expect(data.chat).toMatchObject({ type: 'group' });
      // O JID mencionado não vaza no evento.
      expect(JSON.stringify(data)).not.toMatch(/@s\.whatsapp|@lid|@g\.us/);
    });

    it('por @lid: o LID vem do connection.update ou do eco do próprio número no grupo', async () => {
      const withLid = await newInstance(ownerA);
      await ingest(withLid, 'connection.update.open-with-lid', { groupMentions: true });
      expect(
        received(
          await ingest(withLid, 'messages.upsert.group-mention-lid', { groupMentions: true }),
        ).mentions_me,
      ).toBe(true);
      expect(
        received(
          await ingest(withLid, 'messages.upsert.group-mention-other', { groupMentions: true }),
        ).mentions_me,
      ).toBe(false);

      // Sem LID no connection.update: ainda não sabe; aprende pelo eco `fromMe` no grupo.
      const learning = await newInstance(ownerA);
      await ingest(learning, 'connection.update.open', { groupMentions: true });
      expect(
        received(
          await ingest(learning, 'messages.upsert.group-mention-lid', { groupMentions: true }),
        ).mentions_me,
      ).toBe(false);
      await ingest(learning, 'messages.upsert.group-from-me-lid', { groupMentions: true });
      const [row] = await db.withTenant(ownerA.tenantId, (tx) =>
        tx.query<{ lid: string | null }>(
          'SELECT lid FROM instance_connections WHERE instance_id = $1',
          [learning.instanceId],
        ),
      );
      expect(row?.lid).toBe('100000000000009@lid');
      expect(
        received(
          await ingest(learning, 'messages.upsert.group-mention-lid', {
            groupMentions: true,
            messageId: '3EB0EXEMPLOMENCAOLID2',
          }),
        ).mentions_me,
      ).toBe(true);
    });

    it('grupo sem menção: false; conversa direta e flag desligada: sem o campo', async () => {
      const instance = await newInstance(ownerA);
      await ingest(instance, 'connection.update.open', { groupMentions: true });
      expect(
        received(await ingest(instance, 'messages.upsert.group', { groupMentions: true }))
          .mentions_me,
      ).toBe(false);
      expect(
        received(await ingest(instance, 'messages.upsert.text', { groupMentions: true })),
      ).not.toHaveProperty('mentions_me');

      const off = await newInstance(ownerA);
      await ingest(off, 'connection.update.open');
      expect(received(await ingest(off, 'messages.upsert.group-mention'))).not.toHaveProperty(
        'mentions_me',
      );
    });
  });
});
