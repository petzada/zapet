// "Pronto quando" da F2-07: telefone em 5 formatos, `invalid_phone` com `hint`, timeout vira
// `202` + `message.sent`. App inteiro (Hono + Better Auth de verdade) contra o Postgres local
// (PGlite); o sandbox é o `SandboxEngine` da F2-06 atrás de um `DurableObjectNamespace` falso, e
// a produção é o `FakeProvider` (nada de chamada real).
import { PROBLEM_CONTENT_TYPE, type Problem, type WebhookEvent } from '@zapet/contracts';
import openapiYaml from '@zapet/contracts/openapi.yaml?raw';
import { createDb, type Db } from '@zapet/db';
import {
  delegateOperations,
  FakeProvider,
  type OutgoingMessage,
  type Provider,
  ProviderError,
  type SendResult,
} from '@zapet/provider';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { memoryAlerter } from '../abuse/alert.js';
import { KILL_SWITCH_CONFIG } from '../abuse/config.js';
import { createKillSwitch, resumeTenant } from '../abuse/killswitch.js';
import { createApp } from '../app.js';
import { createMemoryMailer } from '../auth/mailer.js';
import { CURRENT_TERMS_VERSION } from '../auth/terms.js';
import { type LocalDatabase, startLocalDatabase } from '../auth/testing/harness.js';
import { fakeSiteverify } from '../auth/testing/siteverify.js';
import { TURNSTILE_TEST_SECRET_PASS, TURNSTILE_TEST_TOKEN } from '../auth/turnstile.js';
import type { Env } from '../env.js';
import { outgoingRecorder } from '../events/outgoing.js';
import { fromPublicId, toPublicId } from '../ids.js';
import { recordInbox } from '../inbox/record.js';
import { sandboxPhone } from '../instances/store.js';
import { OPEN_SIGNUP_FLAGS } from '../invites/testing.js';
import type { LogEntry } from '../log.js';
import { SandboxClient, type SandboxNamespace } from '../sandbox/client.js';
import { MemorySandboxStorage, SandboxEngine, type SandboxTarget } from '../sandbox/engine.js';
import { handleSandboxRequest } from '../sandbox/protocol.js';
import { schema } from '../test/openapi.js';
import { checkEcho } from '../webhooks/consumer.js';
import type { EchoCheckMessage } from '../webhooks/queue.js';
import {
  SANDBOX_PUMP_DELAYS_SECONDS,
  type WebhookQueue,
  type WebhookQueueMessage,
  webhookQueueFromEnv,
} from '../webhooks/queue.js';
import {
  handleIdempotencyRequest,
  IdempotencyClient,
  IdempotencyEngine,
  type IdempotencyNamespace,
  MemoryIdempotencyStorage,
} from './idempotency-store.js';
import { messagesRoutes } from './routes.js';
import type { LateFailure } from './send.js';

const BASE = 'http://localhost:8787';
/** Montagens extras, só no teste: sandbox lento e produção com o `FakeProvider`. */
const SLOW = '/v1/_slow/instances';
const LIVE = '/v1/_live/instances';
const HOOKS = '/v1/_hooks/instances';
const HOOKS_DOWN = '/v1/_hooks_down/instances';
/** Envio com a guarda de idempotência (F2-08): DO falso por tenant, como o binding `IDEMPOTENCY`. */
const IDEM = '/v1/_idem/instances';
const IDEM_FAST = '/v1/_idem_fast/instances';
/** Produção com o kill-switch de limiar baixo (F6-05): 2 números novos pausam. */
const GUARDED = '/v1/_guarded/instances';
/** Produção como no app publicado: `liveSenderFromEnv`, só com o fornecedor trocado pelo falso. */
const WIRED = '/v1/_wired/instances';
const FAST_WAIT_MS = 30;

interface MessageBody {
  id: string;
  instance_id: string;
  status: string;
  type: string;
  chat: { chat_id: string; type: string; phone: string | null; name: string | null };
  created_at: string;
}

interface Session {
  cookie: string;
  tenantId: string;
  defaultProjectId: string;
}

/** `DurableObjectNamespace` falso: um engine por nome de DO, com atraso opcional no `fetch`. */
function fakeNamespace() {
  const objects = new Map<string, SandboxEngine>();
  let delay: Promise<void> | null = null;
  const namespace: SandboxNamespace = {
    idFromName: (name: string) => name,
    get: (id: never) => {
      const name = id as unknown as string;
      let engine = objects.get(name);
      if (!engine) {
        engine = new SandboxEngine(new MemorySandboxStorage());
        objects.set(name, engine);
      }
      const current = engine;
      return {
        fetch: async (request: Request) => {
          const op = new URL(request.url).pathname;
          if (delay && op === '/send') await delay;
          return handleSandboxRequest(current, request);
        },
      };
    },
  };
  return {
    namespace,
    /** Segura os envios até `release()`. */
    hold(): () => void {
      let release!: () => void;
      delay = new Promise((resolve) => {
        release = resolve;
      });
      return () => {
        release();
        delay = null;
      };
    },
  };
}

/** Provider de produção sobre o `FakeProvider`, com refs `zp_...` e atraso opcional. */
function liveProvider(fake: FakeProvider, refs: Map<string, string>) {
  let delay: Promise<void> | null = null;
  const real = (ref: string) => refs.get(ref) ?? 'desconhecida';
  const provider: Provider = {
    name: 'fake',
    create: () => fake.create(),
    connect: (ref, options) => fake.connect(real(ref), options),
    qr: (ref) => fake.qr(real(ref)),
    status: (ref) => fake.status(real(ref)),
    send: async (ref: string, message: OutgoingMessage): Promise<SendResult> => {
      if (delay) await delay;
      return fake.send(real(ref), message);
    },
    disconnect: (ref) => fake.disconnect(real(ref)),
    delete: (ref) => fake.delete(real(ref)),
    ...delegateOperations(fake, real),
  };
  return {
    provider,
    hold(): () => void {
      let release!: () => void;
      delay = new Promise((resolve) => {
        release = resolve;
      });
      return () => {
        release();
        delay = null;
      };
    },
  };
}

