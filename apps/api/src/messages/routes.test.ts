// "Pronto quando" da F2-07: telefone em 5 formatos, `invalid_phone` com `hint`, timeout vira
// `202` + `message.sent`. App inteiro (Hono + Better Auth de verdade) contra o Postgres local
// (PGlite); o sandbox é o `SandboxEngine` da F2-06 atrás de um `DurableObjectNamespace` falso, e
// a produção é o `FakeProvider` (nada de chamada real).
import { PROBLEM_CONTENT_TYPE, type Problem, type WebhookEvent } from '@zapet/contracts';
import openapiYaml from '@zapet/contracts/openapi.yaml?raw';
import { createDb, type Db } from '@zapet/db';
import {
  FakeProvider,
  type OutgoingMessage,
  type Provider,
  ProviderError,
  type SendResult,
} from '@zapet/provider';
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
import { sandboxPhone } from '../instances/store.js';
import type { LogEntry } from '../log.js';
import { SandboxClient, type SandboxNamespace } from '../sandbox/client.js';
import { MemorySandboxStorage, SandboxEngine, type SandboxTarget } from '../sandbox/engine.js';
import { handleSandboxRequest } from '../sandbox/protocol.js';
import { schema } from '../test/openapi.js';
import {
  SANDBOX_PUMP_DELAYS_SECONDS,
  type WebhookQueue,
  type WebhookQueueMessage,
  webhookQueueFromEnv,
} from '../webhooks/queue.js';
import { messagesRoutes } from './routes.js';
import type { LateFailure } from './send.js';

const BASE = 'http://localhost:8787';
/** Montagens extras, só no teste: sandbox lento e produção com o `FakeProvider`. */
const SLOW = '/v1/_slow/instances';
const LIVE = '/v1/_live/instances';
const HOOKS = '/v1/_hooks/instances';
const HOOKS_DOWN = '/v1/_hooks_down/instances';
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
  const app = createApp({
    reporter: { bindRequest: () => {}, capture: () => {} },
    logger: (entry) => logs.push(entry),
    auth: { mailer, fetch: fakeSiteverify() },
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
  app.route(
    LIVE,
    messagesRoutes({
      live: { provider: () => live.provider },
      waitMs: FAST_WAIT_MS,
      onLateFailure: (failure) => late.push(failure),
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
    it('declara POST com 201, 202, 4XX e 5XX', () => {
      const doc = parse(openapiYaml) as {
        paths: Record<string, { post?: { responses: Record<string, unknown> } }>;
      };
      const responses = doc.paths['/v1/instances/{instance_id}/messages']?.post?.responses ?? {};
      expect(Object.keys(responses).sort()).toEqual(['201', '202', '4XX', '5XX']);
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

  it('nenhum log com telefone ou conteúdo de mensagem (D-40)', () => {
    const dump = JSON.stringify(logs);
    for (const needle of ['95555', '99999', 'segredo', 'Olá', 'Pedido saiu']) {
      expect(dump).not.toContain(needle);
    }
  });
});
