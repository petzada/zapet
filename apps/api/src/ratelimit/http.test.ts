// Rate limit na borda HTTP (F2-09, D-49): o envio de verdade (`messagesRoutes` no `createApp`,
// com o `onError` do app) diante do DO `RateLimiter` atrás de um namespace falso com relógio
// controlado, e o sandbox da F2-06. A key e o banco são fixados por um middleware do teste (a
// rota reaproveita a key já resolvida): aqui só importa o limite, não a autenticação.
import { PROBLEM_CONTENT_TYPE, type Problem } from '@zapet/contracts';
import type { Db } from '@zapet/db';
import { Hono } from 'hono';
import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../app.js';
import type { Env } from '../env.js';
import { toPublicId } from '../ids.js';
import { sandboxPhone } from '../instances/store.js';
import type { ApiKeyAuth, ApiKeyEnv } from '../keys/middleware.js';
import type { LogEntry } from '../log.js';
import {
  handleIdempotencyRequest,
  IdempotencyClient,
  IdempotencyEngine,
  type IdempotencyNamespace,
  MemoryIdempotencyStorage,
} from '../messages/idempotency-store.js';
import { messagesRoutes } from '../messages/routes.js';
import { SandboxClient, type SandboxNamespace } from '../sandbox/client.js';
import { MemorySandboxStorage, SandboxEngine } from '../sandbox/engine.js';
import { handleSandboxRequest } from '../sandbox/protocol.js';
import { schema } from '../test/openapi.js';
import { RateLimitClient, type RateLimitNamespace } from './client.js';
import { handleRateLimitRequest, RateLimitState } from './durable-object.js';
import { readRateLimit } from './http.js';

const BASE = 'http://localhost:8787';
const MOUNT = '/t/instances';
const validateProblem = schema('Problem');

function fakeSandbox(): SandboxNamespace {
  const engines = new Map<string, SandboxEngine>();
  return {
    idFromName: (name) => name,
    get: (id: never) => {
      const name = id as unknown as string;
      let engine = engines.get(name);
      if (!engine) {
        engine = new SandboxEngine(new MemorySandboxStorage());
        engines.set(name, engine);
      }
      const current = engine;
      return { fetch: (request: Request) => handleSandboxRequest(current, request) };
    },
  };
}

function fakeRateLimit(clock: { now: number }) {
  const states = new Map<string, RateLimitState>();
  const namespace: RateLimitNamespace = {
    idFromName: (name) => name,
    get: (id: never) => {
      const name = id as unknown as string;
      let state = states.get(name);
      if (!state) {
        state = new RateLimitState(() => clock.now);
        states.set(name, state);
      }
      const current = state;
      return { fetch: (request: Request) => handleRateLimitRequest(current, request) };
    },
  };
  return { namespace, names: () => [...states.keys()] };
}

/** Banco falso: só a consulta da instância do envio (`findInstanceForSend`). */
function fakeDb(auth: ApiKeyAuth): Db {
  return {
    withTenant: async (_tenantId: string, fn: (tx: unknown) => Promise<unknown>) =>
      fn({
        query: async (_sql: string, params: unknown[]) => [
          {
            id: String(params[1]),
            project_id: auth.projectId,
            mode: 'test',
            status: 'connected',
            provider_instance_name: null,
          },
        ],
      }),
  } as unknown as Db;
}

/** Idempotência da F2-08 em memória (um engine por nome de DO). */
function memoryIdempotency(): IdempotencyClient {
  const objects = new Map<string, IdempotencyEngine>();
  const namespace: IdempotencyNamespace = {
    idFromName: (name: string) => name,
    get: (id: never) => {
      const name = id as unknown as string;
      let engine = objects.get(name);
      if (!engine) {
        engine = new IdempotencyEngine(new MemoryIdempotencyStorage());
        objects.set(name, engine);
      }
      const current = engine;
      return { fetch: (request: Request) => handleIdempotencyRequest(current, request) };
    },
  };
  return new IdempotencyClient(namespace);
}

