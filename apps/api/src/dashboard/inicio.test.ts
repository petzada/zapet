// Rotas `/dashboard/inicio` (F2-15): app inteiro (Hono + Better Auth de verdade) contra o
// Postgres local (PGlite). Duas pessoas se cadastram por link mágico (e-mail e Turnstile falsos)
// e seguem o checklist pelo painel. O sandbox é o `SandboxEngine` da F2-06 atrás de um
// `DurableObjectNamespace` falso; a fila de webhooks é um fake que o teste esvazia rodando o
// consumidor de verdade (F2-10) contra um receptor falso.
import {
  type InicioSnapshotBody,
  isInicioSnapshotBody,
  PROBLEM_CONTENT_TYPE,
  type Problem,
  WEBHOOK_SIGNATURE_HEADER,
} from '@zapet/contracts';
import { createDb, type Db } from '@zapet/db';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createApp } from '../app.js';
import { createMemoryMailer } from '../auth/mailer.js';
import { CURRENT_TERMS_VERSION } from '../auth/terms.js';
import { type LocalDatabase, startLocalDatabase } from '../auth/testing/harness.js';
import { fakeSiteverify } from '../auth/testing/siteverify.js';
import { TURNSTILE_TEST_SECRET_PASS, TURNSTILE_TEST_TOKEN } from '../auth/turnstile.js';
import type { Env } from '../env.js';
import { OPEN_SIGNUP_FLAGS } from '../invites/testing.js';
import { recordFunnelStep } from '../metrics/funnel.js';
import { SandboxClient, type SandboxNamespace } from '../sandbox/client.js';
import { MemorySandboxStorage, SandboxEngine } from '../sandbox/engine.js';
import { handleSandboxRequest } from '../sandbox/protocol.js';
import { schema } from '../test/openapi.js';
import { processWebhookMessages, type QueueMessageLike } from '../webhooks/consumer.js';
import type { WebhookQueue, WebhookQueueMessage } from '../webhooks/queue.js';
import { SIMULATED_INBOUND_TEXT } from './inicio.js';

const BASE = 'http://localhost:8787';
const INICIO = '/dashboard/inicio';
const HOOK_URL = 'https://abc.supabase.co/functions/v1/zapet-webhook';

interface Session {
  cookie: string;
  tenantId: string;
  defaultProjectId: string;
}

/** `DurableObjectNamespace` falso: um engine por nome de DO. */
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

/**
 * Fila falsa: guarda as mensagens até o teste rodar o consumidor. As novas tentativas com atraso
 * (backoff da F2-10) ficam de fora: o teste vê só a primeira tentativa de cada entrega.
 */
function fakeQueue() {
  const pending: WebhookQueueMessage[] = [];
  const keep = (body: WebhookQueueMessage, delaySeconds?: number) => {
    if (body.kind === 'deliver' && (delaySeconds ?? 0) > 0) return;
    pending.push(body);
  };
  const queue: WebhookQueue = {
    async send(body, options) {
      keep(body, options?.delaySeconds);
    },
    async sendBatch(messages) {
      for (const message of messages) keep(message.body, message.delaySeconds);
    },
  };
  return { queue, pending };
}