async function eventually<T>(fn: () => Promise<T | undefined>, ms = 2_000): Promise<T> {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    const value = await fn();
    if (value !== undefined) return value;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error('condição não chegou a tempo');
}

describe('envio POST /v1/instances/{id}/messages (F2-07)', () => {
  let local: LocalDatabase;
  let env: Env;
  let db: Db;
  const mailer = createMemoryMailer();
  const logs: LogEntry[] = [];
  const sandbox = fakeNamespace();
  const sandboxClient = new SandboxClient(sandbox.namespace);
  const fake = new FakeProvider({ autoConnect: { phone: '+5511987650000' } });
  const refs = new Map<string, string>();
  const live = liveProvider(fake, refs);
  const late: LateFailure[] = [];
  const idemObjects = new Map<string, MemoryIdempotencyStorage>();
  const idemNamespace: IdempotencyNamespace = {
    idFromName: (name: string) => name,
    get: (id: never) => {
      const name = id as unknown as string;
      let storage = idemObjects.get(name);
      if (!storage) {
        storage = new MemoryIdempotencyStorage();
        idemObjects.set(name, storage);
      }
      const engine = new IdempotencyEngine(storage);
      return { fetch: (request: Request) => handleIdempotencyRequest(engine, request) };
    },
  };
  const idempotency = new IdempotencyClient(idemNamespace);
  const app = createApp({
    reporter: { bindRequest: () => {}, capture: () => {} },
    logger: (entry) => logs.push(entry),
    auth: { mailer, fetch: fakeSiteverify(), signupFlags: OPEN_SIGNUP_FLAGS },
  });
  app.route(SLOW, messagesRoutes({ sandbox: sandboxClient, waitMs: FAST_WAIT_MS }));
  // Fila dos webhooks (F2-10): uma que grava o que recebe e outra fora do ar.
  const pumped: { body: WebhookQueueMessage; delaySeconds?: number | undefined }[] = [];
  const hooksQueue: WebhookQueue = {
    send: async (body, options) => {
      pumped.push({ body, delaySeconds: options?.delaySeconds });
    },
    sendBatch: async (messages) => {
      pumped.push(...messages);
    },
  };
  const downQueue: WebhookQueue = {
    send: () => Promise.reject(new Error('fila fora')),
    sendBatch: () => Promise.reject(new Error('fila fora')),
  };
  app.route(HOOKS, messagesRoutes({ webhookQueue: hooksQueue }));
  app.route(HOOKS_DOWN, messagesRoutes({ webhookQueue: downQueue }));
  app.route(IDEM, messagesRoutes({ sandbox: sandboxClient, idempotency, waitMs: 5_000 }));
  app.route(
    IDEM_FAST,
    messagesRoutes({ sandbox: sandboxClient, idempotency, waitMs: FAST_WAIT_MS }),
  );
  app.route(
    LIVE,
    messagesRoutes({
      live: { provider: () => live.provider, registerOutgoing: outgoingRecorder(() => db) },
      // Inclui gravar a conversa e o envio no banco: com 30 ms, falhava com a máquina ocupada.
      waitMs: 400,
      onLateFailure: (failure) => late.push(failure),
    }),
  );

  app.route(
    WIRED,
    messagesRoutes({
      operations: { provider: () => live.provider },
      webhookQueue: hooksQueue,
      waitMs: 5_000,
      killSwitch: null,
    }),
  );

  const killAlerts = memoryAlerter();
  app.route(
    GUARDED,
    messagesRoutes({
      live: { provider: () => live.provider, registerOutgoing: outgoingRecorder(() => db) },
      waitMs: 5_000,
      killSwitch: createKillSwitch({
        config: {
          ...KILL_SWITCH_CONFIG,
          newNumbers: { windowMs: 24 * 60 * 60 * 1000, pauseAt: 2 },
        },
        alerter: killAlerts,
        logger: () => {},
      }),
    }),
  );

  let ip = 0;
  const request = (path: string, init?: RequestInit) => {
    const req = new Request(new URL(path, BASE), init);
    ip += 1;
    req.headers.set('cf-connecting-ip', `10.7.${Math.floor(ip / 250)}.${(ip % 250) + 1}`);
    return app.request(req, undefined, env);
  };

  const dashboard = (session: Session, method: string, path: string, body?: unknown) =>
    request(path, {
      method,
      headers: {
        Cookie: session.cookie,
        Origin: BASE,
        ...(body !== undefined && { 'Content-Type': 'application/json' }),
      },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });

  const api = (key: string, method: string, path: string, body?: unknown) =>
    request(path, {
      method,
      headers: {
        Authorization: `Bearer ${key}`,
        ...(body !== undefined && { 'Content-Type': 'application/json' }),
      },
      ...(body !== undefined && {
        body: typeof body === 'string' ? body : JSON.stringify(body),
      }),
    });

  const send = (key: string, instanceId: string, body: unknown, base = '/v1/instances') =>
    api(key, 'POST', `${base}/${instanceId}/messages`, body);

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

  async function createKey(
    session: Session,
    mode: 'test' | 'live',
    projectId?: string,
  ): Promise<string> {
    const response = await dashboard(session, 'POST', '/dashboard/keys', {
      mode,
      ...(projectId !== undefined && { project_id: projectId }),
    });
    expect(response.status).toBe(201);
    return String(((await response.json()) as { key: string }).key);
  }

  async function newTestInstance(key: string): Promise<string> {
    const response = await api(key, 'POST', '/v1/instances');
    expect(response.status).toBe(201);
    return ((await response.json()) as { id: string }).id;
  }

  /** Instância de produção direto no banco (a API ainda não cria), ligada a um fake conectado. */
  async function addLiveInstance(session: Session): Promise<string> {
    const created = await fake.create();
    await fake.connect(created.ref);
    const providerRef = `zp_${crypto.randomUUID().replace(/-/g, '').slice(0, 26)}`;
    refs.set(providerRef, created.ref);
    const [row] = await db.withTenant(session.tenantId, (tx) =>
      tx.query<{ id: string }>(
        `INSERT INTO instances (tenant_id, project_id, mode, name, status, provider_instance_name)
         VALUES ($1, $2, 'live', 'Loja de verdade', 'connected', $3) RETURNING id`,
        [session.tenantId, fromPublicId('proj', session.defaultProjectId), providerRef],
      ),
    );
    return toPublicId('inst', String(row?.id));
  }

  function targetOf(session: Session, instanceId: string): SandboxTarget {
    const uuid = fromPublicId('inst', instanceId) ?? '';
    return {
      tenantId: session.tenantId,
      projectId: fromPublicId('proj', session.defaultProjectId) ?? '',
      instanceId: uuid,
      phone: sandboxPhone(uuid),
    };
  }

  const events = (session: Session, instanceId: string): Promise<WebhookEvent[]> =>
    sandboxClient.events(targetOf(session, instanceId));

  async function expectMessage(response: Response, status: number): Promise<MessageBody> {
    expect(response.status).toBe(status);
    expect(response.headers.get('Content-Type')).toContain('application/json');
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    const body = (await response.json()) as MessageBody;
    const validate = schema('Message');
    expect(validate(body), JSON.stringify(validate.errors)).toBe(true);
    return body;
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

  let ana: Session;
  let bia: Session;
  let anaTest: string;
  let anaLive: string;
  let biaTest: string;
  let anaInstance: string;

  beforeAll(async () => {
    local = await startLocalDatabase();
    env = {
      DATABASE_URL: local.url,
      BETTER_AUTH_SECRET: `${crypto.randomUUID()}${crypto.randomUUID()}`,
      BETTER_AUTH_URL: BASE,
      TURNSTILE_SECRET_KEY: TURNSTILE_TEST_SECRET_PASS,
      // O binding do Durable Object, como no Worker publicado.
      SANDBOX: sandbox.namespace as unknown as DurableObjectNamespace,
    };
    db = createDb({ connectionString: local.url, max: 1 });
    ana = await signIn('ana.envio@exemplo.test');
    bia = await signIn('bia.envio@exemplo.test');
    anaTest = await createKey(ana, 'test');
    anaLive = await createKey(ana, 'live');
    biaTest = await createKey(bia, 'test');
    anaInstance = await newTestInstance(anaTest);
  }, 60_000);

  afterAll(async () => {
    await db?.end();
    await local?.stop();
  });

  describe('contrato (OpenAPI)', () => {
    it('declara POST com 200 (dedupe), 201, 202, 429 (rate limit, F2-09), 4XX e 5XX e os headers da F2-08', () => {
      const doc = parse(openapiYaml) as {
        paths: Record<
          string,
          { post?: { responses: Record<string, unknown>; parameters?: { $ref: string }[] } }
        >;
      };
      const responses = doc.paths['/v1/instances/{instance_id}/messages']?.post?.responses ?? {};
      expect(Object.keys(responses).sort()).toEqual(['200', '201', '202', '429', '4XX', '5XX']);
      const dedupe = responses['200'] as { headers?: Record<string, unknown> };
      expect(Object.keys(dedupe.headers ?? {})).toEqual(['Zapet-Duplicate-Of']);
      const params = doc.paths['/v1/instances/{instance_id}/messages']?.post?.parameters ?? [];
      expect(params.map((p) => p.$ref)).toEqual([
        '#/components/parameters/IdempotencyKey',
        '#/components/parameters/ZapetDedupe',
      ]);
    });
  });

  describe('telefone em qualquer formato (D-19)', () => {
    it.each([
      '(11) 99999-1234',
      '11999991234',
      '+55 11 99999-1234',
      '5511999991234',
      '011 99999-1234',
    ])('"%s" envia para +5511999991234 e devolve 201 sent', async (to) => {
      const body = await expectMessage(
        await send(anaTest, anaInstance, { to, text: 'Olá do sandbox' }),
        201,
      );
      expect(body).toMatchObject({
        instance_id: anaInstance,
        status: 'sent',
        type: 'text',
        chat: { type: 'user', phone: '+5511999991234', name: null },
      });
      expect(body.id).toMatch(/^msg_[0-9A-Za-z]{22}$/);
      const sent = (await events(ana, anaInstance)).find(
        (e) => e.type === 'message.sent' && e.data.message_id === body.id,
      );
      if (!sent) throw new Error('message.sent não gravado');
      expect(sent.source).toBe('api');
      // O `chat_id` da resposta é o mesmo do evento (D-93.2).
      expect((sent.data.chat as { chat_id: string }).chat_id).toBe(body.chat.chat_id);
    });

    it('número internacional com + mantém o DDI', async () => {
      const body = await expectMessage(
        await send(anaTest, anaInstance, { to: '+1 (415) 555-2671', text: 'Hi' }),
        201,
      );
      expect(body.chat.phone).toBe('+14155552671');
    });

    it('formato ambíguo é 422 invalid_phone com hint, e nada é enviado', async () => {
      const before = (await events(ana, anaInstance)).length;
      const problem = await expectProblem(
        await send(anaTest, anaInstance, { to: '9999-000', text: 'Olá' }),
        422,
        'invalid_phone',
      );
      expect(problem.detail).toBe('"9999-000" não parece um telefone.');
      expect(problem.hint).toBe(
        'Use DDD + número, ex.: 11 99999-9999, ou +DDI para outros países.',
      );
      expect(problem.instance).toBe(`/v1/instances/${anaInstance}/messages`);

      const noArea = await expectProblem(
        await send(anaTest, anaInstance, { to: '99999-9999', text: 'Olá' }),
        422,
        'invalid_phone',
      );
      expect(noArea.hint).toMatch(/Faltou o DDD/);
      expect((await events(ana, anaInstance)).length).toBe(before);
    });

    it('chat_id de um evento serve de destino; desconhecido é 404', async () => {
      const first = await expectMessage(
        await send(anaTest, anaInstance, { to: '21 98888-7777', text: 'Primeira' }),
        201,
      );
      const again = await expectMessage(
        await send(anaTest, anaInstance, { to: first.chat.chat_id, text: 'Segunda' }),
        201,
      );
      expect(again.chat).toEqual(first.chat);
      await expectProblem(
        await send(anaTest, anaInstance, { to: 'chat_NaoExiste123', text: 'x' }),
        404,
        'not_found',
      );
    });
  });

  describe('tipos da D-22', () => {
    it.each([
      ['image', { image: { url: 'https://exemplo.com.br/a.jpg', caption: 'Promo' } }],
      ['video', { video: { url: 'https://exemplo.com.br/a.mp4' } }],
      ['audio', { audio: { url: 'https://exemplo.com.br/a.ogg', voice: true } }],
      ['document', { document: { url: 'https://exemplo.com.br/a.pdf', filename: 'a.pdf' } }],
      ['sticker', { sticker: { url: 'https://exemplo.com.br/a.webp' } }],
      ['location', { location: { latitude: -23.56, longitude: -46.65, name: 'Loja' } }],
      ['contact', { contact: { name: 'Ana', phone: '11 98888-7777' } }],
      ['reaction', { reaction: { message_id: 'msg_abc123', emoji: '👍' } }],
    ])('%s: 201 sent com o tipo certo', async (type, content) => {
      const body = await expectMessage(
        await send(anaTest, anaInstance, { to: '11 97777-6666', ...content }),
        201,
      );
      expect(body.type).toBe(type);
    });

    it('nenhuma ou duas chaves de tipo, e buttons/list/poll: 422 validation_failed', async () => {
      for (const extra of [
        {},
        { text: 'a', image: { url: 'https://exemplo.com.br/a.jpg' } },
        { buttons: [{ id: '1', title: 'Sim' }] },
        { list: {} },
        { poll: {} },
      ]) {
        const problem = await expectProblem(
          await send(anaTest, anaInstance, { to: '11 97777-6666', ...extra }),
          422,
          'validation_failed',
        );
        expect(problem.hint).toBeTruthy();
      }
    });

    it('corpo que não é objeto JSON: 400 invalid_request', async () => {
      await expectProblem(await send(anaTest, anaInstance, 'não é json'), 400, 'invalid_request');
      await expectProblem(await send(anaTest, anaInstance, '[1]'), 400, 'invalid_request');
    });
  });

  describe('números mágicos do sandbox (D-93.10)', () => {
    it('0400 → 422 invalid_phone; 0409 → 409; 0429 → 429 com Retry-After', async () => {
      await expectProblem(
        await send(anaTest, anaInstance, { to: '11 99999-0400', text: 'x' }),
        422,
        'invalid_phone',
      );
      await expectProblem(
        await send(anaTest, anaInstance, { to: '11 99999-0409', text: 'x' }),
        409,
        'instance_disconnected',
      );
      const limited = await send(anaTest, anaInstance, { to: '11 99999-0429', text: 'x' });
      expect(limited.headers.get('Retry-After')).toBe('1');
      await expectProblem(limited, 429, 'rate_limited');
    });

    it('0500 → 202 queued (falha assíncrona simulada)', async () => {
      const body = await expectMessage(
        await send(anaTest, anaInstance, { to: '11 99999-0500', text: 'x' }),
        202,
      );
      expect(body.status).toBe('queued');
    });
  });

  describe('resposta híbrida (D-78)', () => {
    it('timeout vira 202 queued, e o message.sent chega depois com o mesmo id', async () => {
      const release = sandbox.hold();
      const response = await send(
        anaTest,
        anaInstance,
        { to: '11 96666-5555', text: 'Demorou' },
        SLOW,
      );
      const body = await expectMessage(response, 202);
      expect(body.status).toBe('queued');
      const sentBefore = (await events(ana, anaInstance)).some(
        (e) => e.data.message_id === body.id,
      );
      expect(sentBefore).toBe(false);

      release();
      const sent = await eventually(async () =>
        (await events(ana, anaInstance)).find(
          (e) => e.type === 'message.sent' && e.data.message_id === body.id,
        ),
      );
      expect(sent.data.status).toBe('sent');
      expect((sent.data.chat as { chat_id: string }).chat_id).toBe(body.chat.chat_id);
    });

    it('dentro do limite, o mesmo envio responde 201 sent', async () => {
      const body = await expectMessage(
        await send(anaTest, anaInstance, { to: '11 96666-5555', text: 'Rápido' }, SLOW),
        201,
      );
      expect(body.status).toBe('sent');
    });
  });

  describe('webhooks de saída (F2-10)', () => {
    it('envio de teste pede a releitura do sandbox para virar entrega', async () => {
      pumped.length = 0;
      await expectMessage(
        await send(anaTest, anaInstance, { to: '11 95555-4444', text: 'Com webhook' }, HOOKS),
        201,
      );
      expect(pumped).toEqual(
        SANDBOX_PUMP_DELAYS_SECONDS.map((delaySeconds) => ({
          body: {
            v: 1,
            kind: 'pump',
            tenant_id: ana.tenantId,
            instance_id: fromPublicId('inst', anaInstance),
          },
          delaySeconds,
        })),
      );
    });

    it('fila fora do ar não muda a resposta do envio', async () => {
      await expectMessage(
        await send(anaTest, anaInstance, { to: '11 95555-4444', text: 'Sem fila' }, HOOKS_DOWN),
        201,
      );
    });

    it('sem WEBHOOK_SECRETS_KEY (ou sem a fila), nada é enfileirado', () => {
      const queue = {} as Queue<WebhookQueueMessage>;
      const key = 'k'.repeat(32);
      expect(webhookQueueFromEnv({ ...env, WEBHOOK_DELIVERIES: queue })).toBeNull();
      expect(webhookQueueFromEnv({ ...env, WEBHOOK_SECRETS_KEY: key })).toBeNull();
      expect(
        webhookQueueFromEnv({ ...env, WEBHOOK_DELIVERIES: queue, WEBHOOK_SECRETS_KEY: 'curta' }),
      ).toBeNull();
      expect(
        webhookQueueFromEnv({ ...env, WEBHOOK_DELIVERIES: queue, WEBHOOK_SECRETS_KEY: key }),
      ).toBe(queue);
    });
  });

  describe('instância de produção (Provider)', () => {
    it('envia pelo provider: 201 sent com o destino em E.164', async () => {
      const instanceId = await addLiveInstance(ana);
      const body = await expectMessage(
        await send(anaLive, instanceId, { to: '(11) 95555-4444', text: 'Pedido saiu' }, LIVE),
        201,
      );
      expect(body.status).toBe('sent');
      const ref = [...refs.entries()].at(-1)?.[1] ?? '';
      const outbox = fake.outbox(ref);
      expect(outbox.at(-1)?.message.to).toEqual({ phone: '+5511955554444' });
      // F3-03: o envio fica à espera do eco `fromMe`, com o `msg_...` e o `chat_id` da resposta.
      const rows = await db.withTenant(ana.tenantId, (tx) =>
        tx.query<{ message_id: string; chat_id: string; source: string; state: string }>(
          `SELECT message_id, chat_id, source, state FROM provider_messages
            WHERE tenant_id = $1 AND instance_id = $2`,
          [ana.tenantId, fromPublicId('inst', instanceId)],
        ),
      );
      expect(rows).toEqual([
        { message_id: body.id, chat_id: body.chat.chat_id, source: 'api', state: 'pending_echo' },
      ]);
    });

    it('provider lento: 202 queued; falha tardia só avisa o code', async () => {
      const instanceId = await addLiveInstance(ana);
      const release = live.hold();
      fake.failNext('send', new ProviderError('provider_unavailable', 'fora do ar'));
      const body = await expectMessage(
        await send(anaLive, instanceId, { to: '11 95555-4444', text: 'segredo' }, LIVE),
        202,
      );
      expect(body.status).toBe('queued');
      release();
      const failure = await eventually(async () => late.at(-1));
      expect(failure).toEqual({
        requestId: expect.stringMatching(/^req_[A-Za-z0-9]{20}$/),
        mode: 'live',
        code: 'provider_unavailable',
      });
    });

    it('erro do provider a tempo vira problem+json do catálogo', async () => {
      const instanceId = await addLiveInstance(ana);
      fake.failNext('send', new ProviderError('rate_limited', 'limite', { retryAfter: 3 }));
      const response = await send(anaLive, instanceId, { to: '11 95555-4444', text: 'x' }, LIVE);
      expect(response.headers.get('Retry-After')).toBe('3');
      await expectProblem(response, 429, 'rate_limited');
    });

    it('sem provider ligado (padrão do app): 503 provider_unavailable', async () => {
      const instanceId = await addLiveInstance(ana);
      await expectProblem(
        await send(anaLive, instanceId, { to: '11 95555-4444', text: 'x' }),
        503,
        'provider_unavailable',
      );
    });

    describe('ligado como no app (liveSenderFromEnv)', () => {
      const wired = async <T>(fn: () => Promise<T>): Promise<T> => {
        const saved = env;
        env = { ...env, PILOT_TENANT_IDS: ana.tenantId };
        try {
          return await fn();
        } finally {
          env = saved;
        }
      };
      const inboxRow = async (instanceId: string, messageId: string) => {
        const [row] = await db.withTenant(ana.tenantId, (tx) =>
          tx.query<{ status: string; content: unknown; type: string; source: string }>(
            `SELECT status, content, type, source FROM inbox_messages
              WHERE tenant_id = $1 AND instance_id = $2 AND id = $3`,
            [ana.tenantId, fromPublicId('inst', instanceId), messageId],
          ),
        );
        return row;
      };
      const echoCheckOf = (instanceId: string) =>
        pumped.findLast(
          (m) =>
            m.body.kind === 'echo_check' && m.body.instance_id === fromPublicId('inst', instanceId),
        );

      it('conta sem a flag: 503 e nada chega ao fornecedor', async () => {
        const instanceId = await addLiveInstance(ana);
        await expectProblem(
          await send(anaLive, instanceId, { to: '11 95555-4444', text: 'x' }, WIRED),
          503,
          'provider_unavailable',
        );
        expect(fake.outbox([...refs.values()].at(-1) ?? '')).toHaveLength(0);
      });

      it('conta do piloto: envia, guarda na Inbox e agenda a conferência do eco', async () => {
        const instanceId = await addLiveInstance(ana);
        const body = await wired(async () =>
          expectMessage(
            await send(anaLive, instanceId, { to: '11 95555-4444', text: 'Olá' }, WIRED),
            201,
          ),
        );
        expect(fake.outbox([...refs.values()].at(-1) ?? '').at(-1)?.message).toMatchObject({
          to: { phone: '+5511955554444' },
          content: { type: 'text', text: 'Olá' },
        });
        expect(await inboxRow(instanceId, body.id)).toEqual({
          status: 'queued',
          content: { type: 'text', text: 'Olá' },
          type: 'text',
          source: 'api',
        });
        const check = echoCheckOf(instanceId);
        expect(check?.delaySeconds).toBe(65);
        expect(JSON.stringify(check)).not.toContain('Olá');
        expect(JSON.stringify(check)).not.toContain('5555');
      });

      it('eco confirma: status sent, sem perder o conteúdo, e a conversa nova entra na lista', async () => {
        const instanceId = await addLiveInstance(ana);
        const uuid = fromPublicId('inst', instanceId);
        const body = await wired(async () =>
          expectMessage(
            await send(anaLive, instanceId, { to: '11 95555-4444', text: 'Olá' }, WIRED),
            201,
          ),
        );
        const lastMessageAt = await db.withTenant(ana.tenantId, async (tx) => {
          const [created] = await tx.query<{ id: string; phone: string; listed: boolean }>(
            `SELECT id, phone, last_message_at IS NOT NULL AS listed FROM chats
              WHERE tenant_id = $1 AND instance_id = $2`,
            [ana.tenantId, uuid],
          );
          expect(created).toEqual({
            id: body.chat.chat_id,
            phone: '+5511955554444',
            listed: true,
          });
          await recordInbox(tx, ana.tenantId, [
            {
              type: 'message.sent',
              created_at: new Date().toISOString(),
              instance_id: instanceId,
              source: 'api',
              data: { message_id: body.id, status: 'sent', type: 'text', chat: body.chat },
            } as unknown as WebhookEvent,
          ]);
          const [chat] = await tx.query<{ last_message_at: Date | null }>(
            'SELECT last_message_at FROM chats WHERE tenant_id = $1 AND instance_id = $2',
            [ana.tenantId, uuid],
          );
          return chat?.last_message_at;
        });
        expect(lastMessageAt).not.toBeNull();
        expect(await inboxRow(instanceId, body.id)).toMatchObject({
          status: 'sent',
          content: { type: 'text', text: 'Olá' },
        });
      });

      it('sem eco: a conferência marca sent (número conectado) uma vez, e antes do prazo não faz nada', async () => {
        const instanceId = await addLiveInstance(ana);
        const body = await wired(async () =>
          expectMessage(
            await send(anaLive, instanceId, { to: '11 95555-4444', text: 'Olá' }, WIRED),
            201,
          ),
        );
        const check = echoCheckOf(instanceId)?.body as EchoCheckMessage;
        const deps = { db, queue: hooksQueue };
        const later = new Date(Date.now() + 65_000);
        expect(await checkEcho(deps, check)).toBe(false);
        expect(await checkEcho(deps, { ...check, tenant_id: bia.tenantId }, later)).toBe(false);
        expect(await checkEcho(deps, check, later)).toBe(true);
        expect(await checkEcho(deps, check, later)).toBe(false);
        expect((await inboxRow(instanceId, body.id))?.status).toBe('sent');
      });

      it('chat_id de grupo vai para o endereço guardado; chat de outra conta é 404', async () => {
        const instanceId = await addLiveInstance(ana);
        const chatId = `chat_${'G'.repeat(22)}`;
        await db.withTenant(ana.tenantId, (tx) =>
          tx.query(
            `INSERT INTO chats (tenant_id, instance_id, id, type, address, name)
             VALUES ($1, $2, $3, 'group', 'grupo-opaco', 'Equipe')`,
            [ana.tenantId, fromPublicId('inst', instanceId), chatId],
          ),
        );
        await wired(async () => {
          const body = await expectMessage(
            await send(anaLive, instanceId, { to: chatId, text: 'Oi, grupo' }, WIRED),
            201,
          );
          expect(body.chat).toMatchObject({ chat_id: chatId, type: 'group' });
          expect(JSON.stringify(body)).not.toContain('grupo-opaco');
          await expectProblem(
            await send(anaLive, instanceId, { to: `chat_${'X'.repeat(22)}`, text: 'x' }, WIRED),
            404,
            'not_found',
          );
        });
        expect(fake.outbox([...refs.values()].at(-1) ?? '').at(-1)?.message.to).toEqual({
          address: 'grupo-opaco',
        });
      });
    });

    it('conta suspensa para o envio de produção; o teste continua (D-93.13)', async () => {
      const instanceId = await addLiveInstance(ana);
      const setStatus = (status: string) =>
        db.withTenant(ana.tenantId, (tx) =>
          tx.query('UPDATE tenants SET status = $2 WHERE id = $1', [ana.tenantId, status]),
        );
      await setStatus('suspended');
      try {
        await expectProblem(
          await send(anaLive, instanceId, { to: '11 95555-4444', text: 'x' }, LIVE),
          403,
          'account_suspended',
        );
        await expectMessage(
          await send(anaTest, anaInstance, { to: '11 95555-4444', text: 'x' }),
          201,
        );
      } finally {
        await setStatus('active');
      }
    });
  });

  describe('kill-switch automático (F6-05)', () => {
    it('passou do limiar: pausa sozinha, alerta, 403 account_suspended; despausar volta o envio', async () => {
      const cora = await signIn('cora.killswitch@exemplo.test');
      const coraLive = await createKey(cora, 'live');
      const coraTest = await createKey(cora, 'test');
      const coraSandbox = await newTestInstance(coraTest);
      const instanceId = await addLiveInstance(cora);

      await expectMessage(
        await send(coraLive, instanceId, { to: '11 95555-0001', text: 'Oi' }, GUARDED),
        201,
      );
      expect(killAlerts.sent).toEqual([]);
      // O 2º número novo passa do limiar: este envio sai, a conta pausa e o fundador é alertado.
      await expectMessage(
        await send(coraLive, instanceId, { to: '11 95555-0002', text: 'Oi' }, GUARDED),
        201,
      );
      expect(killAlerts.sent).toEqual([
        expect.objectContaining({ tenantId: cora.tenantId, signal: 'new_number', observed: 2 }),
      ]);

      const blocked = await expectProblem(
        await send(coraLive, instanceId, { to: '11 95555-0003', text: 'Oi' }, GUARDED),
        403,
        'account_suspended',
      );
      // Faixa neutra (D-87): não acusa nem fala de pagamento; o caminho é o suporte.
      expect(blocked.hint).toContain('suporte');
      expect(JSON.stringify(blocked)).not.toMatch(/pagamento|disparo|spam/i);
      // O sandbox segue funcionando na pausa (D-93.13).
      await expectMessage(
        await send(coraTest, coraSandbox, { to: '11 95555-0003', text: 'Oi' }),
        201,
      );

      expect(await resumeTenant(db, cora.tenantId, { resumedBy: 'admin:teste' })).toEqual({
        resumed: true,
      });
      // Despausado: o envio volta, e os números de antes da despausa não pausam de novo.
      await expectMessage(
        await send(coraLive, instanceId, { to: '11 95555-0003', text: 'Oi' }, GUARDED),
        201,
      );
      expect(killAlerts.sent).toHaveLength(1);
    });
  });

  describe('alcance da key e isolamento entre tenants', () => {
    it('o tenant B não envia pela instância do tenant A (404)', async () => {
      await expectProblem(
        await send(biaTest, anaInstance, { to: '11 95555-4444', text: 'x' }),
        404,
        'not_found',
      );
    });

    it('key de produção com instância de teste: 409 instance_mode_mismatch', async () => {
      await expectProblem(
        await send(anaLive, anaInstance, { to: '11 95555-4444', text: 'x' }),
        409,
        'instance_mode_mismatch',
      );
    });

    it('id malformado: 404; sem key: 401', async () => {
      await expectProblem(
        await send(anaTest, 'inst_x', { to: '11 95555-4444', text: 'x' }),
        404,
        'not_found',
      );
      const response = await request(`/v1/instances/${anaInstance}/messages`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ to: '11 95555-4444', text: 'x' }),
      });
      await expectProblem(response, 401, 'invalid_api_key');
    });
  });

  describe('idempotência e dedupe (F2-08, D-47, D-93.4)', () => {
    const sendIdem = (
      key: string,
      instanceId: string,
      body: unknown,
      headers: Record<string, string> = {},
      base = IDEM,
    ) =>
      request(`${base}/${instanceId}/messages`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${key}`,
          'Content-Type': 'application/json',
          ...headers,
        },
        body: JSON.stringify(body),
      });
    const sentCount = async (session: Session, instanceId: string) =>
      (await events(session, instanceId)).filter((e) => e.type === 'message.sent').length;

    it('mesma key + mesmo corpo: mesma resposta, sem enviar de novo', async () => {
      const key = crypto.randomUUID();
      const first = await expectMessage(
        await sendIdem(
          anaTest,
          anaInstance,
          { to: '11 97777-1001', text: 'Pedido 1' },
          {
            'Idempotency-Key': key,
          },
        ),
        201,
      );
      const before = await sentCount(ana, anaInstance);
      // Mesmo corpo com as chaves em outra ordem: continua sendo o mesmo corpo.
      const again = await sendIdem(
        anaTest,
        anaInstance,
        { text: 'Pedido 1', to: '11 97777-1001' },
        { 'Idempotency-Key': key },
      );
      const replay = await expectMessage(again, 201);
      expect(replay).toEqual(first);
      expect(again.headers.get('Zapet-Duplicate-Of')).toBeNull();
      expect(await sentCount(ana, anaInstance)).toBe(before);
    });

    it('o DO não guarda telefone nem nome; a repetição por chat_id devolve o contato igual', async () => {
      const phoneSend = await expectMessage(
        await sendIdem(
          anaTest,
          anaInstance,
          { to: '11 97777-1009', text: 'Oi' },
          { 'Zapet-Dedupe': 'off' },
        ),
        201,
      );
      const chatId = phoneSend.chat.chat_id;
      const key = crypto.randomUUID();
      const first = await expectMessage(
        await sendIdem(
          anaTest,
          anaInstance,
          { to: chatId, text: 'Pelo chat' },
          { 'Idempotency-Key': key },
        ),
        201,
      );
      expect(first.chat.phone).toBe('+5511977771009');
      const replay = await expectMessage(
        await sendIdem(
          anaTest,
          anaInstance,
          { to: chatId, text: 'Pelo chat' },
          { 'Idempotency-Key': key },
        ),
        201,
      );
      expect(replay).toEqual(first);

      // Nada do que ficou nos DOs de idempotência tem o telefone (D-62, D-63).
      const stored = JSON.stringify(
        [...idemObjects.values()].flatMap((storage) => [...storage.data.values()]),
      );
      expect(stored).toContain(chatId);
      expect(stored).not.toContain('77771009');
      expect(stored).not.toContain('"phone"');
    });

    it('mesma key + corpo diferente: 422 idempotency_key_reused, nada enviado', async () => {
      const key = crypto.randomUUID();
      await expectMessage(
        await sendIdem(
          anaTest,
          anaInstance,
          { to: '11 97777-1002', text: 'Pedido 2' },
          {
            'Idempotency-Key': key,
          },
        ),
        201,
      );
      const before = await sentCount(ana, anaInstance);
      const problem = await expectProblem(
        await sendIdem(
          anaTest,
          anaInstance,
          { to: '11 97777-1002', text: 'Pedido 3' },
          {
            'Idempotency-Key': key,
          },
        ),
        422,
        'idempotency_key_reused',
      );
      expect(problem.title).toBe('Idempotency-Key reutilizada');
      expect(problem.hint).toMatch(/key nova/);
      expect(await sentCount(ana, anaInstance)).toBe(before);
    });

    it('sem key, repetição idêntica em 10 s: 200 + Zapet-Duplicate-Of, sem enviar', async () => {
      const message = { to: '11 97777-1003', text: 'Clique duplo' };
      const first = await expectMessage(await sendIdem(anaTest, anaInstance, message), 201);
      const before = await sentCount(ana, anaInstance);
      const again = await sendIdem(anaTest, anaInstance, { ...message, to: '(11) 97777-1003' });
      const duplicate = await expectMessage(again, 200);
      expect(again.headers.get('Zapet-Duplicate-Of')).toBe(first.id);
      expect(duplicate).toEqual(first);
      expect(await sentCount(ana, anaInstance)).toBe(before);

      // Conteúdo diferente não é repetição; `Zapet-Dedupe: off` força o envio.
      const other = await expectMessage(
        await sendIdem(anaTest, anaInstance, { ...message, text: 'Outra coisa' }),
        201,
      );
      expect(other.id).not.toBe(first.id);
      const forced = await expectMessage(
        await sendIdem(anaTest, anaInstance, message, { 'Zapet-Dedupe': 'off' }),
        201,
      );
      expect(forced.id).not.toBe(first.id);
      expect(await sentCount(ana, anaInstance)).toBe(before + 2);
    });

    it('a key é por tenant: a mesma key em B não colide com A', async () => {
      const key = crypto.randomUUID();
      const biaInstance = await newTestInstance(biaTest);
      const fromAna = await expectMessage(
        await sendIdem(
          anaTest,
          anaInstance,
          { to: '11 97777-1004', text: 'De A' },
          {
            'Idempotency-Key': key,
          },
        ),
        201,
      );
      const fromBia = await expectMessage(
        await sendIdem(
          biaTest,
          biaInstance,
          { to: '11 97777-1004', text: 'De B' },
          {
            'Idempotency-Key': key,
          },
        ),
        201,
      );
      expect(fromBia.id).not.toBe(fromAna.id);
      expect(fromBia.instance_id).toBe(biaInstance);
      expect(await sentCount(bia, biaInstance)).toBe(1);
      // E o dedupe de A também não alcança B (DO por tenant).
      expect(idemObjects.size).toBeGreaterThanOrEqual(2);
    });

    it('erro não fica guardado: a mesma key repete o envio de verdade', async () => {
      const key = crypto.randomUUID();
      // Final 0409: o sandbox simula a instância desconectada (D-93.10).
      const failing = { to: '11 97777-0409', text: 'Vai falhar' };
      await expectProblem(
        await sendIdem(anaTest, anaInstance, failing, { 'Idempotency-Key': key }),
        409,
        'instance_disconnected',
      );
      await expectProblem(
        await sendIdem(anaTest, anaInstance, failing, { 'Idempotency-Key': key }),
        409,
        'instance_disconnected',
      );
      // A vaga ficou livre: a key serve para outro corpo, sem 422.
      await expectMessage(
        await sendIdem(
          anaTest,
          anaInstance,
          { to: '11 97777-1005', text: 'Agora vai' },
          {
            'Idempotency-Key': key,
          },
        ),
        201,
      );
    });

    it('202 queued também se repete igual, com o mesmo id', async () => {
      const key = crypto.randomUUID();
      const release = sandbox.hold();
      const message = { to: '11 97777-1006', text: 'Demorou' };
      const first = await expectMessage(
        await sendIdem(anaTest, anaInstance, message, { 'Idempotency-Key': key }, IDEM_FAST),
        202,
      );
      release();
      const replay = await expectMessage(
        await sendIdem(anaTest, anaInstance, message, { 'Idempotency-Key': key }, IDEM_FAST),
        202,
      );
      expect(replay).toEqual(first);
    });

    it('repetição com a primeira em andamento espera e devolve a mesma resposta', async () => {
      const key = crypto.randomUUID();
      const message = { to: '11 97777-1007', text: 'Ao mesmo tempo' };
      const before = await sentCount(ana, anaInstance);
      const release = sandbox.hold();
      const firstPromise = sendIdem(anaTest, anaInstance, message, { 'Idempotency-Key': key });
      // Espera a primeira reservar a vaga no DO antes de mandar a segunda.
      await eventually(async () =>
        [...idemObjects.values()].some((s) =>
          [...s.data.values()].some((e) => e.state === 'pending'),
        )
          ? true
          : undefined,
      );
      const secondPromise = sendIdem(anaTest, anaInstance, message, { 'Idempotency-Key': key });
      await new Promise((resolve) => setTimeout(resolve, 50));
      release();
      const [first, second] = await Promise.all([firstPromise, secondPromise]);
      const a = await expectMessage(first, 201);
      const b = await expectMessage(second, 201);
      expect(b).toEqual(a);
      expect(await sentCount(ana, anaInstance)).toBe(before + 1);
    });

    it('headers inválidos: 400 invalid_request', async () => {
      await expectProblem(
        await sendIdem(
          anaTest,
          anaInstance,
          { to: '11 97777-1008', text: 'x' },
          {
            'Idempotency-Key': 'k'.repeat(256),
          },
        ),
        400,
        'invalid_request',
      );
      await expectProblem(
        await sendIdem(
          anaTest,
          anaInstance,
          { to: '11 97777-1008', text: 'x' },
          {
            'Zapet-Dedupe': 'talvez',
          },
        ),
        400,
        'invalid_request',
      );
    });

    it('o DO guarda só hashes do pedido, nunca o corpo cru', () => {
      const entries = [...idemObjects.values()].flatMap((s) => [...s.data.entries()]);
      expect(entries.length).toBeGreaterThan(0);
      for (const [slot, entry] of entries) {
        expect(slot).toMatch(/^(key|dedupe):[0-9a-f]{64}$/);
        expect(entry.fp).toMatch(/^(dedupe:)?[0-9a-f]{64}$/);
      }
      const dump = JSON.stringify(entries);
      for (const needle of ['Pedido', 'Clique duplo', 'Ao mesmo tempo', 'Demorou']) {
        expect(dump).not.toContain(needle);
      }
    });
  });

  it('nenhum log com telefone ou conteúdo de mensagem (D-40)', () => {
    const dump = JSON.stringify(logs);
    for (const needle of ['95555', '99999', 'segredo', 'Olá', 'Pedido saiu']) {
      expect(dump).not.toContain(needle);
    }
  });
});