function setup(options: { binding?: boolean; failing?: boolean; idempotency?: boolean } = {}) {
  const clock = { now: 0 };
  const limiter = fakeRateLimit(clock);
  const sandboxNamespace = fakeSandbox();
  const sandbox = new SandboxClient(sandboxNamespace);
  const auth: ApiKeyAuth = {
    keyId: crypto.randomUUID(),
    tenantId: crypto.randomUUID(),
    projectId: crypto.randomUUID(),
    mode: 'test',
    tenantStatus: 'active',
  };
  const logs: LogEntry[] = [];
  const app = createApp({
    reporter: { bindRequest: () => {}, capture: () => {} },
    logger: (entry) => logs.push(entry),
  });
  const routes = new Hono<ApiKeyEnv>();
  routes.use(async (c, next) => {
    c.set('apiKey', auth);
    c.set('db', fakeDb(auth));
    await next();
  });
  const failing: RateLimitNamespace = {
    idFromName: (name) => name,
    get: () => ({
      fetch: async () => {
        throw new TypeError('DO fora');
      },
    }),
  };
  routes.route(
    '/',
    messagesRoutes({
      sandbox,
      waitMs: 1_000,
      ...(options.idempotency && { idempotency: memoryIdempotency() }),
    }),
  );
  app.route(MOUNT, routes);
  const env = {
    ...(options.binding !== false && {
      RATE_LIMIT: (options.failing ? failing : limiter.namespace) as never,
    }),
  } as Env;

  async function newInstance(): Promise<string> {
    const instanceId = crypto.randomUUID();
    await sandbox.connect({
      tenantId: auth.tenantId,
      projectId: auth.projectId,
      instanceId,
      phone: sandboxPhone(instanceId),
    });
    return instanceId;
  }

  const send = (
    instanceId: string,
    to = '11 98888-7777',
    extra: { text?: string; headers?: Record<string, string> } = {},
  ) =>
    app.request(
      new Request(`${BASE}${MOUNT}/${toPublicId('inst', instanceId)}/messages`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...extra.headers },
        body: JSON.stringify({ to, text: extra.text ?? 'oi' }),
      }),
      undefined,
      env,
    );

  async function sentEvents(instanceId: string): Promise<number> {
    const events = await sandbox.events({
      tenantId: auth.tenantId,
      projectId: auth.projectId,
      instanceId,
      phone: sandboxPhone(instanceId),
    });
    return events.filter((e) => e.type === 'message.sent').length;
  }

  return { clock, limiter, auth, logs, newInstance, send, sentEvents };
}

function rateHeaders(response: Response) {
  return {
    limit: response.headers.get('RateLimit-Limit'),
    remaining: response.headers.get('RateLimit-Remaining'),
    reset: response.headers.get('RateLimit-Reset'),
  };
}

describe('rate limit do envio: 10 msg/s por instância, rajada de 20 (F2-09)', () => {
  it('20 envios passam; o 21º é 429 rate_limited com Retry-After e não chega ao sandbox', async () => {
    const t = setup();
    const instance = await t.newInstance();
    for (let i = 0; i < 20; i++) {
      const response = await t.send(instance);
      expect(response.status).toBe(201);
      expect(rateHeaders(response)).toEqual({
        limit: '20',
        remaining: String(19 - i),
        reset: String(Math.ceil((i + 1) / 10)),
      });
    }
    const limited = await t.send(instance);
    expect(limited.status).toBe(429);
    expect(limited.headers.get('Content-Type')).toBe(PROBLEM_CONTENT_TYPE);
    expect(limited.headers.get('Retry-After')).toBe('1');
    expect(rateHeaders(limited)).toEqual({ limit: '20', remaining: '0', reset: '2' });
    const problem = (await limited.json()) as Problem;
    expect(validateProblem(problem)).toBe(true);
    expect(problem).toMatchObject({
      status: 429,
      code: 'rate_limited',
      retry_after: 1,
      instance: `${MOUNT}/${toPublicId('inst', instance)}/messages`,
    });
    expect(problem.detail).toContain(toPublicId('inst', instance));
    expect(problem.hint).toContain('Retry-After');
    // Nenhum telefone ou conteúdo no erro.
    expect(JSON.stringify(problem)).not.toMatch(/98888|7777|"oi"/);
    expect(await t.sentEvents(instance)).toBe(20);

    // 100 ms repõem uma ficha: passa uma e a seguinte volta a ser recusada.
    t.clock.now = 100;
    expect((await t.send(instance)).status).toBe(201);
    expect((await t.send(instance)).status).toBe(429);
    // Em 1 s sustentado, 10 passam.
    let allowed = 0;
    for (let ms = 150; ms <= 1_100; ms += 50) {
      t.clock.now = ms;
      if ((await t.send(instance)).status === 201) allowed++;
    }
    expect(allowed).toBe(10);
  });

  it('idempotência antes do limite (F2-08): repetição não gasta ficha e o 429 não fica na key', async () => {
    const t = setup({ idempotency: true });
    const instance = await t.newInstance();
    const keyed = { text: 'pedido 42', headers: { 'Idempotency-Key': 'pedido-42' } };
    expect((await t.send(instance, undefined, keyed)).status).toBe(201);
    // Repetir a mesma key devolve o guardado sem gastar ficha: o balde segue com 19.
    const replay = await t.send(instance, undefined, keyed);
    expect(replay.status).toBe(201);
    // Duplicata sem key em 10 s também não gasta.
    expect((await t.send(instance, undefined, { text: 'dup' })).status).toBe(201);
    expect((await t.send(instance, undefined, { text: 'dup' })).status).toBe(200);
    // Sobram 18 fichas: 18 envios distintos passam, o seguinte é 429.
    for (let i = 0; i < 18; i++) {
      expect((await t.send(instance, undefined, { text: `msg ${i}` })).status).toBe(201);
    }
    const blocked = { text: 'pedido 43', headers: { 'Idempotency-Key': 'pedido-43' } };
    expect((await t.send(instance, undefined, blocked)).status).toBe(429);
    // O 429 não ficou guardado: com ficha de volta, a mesma key envia de verdade.
    t.clock.now = 100;
    expect((await t.send(instance, undefined, blocked)).status).toBe(201);
    expect(await t.sentEvents(instance)).toBe(21);
  });

  it('cada instância tem o próprio balde, com tenant e instância no nome do DO', async () => {
    const t = setup();
    const a = await t.newInstance();
    const b = await t.newInstance();
    for (let i = 0; i < 20; i++) await t.send(a);
    expect((await t.send(a)).status).toBe(429);
    const other = await t.send(b);
    expect(other.status).toBe(201);
    expect(other.headers.get('RateLimit-Remaining')).toBe('19');
    expect(t.limiter.names()).toEqual([
      `ratelimit:send:${t.auth.tenantId}:${a}`,
      `ratelimit:send:${t.auth.tenantId}:${b}`,
    ]);
  });

  it('o erro do sandbox depois da ficha gasta também leva os headers RateLimit-*', async () => {
    const t = setup();
    const instance = await t.newInstance();
    const disconnected = await t.send(instance, '11 99999-0409');
    expect(disconnected.status).toBe(409);
    expect(rateHeaders(disconnected)).toEqual({ limit: '20', remaining: '19', reset: '1' });
  });

  it('o número mágico 0429 do sandbox é outra coisa: simula o 429 e não esgota o balde', async () => {
    const t = setup();
    const instance = await t.newInstance();
    const magic = await t.send(instance, '11 99999-0429');
    expect(magic.status).toBe(429);
    expect(((await magic.json()) as Problem).code).toBe('rate_limited');
    expect(magic.headers.get('RateLimit-Remaining')).toBe('19');
    expect((await t.send(instance)).status).toBe(201);
  });

  it('requisição inválida não gasta ficha', async () => {
    const t = setup();
    const instance = await t.newInstance();
    const invalid = await t.send(instance, '123');
    expect(invalid.status).toBe(422);
    expect(invalid.headers.get('RateLimit-Remaining')).toBeNull();
    expect((await t.send(instance)).headers.get('RateLimit-Remaining')).toBe('19');
  });

  it('sem o binding RATE_LIMIT, não limita nem põe headers', async () => {
    const t = setup({ binding: false });
    const instance = await t.newInstance();
    for (let i = 0; i < 21; i++) {
      const response = await t.send(instance);
      expect(response.status).toBe(201);
      expect(response.headers.get('RateLimit-Limit')).toBeNull();
    }
  });

  it('DO fora: o envio passa e fica um log só com metadados', async () => {
    const t = setup({ failing: true });
    const logs: LogEntry[] = [];
    const spy = vi
      .spyOn(console, 'log')
      .mockImplementation((line: string) => logs.push(JSON.parse(line) as LogEntry));
    try {
      const instance = await t.newInstance();
      expect((await t.send(instance)).status).toBe(201);
    } finally {
      spy.mockRestore();
    }
    // O funil (F2-13) também loga aqui (sem banco no teste); o que importa é o do rate limit.
    expect(logs.filter((log) => String(log.event).startsWith('ratelimit'))).toEqual([
      expect.objectContaining({
        level: 'warn',
        event: 'ratelimit_unavailable',
        method: 'POST',
        error_name: 'TypeError',
      }),
    ]);
    expect(JSON.stringify(logs)).not.toMatch(/98888|7777/);
  });
});