describe('Início pelo painel (F2-15)', () => {
  let local: LocalDatabase;
  let env: Env;
  let db: Db;
  const mailer = createMemoryMailer();
  const sandbox = new SandboxClient(fakeNamespace());
  const fila = fakeQueue();
  /**
   * Tudo o que sai para log: o logger da API e do consumidor, o Sentry (`capture`) e o console.
   * O segredo do webhook nunca pode aparecer aqui.
   */
  const logs: unknown[] = [];
  for (const level of ['log', 'info', 'warn', 'error', 'debug'] as const) {
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
      logs.push(args);
    });
  }
  const app = createApp({
    reporter: {
      bindRequest: () => {},
      capture: (error, report) => logs.push({ error: String(error), report }),
    },
    logger: (entry) => logs.push(entry),
    auth: { mailer, fetch: fakeSiteverify(), signupFlags: OPEN_SIGNUP_FLAGS },
    inicio: { sandbox, webhookQueue: fila.queue },
  });

  let ip = 0;
  const request = (path: string, init?: RequestInit, envOverride?: Env) => {
    const req = new Request(new URL(path, BASE), init);
    ip += 1;
    req.headers.set('cf-connecting-ip', `10.4.${Math.floor(ip / 250)}.${(ip % 250) + 1}`);
    return app.request(req, undefined, envOverride ?? env);
  };

  const call = (session: Session, method: string, path: string, body?: unknown, e?: Env) =>
    request(
      path,
      {
        method,
        headers: {
          Cookie: session.cookie,
          Origin: BASE,
          ...(body !== undefined && { 'Content-Type': 'application/json' }),
        },
        ...(body !== undefined && { body: JSON.stringify(body) }),
      },
      e,
    );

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

  async function expectProblem(response: Response, status: number, code: string) {
    expect(response.status).toBe(status);
    expect(response.headers.get('Content-Type')).toBe(PROBLEM_CONTENT_TYPE);
    const body = (await response.json()) as Problem;
    const validate = schema('Problem');
    expect(validate(body), JSON.stringify(validate.errors)).toBe(true);
    expect(body.code).toBe(code);
    return body;
  }

  async function snapshotOf(response: Response, status = 200): Promise<InicioSnapshotBody> {
    expect(response.status).toBe(status);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    const body: unknown = await response.json();
    expect(isInicioSnapshotBody(body), JSON.stringify(body)).toBe(true);
    return body as InicioSnapshotBody;
  }

  /** Roda o consumidor da fila até esvaziar, entregando no receptor falso. */
  async function drainQueue(receiver: (request: Request) => Promise<Response>) {
    const delivered: Request[] = [];
    const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const req = new Request(input, init);
      delivered.push(req.clone());
      return receiver(req);
    }) as typeof globalThis.fetch;
    for (let round = 0; round < 10 && fila.pending.length > 0; round++) {
      const batch = fila.pending.splice(0);
      const messages: QueueMessageLike[] = batch.map((body) => ({
        body,
        attempts: 1,
        ack: () => {},
        retry: () => {},
      }));
      await processWebhookMessages(
        {
          db,
          queue: fila.queue,
          secretsKey: String(env.WEBHOOK_SECRETS_KEY),
          logger: (entry) => logs.push(entry),
          sandbox,
          fetch,
        },
        messages,
      );
    }
    return delivered;
  }

  let ana: Session;
  let bia: Session;

  beforeAll(async () => {
    local = await startLocalDatabase();
    env = {
      DATABASE_URL: local.url,
      // Segredos gerados na hora: nada de valor fixo no repositório.
      BETTER_AUTH_SECRET: `${crypto.randomUUID()}${crypto.randomUUID()}`,
      BETTER_AUTH_URL: BASE,
      TURNSTILE_SECRET_KEY: TURNSTILE_TEST_SECRET_PASS,
      WEBHOOK_SECRETS_KEY: `${crypto.randomUUID()}${crypto.randomUUID()}`,
    };
    db = createDb({ connectionString: local.url, max: 1 });
    ana = await signIn('ana@exemplo.test');
    bia = await signIn('bia@exemplo.test');
  }, 60_000);

  afterAll(async () => {
    vi.restoreAllMocks();
    await db?.end();
    await local?.stop();
  });

  it('sem sessão: 401; método que muda dado fora da origem do painel: 400', async () => {
    await expectProblem(await request(`${INICIO}/${ana.defaultProjectId}`), 401, 'invalid_api_key');
    const foreign = await request(`${INICIO}/${ana.defaultProjectId}/instances`, {
      method: 'POST',
      headers: { Cookie: ana.cookie, Origin: 'https://malicioso.exemplo.com' },
    });
    await expectProblem(foreign, 400, 'invalid_request');
  });

  it('retrato inicial: cadastro no funil, nenhum passo, sem instância nem webhook', async () => {
    const snapshot = await snapshotOf(await call(ana, 'GET', `${INICIO}/${ana.defaultProjectId}`));
    expect(snapshot).toMatchObject({
      project_id: ana.defaultProjectId,
      steps: {},
      instances: [],
      instance_limit: 5,
      webhook_url: null,
      first_message_delivery: null,
    });
    expect(Date.now() - Date.parse(snapshot.started_at)).toBeLessThan(5 * 60_000);
  });

  it('cria a instância de teste pela sessão: nasce conectada e conclui o passo pelo painel', async () => {
    const snapshot = await snapshotOf(
      await call(ana, 'POST', `${INICIO}/${ana.defaultProjectId}/instances`, {
        name: 'Loja da Ana',
      }),
      201,
    );
    expect(snapshot.instances).toHaveLength(1);
    expect(snapshot.instances[0]).toMatchObject({ name: 'Loja da Ana', connected: true });
    expect(snapshot.instances[0]?.id).toMatch(/^inst_/);
    expect(snapshot.instances[0]?.phone).toMatch(/^\+551190000\d{4}$/);
    expect(snapshot.steps.instance?.via).toBe('panel');
    expect(snapshot.steps.first_message).toBeUndefined();

    // Sem corpo: o nome padrão.
    const again = await snapshotOf(
      await call(ana, 'POST', `${INICIO}/${ana.defaultProjectId}/instances`),
      201,
    );
    expect(again.instances.map((i) => i.name)).toEqual(['Loja da Ana', 'Instância de teste']);
    // O passo segue com a data da 1ª.
    expect(again.steps.instance?.at).toBe(snapshot.steps.instance?.at);
  });

  it('respeita o teto de 5 instâncias de teste por projeto', async () => {
    for (let i = 0; i < 3; i++) {
      await snapshotOf(await call(ana, 'POST', `${INICIO}/${ana.defaultProjectId}/instances`), 201);
    }
    await expectProblem(
      await call(ana, 'POST', `${INICIO}/${ana.defaultProjectId}/instances`),
      422,
      'validation_failed',
    );
    await expectProblem(
      await call(ana, 'POST', `${INICIO}/${ana.defaultProjectId}/instances`, { name: '' }),
      422,
      'validation_failed',
    );
  });

  it('simular sem webhook salvo: 422 com o caminho', async () => {
    const problem = await expectProblem(
      await call(ana, 'POST', `${INICIO}/${ana.defaultProjectId}/simulate-inbound`),
      422,
      'validation_failed',
    );
    expect(problem.hint).toContain('webhook');
  });

  let secret: string;

  it('salva o webhook de teste: cria uma vez (segredo só ali) e depois só troca a URL', async () => {
    const created = await snapshotOf(
      await call(ana, 'PUT', `${INICIO}/${ana.defaultProjectId}/webhook`, { url: HOOK_URL }),
    );
    expect(created.webhook_url).toBe(HOOK_URL);
    secret = String(created.webhook_secret);
    expect(secret).toMatch(/^whsec_/);

    const changed = await snapshotOf(
      await call(ana, 'PUT', `${INICIO}/${ana.defaultProjectId}/webhook`, {
        url: `${HOOK_URL}?v=2`,
      }),
    );
    expect(changed.webhook_url).toBe(`${HOOK_URL}?v=2`);
    expect(changed).not.toHaveProperty('webhook_secret');
    const loaded = await snapshotOf(await call(ana, 'GET', `${INICIO}/${ana.defaultProjectId}`));
    expect(loaded.webhook_url).toBe(`${HOOK_URL}?v=2`);
    expect(loaded).not.toHaveProperty('webhook_secret');

    // O mesmo endpoint da F2-10: um só por projeto e modo.
    const list = (await (await call(ana, 'GET', '/dashboard/webhooks')).json()) as {
      data: unknown[];
    };
    expect(list.data).toHaveLength(1);

    // URL recusada pela F2-10: 422.
    await expectProblem(
      await call(ana, 'PUT', `${INICIO}/${ana.defaultProjectId}/webhook`, {
        url: 'http://localhost/hook',
      }),
      422,
      'validation_failed',
    );
    await expectProblem(
      await call(ana, 'PUT', `${INICIO}/${ana.defaultProjectId}/webhook`),
      400,
      'invalid_request',
    );
  });

  it('sem WEBHOOK_SECRETS_KEY, salvar o webhook não existe; o retrato continua', async () => {
    const { WEBHOOK_SECRETS_KEY: _, ...without } = env;
    await expectProblem(
      await call(
        ana,
        'PUT',
        `${INICIO}/${ana.defaultProjectId}/webhook`,
        { url: HOOK_URL },
        without,
      ),
      404,
      'not_found',
    );
    await snapshotOf(
      await call(ana, 'GET', `${INICIO}/${ana.defaultProjectId}`, undefined, without),
    );
  });

  it('app responde 500: a simulação é entregue, mas o passo do webhook não conclui', async () => {
    fila.pending.length = 0;
    const after = await snapshotOf(
      await call(ana, 'POST', `${INICIO}/${ana.defaultProjectId}/simulate-inbound`),
    );
    expect(after.steps.first_webhook).toBeUndefined();
    expect(fila.pending.some((m) => m.kind === 'pump')).toBe(true);
    const delivered = await drainQueue(async () => new Response('erro', { status: 500 }));
    const types = await Promise.all(
      delivered.map(async (r) => ((await r.json()) as { type: string }).type),
    );
    expect(types).toContain('message.received');
    const loaded = await snapshotOf(await call(ana, 'GET', `${INICIO}/${ana.defaultProjectId}`));
    expect(loaded.steps.first_webhook).toBeUndefined();
  });

  it('simular mensagem recebida: o sandbox gera message.received, o app responde 2xx e o passo conclui', async () => {
    fila.pending.length = 0;
    await snapshotOf(await call(ana, 'POST', `${INICIO}/${ana.defaultProjectId}/simulate-inbound`));
    const delivered = await drainQueue(async () => new Response('ok', { status: 200 }));
    // Só a mensagem nova: a anterior já tem entrega (a de 500 ficou para o backoff).
    const bodies = await Promise.all(
      delivered.map(async (r) => (await r.json()) as { type: string }),
    );
    const received = bodies.filter((b) => b.type === 'message.received');
    expect(received.length).toBeGreaterThanOrEqual(1);
    const event = received.at(-1) as unknown as {
      project_id: string;
      livemode: boolean;
      data: { message: { content: { text: string } } };
    };
    expect(event.project_id).toBe(ana.defaultProjectId);
    expect(event.livemode).toBe(false);
    expect(JSON.stringify(event)).toContain(SIMULATED_INBOUND_TEXT);
    expect(delivered.at(-1)?.url).toBe(`${HOOK_URL}?v=2`);
    expect(delivered.at(-1)?.headers.get(WEBHOOK_SIGNATURE_HEADER)).toMatch(/^t=\d+,v1=/);

    const loaded = await snapshotOf(await call(ana, 'GET', `${INICIO}/${ana.defaultProjectId}`));
    expect(loaded.steps.first_webhook).toBeDefined();
    expect(loaded.steps.instance).toBeDefined();
    expect(secret).not.toBe('');
  });

  it('o segredo do webhook nunca vai para log', () => {
    expect(secret).toMatch(/^whsec_/);
    const text = JSON.stringify(logs);
    expect(text).not.toContain(secret);
    expect(text).not.toContain('whsec_');
  });

  it('1ª mensagem do funil: canal e agente do MCP aparecem no retrato', async () => {
    await recordFunnelStep(db, {
      tenantId: ana.tenantId,
      step: 'first_message',
      via: 'mcp',
      agent: 'Cursor',
      delivery: 'simulated',
    });
    const loaded = await snapshotOf(await call(ana, 'GET', `${INICIO}/${ana.defaultProjectId}`));
    expect(loaded.steps.first_message).toMatchObject({ via: 'mcp', agent: 'Cursor' });
    expect(loaded.first_message_delivery).toBe('simulated');
  });

  it('o tenant B não vê o tenant A', async () => {
    const anaProject = ana.defaultProjectId;
    // Nem ler, nem criar instância, nem salvar webhook, nem simular no projeto da Ana.
    await expectProblem(await call(bia, 'GET', `${INICIO}/${anaProject}`), 404, 'not_found');
    await expectProblem(
      await call(bia, 'POST', `${INICIO}/${anaProject}/instances`),
      404,
      'not_found',
    );
    await expectProblem(
      await call(bia, 'PUT', `${INICIO}/${anaProject}/webhook`, { url: 'https://bia.exemplo.com' }),
      404,
      'not_found',
    );
    await expectProblem(
      await call(bia, 'POST', `${INICIO}/${anaProject}/simulate-inbound`),
      404,
      'not_found',
    );
    await expectProblem(await call(bia, 'GET', `${INICIO}/proj_invalido`), 404, 'not_found');

    // O retrato da Bia é só dela: nada do funil, das instâncias ou do webhook da Ana.
    const own = await snapshotOf(await call(bia, 'GET', `${INICIO}/${bia.defaultProjectId}`));
    expect(own).toMatchObject({ steps: {}, instances: [], webhook_url: null });

    // E a Ana segue com as 5 instâncias e o webhook dela.
    const anas = await snapshotOf(await call(ana, 'GET', `${INICIO}/${anaProject}`));
    expect(anas.instances).toHaveLength(5);
    expect(anas.webhook_url).toBe(`${HOOK_URL}?v=2`);
  });

  it('simular sem instância conectada: 422', async () => {
    await snapshotOf(
      await call(bia, 'PUT', `${INICIO}/${bia.defaultProjectId}/webhook`, {
        url: 'https://bia.exemplo.com/hook',
      }),
    );
    const problem = await expectProblem(
      await call(bia, 'POST', `${INICIO}/${bia.defaultProjectId}/simulate-inbound`),
      422,
      'validation_failed',
    );
    expect(problem.hint).toContain('instância');
  });
});