describe('rate limit de leitura: 50 req/s por key (F2-09)', () => {
  it('50 leituras passam com headers; a 51ª é 429; outra key segue livre', async () => {
    const clock = { now: 0 };
    const limiter = fakeRateLimit(clock);
    const client = new RateLimitClient(limiter.namespace);
    const tenantId = crypto.randomUUID();
    const reads = new Hono<ApiKeyEnv>();
    reads.use(async (c, next) => {
      c.set('apiKey', {
        keyId: c.req.header('X-Key') ?? 'k1',
        tenantId,
        projectId: crypto.randomUUID(),
        mode: 'test',
        tenantStatus: 'active',
      });
      await next();
    });
    reads.use(readRateLimit({ client }));
    reads.get('/leitura', (c) => c.json({ ok: true }));
    // Dentro do app de verdade: `request_id` e `onError` iguais aos da API.
    const app = createApp({
      reporter: { bindRequest: () => {}, capture: () => {} },
      logger: () => {},
    });
    app.route('/t', reads);

    for (let i = 0; i < 50; i++) {
      const response = await app.request('/t/leitura');
      expect(response.status).toBe(200);
      expect(response.headers.get('RateLimit-Remaining')).toBe(String(49 - i));
    }
    const limited = await app.request('/t/leitura');
    expect(limited.status).toBe(429);
    expect(limited.headers.get('Retry-After')).toBe('1');
    const problem = (await limited.json()) as Problem;
    expect(validateProblem(problem)).toBe(true);
    expect(problem.code).toBe('rate_limited');

    const otherKey = await app.request('/t/leitura', { headers: { 'X-Key': 'k2' } });
    expect(otherKey.status).toBe(200);
    expect(otherKey.headers.get('RateLimit-Limit')).toBe('50');
  });
});
