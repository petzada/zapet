// "Pronto quando" da F2-11: log de entregas ("últimos N" da lista e do backlog), reenviar,
// descartar e "Enviar evento de teste", pelo app inteiro (Hono + Better Auth de verdade) contra
// o Postgres local (PGlite) com as migrations do repositório. A fila é em memória, o receptor é
// um `fetch` falso e a assinatura é conferida com o HMAC do Node.
import { createHmac } from 'node:crypto';
import { PROBLEM_CONTENT_TYPE, type Problem, type WebhookEvent } from '@zapet/contracts';
import { createDb, type Db } from '@zapet/db';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { createMemoryMailer } from '../auth/mailer.js';
import { CURRENT_TERMS_VERSION } from '../auth/terms.js';
import { type LocalDatabase, startLocalDatabase } from '../auth/testing/harness.js';
import { fakeSiteverify } from '../auth/testing/siteverify.js';
import { TURNSTILE_TEST_SECRET_PASS, TURNSTILE_TEST_TOKEN } from '../auth/turnstile.js';
import type { Env } from '../env.js';
import { fromPublicId, toPublicId } from '../ids.js';
import { OPEN_SIGNUP_FLAGS } from '../invites/testing.js';
import type { LogEntry } from '../log.js';
import { randomId } from '../sandbox/engine.js';
import { schema } from '../test/openapi.js';
import { processWebhookMessages } from './consumer.js';
import { BACKLOG_TTL_HOURS } from './log.js';
import { dispatchEvents, type WebhookQueue, type WebhookQueueMessage } from './queue.js';

const BASE = 'http://localhost:8787';
const HOOKS = '/dashboard/webhooks';
const RECEIVER = 'https://receptor.exemplo.com.br/zapet';
const validateEvent = schema('WebhookEvent');

interface Session {
  cookie: string;
  tenantId: string;
  defaultProjectId: string;
}

interface DeliveryBody {
  id: string;
  webhook_id: string;
  event_id: string;
  event_type: string;
  kind: 'event' | 'test' | 'redelivery';
  redelivery_of: string | null;
  redelivered: boolean;
  status: string;
  attempts: number;
  max_attempts: number;
  last_status_code: number | null;
  last_error: string | null;
  created_at: string;
  payload?: WebhookEvent;
  response_body?: string | null;
  attempt_log?: { attempt: number; at: string; status_code: number | null; error: string | null }[];
}

/** Fila em memória com o que foi enviado. */
class MemoryQueue implements WebhookQueue {
  readonly pending: WebhookQueueMessage[] = [];
  async send(body: WebhookQueueMessage) {
    this.pending.push(structuredClone(body));
  }
  async sendBatch(messages: Iterable<{ body: WebhookQueueMessage }>) {
    for (const m of messages) await this.send(m.body);
  }
}

/** Receptor de teste: grava cada POST e responde 200 ou 500. */
function receiver() {
  const calls: { headers: Headers; body: string }[] = [];
  let status = 200;
  const fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ headers: new Headers(init?.headers), body: String(init?.body) });
    return new Response(status === 200 ? 'ok' : 'Internal Server Error', { status });
  }) as typeof globalThis.fetch;
  return {
    calls,
    fetch,
    events: () => calls.map((c) => JSON.parse(c.body) as WebhookEvent),
    respond: (next: number) => {
      status = next;
    },
  };
}

describe('Log de entregas dos webhooks (F2-11)', () => {
  let local: LocalDatabase;
  let env: Env;
  let db: Db;
  let queue: MemoryQueue;
  let logs: LogEntry[];
  const rx = receiver();
  const mailer = createMemoryMailer();
  const app = createApp({
    reporter: { bindRequest: () => {}, capture: () => {} },
    logger: (entry) => logs.push(entry),
    auth: { mailer, fetch: fakeSiteverify(), signupFlags: OPEN_SIGNUP_FLAGS },
    webhooks: { fetch: rx.fetch },
  });

  let ip = 0;
  const request = (path: string, init?: RequestInit) => {
    const req = new Request(new URL(path, BASE), init);
    ip += 1;
    req.headers.set('cf-connecting-ip', `10.4.${Math.floor(ip / 250)}.${(ip % 250) + 1}`);
    return app.request(req, undefined, env);
  };

  const call = (session: Session, method: string, path: string, body?: unknown) =>
    request(path, {
      method,
      headers: {
        Cookie: session.cookie,
        Origin: BASE,
        ...(body !== undefined && { 'Content-Type': 'application/json' }),
      },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });

  async function json<T>(response: Response, status: number): Promise<T> {
    expect(response.status, await response.clone().text()).toBe(status);
    return (await response.json()) as T;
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

  /** Eventos novos do sandbox do tenant, como a releitura da F2-10 faria. */
  async function emit(session: Session, texts: string[]): Promise<string[]> {
    const events: WebhookEvent[] = texts.map((text, i) => ({
      id: randomId('evt'),
      type: 'message.received',
      // Um milissegundo de distância: a ordem "mais recente" fica determinística.
      created_at: new Date(Date.now() + i).toISOString(),
      livemode: false,
      project_id: session.defaultProjectId,
      instance_id: toPublicId('inst', crypto.randomUUID()),
      connected_phone: '+5511999990000',
      api_version: 'v1',
      from_me: false,
      source: 'phone',
      redelivered: false,
      data: { message: { type: 'text', text } },
    }));
    await dispatchEvents(db, queue, session.tenantId, events);
    return events.map((e) => e.id);
  }

  /** Processa a fila até esvaziar (o atraso do backoff é ignorado). */
  async function drain(): Promise<void> {
    for (let guard = 0; queue.pending.length > 0 && guard < 200; guard++) {
      const body = queue.pending.shift();
      await processWebhookMessages(
        {
          db,
          queue,
          secretsKey: String(env.WEBHOOK_SECRETS_KEY),
          logger: (entry) => logs.push(entry),
          sandbox: null,
          fetch: rx.fetch,
        },
        [{ body, attempts: 1, ack: () => {}, retry: () => {} }],
      );
    }
  }

  function verifySignature(callIndex: number) {
    const c = rx.calls[callIndex];
    const match = /^t=(\d+),v1=([0-9a-f]{64})$/.exec(c?.headers.get('Zapet-Signature') ?? '');
    expect(match).not.toBeNull();
    const expected = createHmac('sha256', secret).update(`${match?.[1]}.${c?.body}`).digest('hex');
    expect(match?.[2]).toBe(expected);
  }

  let ana: Session;
  let bia: Session;
  let hook: string;
  let secret: string;
  let biaHook: string;

  beforeAll(async () => {
    local = await startLocalDatabase();
    queue = new MemoryQueue();
    env = {
      DATABASE_URL: local.url,
      // Segredos gerados na hora: nada de valor fixo no repositório.
      BETTER_AUTH_SECRET: `${crypto.randomUUID()}${crypto.randomUUID()}`,
      BETTER_AUTH_URL: BASE,
      TURNSTILE_SECRET_KEY: TURNSTILE_TEST_SECRET_PASS,
      WEBHOOK_SECRETS_KEY: `${crypto.randomUUID()}${crypto.randomUUID()}`,
      WEBHOOK_DELIVERIES: {
        send: (body: WebhookQueueMessage) => queue.send(body),
        sendBatch: (messages: Iterable<{ body: WebhookQueueMessage }>) => queue.sendBatch(messages),
      } as unknown as NonNullable<Env['WEBHOOK_DELIVERIES']>,
    };
    db = createDb({ connectionString: local.url, max: 1 });
    ana = await signIn('ana@exemplo.test');
    bia = await signIn('bia@exemplo.test');
    const created = await json<{ id: string; secret: string }>(
      await call(ana, 'POST', HOOKS, { mode: 'test', url: RECEIVER }),
      201,
    );
    hook = created.id;
    secret = created.secret;
    biaHook = (
      await json<{ id: string }>(
        await call(bia, 'POST', HOOKS, { mode: 'test', url: 'https://bia.exemplo.com.br/h' }),
        201,
      )
    ).id;
  }, 60_000);

  afterAll(async () => {
    await db?.end();
    await local?.stop();
  });

  beforeEach(() => {
    rx.calls.length = 0;
    rx.respond(200);
    queue.pending.length = 0;
    logs = [];
  });

  it('"Enviar evento de teste": envelope de exemplo assinado, uma tentativa, resultado na hora', async () => {
    const sent = await json<DeliveryBody>(await call(ana, 'POST', `${HOOKS}/${hook}/test`), 201);
    expect(sent.id).toMatch(/^dlv_[0-9A-Za-z]{22}$/);
    expect(sent).toMatchObject({
      webhook_id: hook,
      event_type: 'message.received',
      kind: 'test',
      status: 'succeeded',
      attempts: 1,
      max_attempts: 1,
      last_status_code: 200,
      response_body: 'ok',
      redelivery_of: null,
      redelivered: false,
    });
    expect(sent.attempt_log).toEqual([
      {
        attempt: 1,
        at: expect.any(String),
        status_code: 200,
        latency_ms: expect.any(Number),
        error: null,
      },
    ]);
    expect(rx.calls).toHaveLength(1);
    verifySignature(0);
    const [event] = rx.events();
    expect(validateEvent(event), JSON.stringify(validateEvent.errors)).toBe(true);
    expect(event).toMatchObject({
      id: sent.event_id,
      type: 'message.received',
      livemode: false,
      project_id: ana.defaultProjectId,
      data: { test: true },
    });
    expect(sent.payload).toEqual(event);

    // Outro tipo, e o app fora do ar: falha mostrada na hora, sem nova tentativa nem pausa.
    rx.respond(500);
    const failed = await json<DeliveryBody>(
      await call(ana, 'POST', `${HOOKS}/${hook}/test`, { type: 'instance.disconnected' }),
      201,
    );
    expect(failed).toMatchObject({
      event_type: 'instance.disconnected',
      status: 'failed',
      attempts: 1,
      last_status_code: 500,
      last_error: 'http_status',
      response_body: 'Internal Server Error',
    });
    expect(queue.pending).toEqual([]);
    const endpoint = await json<{ status: string }>(
      await call(ana, 'GET', `${HOOKS}/${hook}`),
      200,
    );
    expect(endpoint.status).toBe('active');

    await expectProblem(
      await call(ana, 'POST', `${HOOKS}/${hook}/test`, { type: 'call.received' }),
      422,
      'validation_failed',
    );
  });

  it('lista os últimos N, da mais nova para a mais antiga, com cursor e filtro de falhas', async () => {
    await emit(ana, ['um', 'dois', 'três']);
    await drain();
    expect(rx.calls).toHaveLength(3);

    const first = await json<{ data: DeliveryBody[]; has_more: boolean }>(
      await call(ana, 'GET', `${HOOKS}/${hook}/deliveries?limit=2`),
      200,
    );
    expect(first.has_more).toBe(true);
    expect(first.data).toHaveLength(2);
    // A lista não traz o envelope nem a resposta: só o detalhe.
    expect(first.data[0]).not.toHaveProperty('payload');
    expect(first.data[0]).not.toHaveProperty('response_body');

    const all = await json<{ data: DeliveryBody[]; has_more: boolean }>(
      await call(ana, 'GET', `${HOOKS}/${hook}/deliveries`),
      200,
    );
    // 3 eventos agora + 2 testes antes.
    expect(all.data.map((d) => d.kind)).toEqual(['event', 'event', 'event', 'test', 'test']);
    expect(all.has_more).toBe(false);
    expect(first.data.map((d) => d.id)).toEqual(all.data.slice(0, 2).map((d) => d.id));

    const next = await json<{ data: DeliveryBody[]; has_more: boolean }>(
      await call(
        ana,
        'GET',
        `${HOOKS}/${hook}/deliveries?limit=2&starting_after=${first.data[1]?.id}`,
      ),
      200,
    );
    expect(next.data.map((d) => d.id)).toEqual(all.data.slice(2, 4).map((d) => d.id));
    expect(next.has_more).toBe(true);

    const failures = await json<{ data: DeliveryBody[] }>(
      await call(ana, 'GET', `${HOOKS}/${hook}/deliveries?failures=true`),
      200,
    );
    expect(failures.data.map((d) => d.event_type)).toEqual(['instance.disconnected']);
    const succeeded = await json<{ data: DeliveryBody[] }>(
      await call(ana, 'GET', `${HOOKS}/${hook}/deliveries?status=succeeded`),
      200,
    );
    expect(succeeded.data).toHaveLength(4);

    await expectProblem(
      await call(ana, 'GET', `${HOOKS}/${hook}/deliveries?limit=101`),
      422,
      'validation_failed',
    );
    await expectProblem(
      await call(ana, 'GET', `${HOOKS}/${hook}/deliveries?status=lost`),
      422,
      'validation_failed',
    );
    await expectProblem(
      await call(ana, 'GET', `${HOOKS}/${hook}/deliveries?starting_after=dlv_nada`),
      422,
      'validation_failed',
    );
  });

  it('reenviar: entrega nova do mesmo evento, ligada à original, feita na hora', async () => {
    const list = await json<{ data: DeliveryBody[] }>(
      await call(ana, 'GET', `${HOOKS}/${hook}/deliveries?status=succeeded&limit=1`),
      200,
    );
    const original = list.data[0];
    if (!original) throw new Error('sem entrega para reenviar');
    const again = await json<DeliveryBody>(
      await call(ana, 'POST', `${HOOKS}/${hook}/deliveries/${original.id}/redeliver`),
      201,
    );
    expect(again.id).not.toBe(original.id);
    expect(again).toMatchObject({
      kind: 'redelivery',
      redelivery_of: original.id,
      event_id: original.event_id,
      status: 'succeeded',
      attempts: 1,
      max_attempts: 1,
      redelivered: false,
    });
    expect(rx.calls).toHaveLength(1);
    verifySignature(0);
    expect(rx.events()[0]).toMatchObject({ id: original.event_id, redelivered: false });

    // Reenvio de reenvio aponta para a original; a original não muda.
    const third = await json<DeliveryBody>(
      await call(ana, 'POST', `${HOOKS}/${hook}/deliveries/${again.id}/redeliver`),
      201,
    );
    expect(third.redelivery_of).toBe(original.id);
    const detail = await json<DeliveryBody>(
      await call(ana, 'GET', `${HOOKS}/${hook}/deliveries/${original.id}`),
      200,
    );
    expect(detail).toMatchObject({ kind: 'event', status: 'succeeded', attempts: 1 });
    expect(detail.payload?.id).toBe(original.event_id);
    const top = await json<{ data: DeliveryBody[] }>(
      await call(ana, 'GET', `${HOOKS}/${hook}/deliveries?limit=2`),
      200,
    );
    expect(top.data.map((d) => d.id)).toEqual([third.id, again.id]);

    await expectProblem(
      await call(ana, 'POST', `${HOOKS}/${hook}/deliveries/dlv_nada/redeliver`),
      404,
      'not_found',
    );
  });

  it('backlog de pausado: reenviar só os últimos N com redelivered: true, o resto descartado', async () => {
    await json(await call(ana, 'PATCH', `${HOOKS}/${hook}`, { status: 'paused' }), 200);
    const ids = await emit(ana, ['b1', 'b2', 'b3', 'b4', 'b5']);
    await drain();
    expect(rx.calls).toHaveLength(0);

    const backlog = await json<{ count: number; oldest_at: string; expires_at: string }>(
      await call(ana, 'GET', `${HOOKS}/${hook}/backlog`),
      200,
    );
    expect(backlog.count).toBe(5);
    expect(new Date(backlog.expires_at).getTime() - new Date(backlog.oldest_at).getTime()).toBe(
      BACKLOG_TTL_HOURS * 3_600_000,
    );

    // Pausado, reenviar não vale (só descartar); `limit` é obrigatório no "últimos N".
    await expectProblem(
      await call(ana, 'POST', `${HOOKS}/${hook}/backlog`, { action: 'redeliver_all' }),
      422,
      'validation_failed',
    );
    await json(await call(ana, 'PATCH', `${HOOKS}/${hook}`, { status: 'active' }), 200);
    await expectProblem(
      await call(ana, 'POST', `${HOOKS}/${hook}/backlog`, { action: 'redeliver_latest' }),
      422,
      'validation_failed',
    );
    await expectProblem(
      await call(ana, 'POST', `${HOOKS}/${hook}/backlog`, { action: 'tudo' }),
      422,
      'validation_failed',
    );

    const result = await json<{ redelivered: number; discarded: number; expired: number }>(
      await call(ana, 'POST', `${HOOKS}/${hook}/backlog`, {
        action: 'redeliver_latest',
        limit: 2,
      }),
      200,
    );
    expect(result).toEqual({ redelivered: 2, discarded: 3, expired: 0 });
    await drain();

    // Os 2 mais recentes chegam, com `redelivered: true` e assinatura sobre esse corpo.
    expect(
      rx
        .events()
        .map((e) => e.id)
        .sort(),
    ).toEqual([ids[3], ids[4]].sort());
    expect(rx.events().every((e) => e.redelivered === true)).toBe(true);
    for (const [i, event] of rx.events().entries()) {
      verifySignature(i);
      expect(validateEvent(event), JSON.stringify(validateEvent.errors)).toBe(true);
    }

    const all = await json<{ data: DeliveryBody[] }>(
      await call(ana, 'GET', `${HOOKS}/${hook}/deliveries?limit=100`),
      200,
    );
    const byEvent = new Map(all.data.map((d) => [d.event_id, d]));
    expect(ids.map((id) => byEvent.get(id)?.status)).toEqual([
      'discarded',
      'discarded',
      'discarded',
      'succeeded',
      'succeeded',
    ]);
    expect(byEvent.get(ids[4] ?? '')).toMatchObject({ redelivered: true, attempts: 1 });
    const detail = await json<DeliveryBody>(
      await call(ana, 'GET', `${HOOKS}/${hook}/deliveries/${byEvent.get(ids[4] ?? '')?.id}`),
      200,
    );
    expect(detail.payload?.redelivered).toBe(true);
    expect(
      (await json<{ count: number }>(await call(ana, 'GET', `${HOOKS}/${hook}/backlog`), 200))
        .count,
    ).toBe(0);
  });

  it('backlog: descartar não envia nada; reenviar todos envia todos', async () => {
    await json(await call(ana, 'PATCH', `${HOOKS}/${hook}`, { status: 'paused' }), 200);
    await emit(ana, ['d1', 'd2', 'd3']);
    await drain();
    // Descartar vale com o webhook ainda pausado.
    const discarded = await json<{ redelivered: number; discarded: number }>(
      await call(ana, 'POST', `${HOOKS}/${hook}/backlog`, { action: 'discard' }),
      200,
    );
    expect(discarded).toMatchObject({ redelivered: 0, discarded: 3 });
    await json(await call(ana, 'PATCH', `${HOOKS}/${hook}`, { status: 'active' }), 200);
    await drain();
    expect(rx.calls).toHaveLength(0);

    await json(await call(ana, 'PATCH', `${HOOKS}/${hook}`, { status: 'paused' }), 200);
    const ids = await emit(ana, ['t1', 't2']);
    await json(await call(ana, 'PATCH', `${HOOKS}/${hook}`, { status: 'active' }), 200);
    const all = await json<{ redelivered: number; discarded: number }>(
      await call(ana, 'POST', `${HOOKS}/${hook}/backlog`, { action: 'redeliver_all' }),
      200,
    );
    expect(all).toMatchObject({ redelivered: 2, discarded: 0 });
    await drain();
    expect(
      rx
        .events()
        .map((e) => e.id)
        .sort(),
    ).toEqual([...ids].sort());
  });

  it('backlog com mais de 72 h expira e não é reenviado', async () => {
    await json(await call(ana, 'PATCH', `${HOOKS}/${hook}`, { status: 'paused' }), 200);
    const [old, fresh] = await emit(ana, ['velho', 'novo']);
    await local.pg.exec('RESET ROLE');
    await local.pg.query(
      `UPDATE webhook_deliveries SET created_at = now() - interval '73 hours' WHERE event_id = $1`,
      [old],
    );
    await local.pg.exec('SET ROLE zapet_app');
    expect(
      (await json<{ count: number }>(await call(ana, 'GET', `${HOOKS}/${hook}/backlog`), 200))
        .count,
    ).toBe(1);
    await json(await call(ana, 'PATCH', `${HOOKS}/${hook}`, { status: 'active' }), 200);
    const result = await json(
      await call(ana, 'POST', `${HOOKS}/${hook}/backlog`, { action: 'redeliver_all' }),
      200,
    );
    expect(result).toEqual({ redelivered: 1, discarded: 0, expired: 1 });
    await drain();
    expect(rx.events().map((e) => e.id)).toEqual([fresh]);
  });

  it('tenant B não vê nem reenvia entregas do tenant A', async () => {
    const list = await json<{ data: DeliveryBody[] }>(
      await call(ana, 'GET', `${HOOKS}/${hook}/deliveries?limit=1`),
      200,
    );
    const anaDelivery = list.data[0]?.id ?? '';
    for (const [method, path] of [
      ['GET', `${HOOKS}/${hook}/deliveries`],
      ['GET', `${HOOKS}/${hook}/deliveries/${anaDelivery}`],
      ['POST', `${HOOKS}/${hook}/deliveries/${anaDelivery}/redeliver`],
      ['POST', `${HOOKS}/${hook}/test`],
      ['GET', `${HOOKS}/${hook}/backlog`],
      // A entrega de A pelo webhook de B também não existe.
      ['GET', `${HOOKS}/${biaHook}/deliveries/${anaDelivery}`],
      ['POST', `${HOOKS}/${biaHook}/deliveries/${anaDelivery}/redeliver`],
    ] as const) {
      await expectProblem(await call(bia, method, path), 404, 'not_found');
    }
    await expectProblem(
      await call(bia, 'POST', `${HOOKS}/${hook}/backlog`, { action: 'discard' }),
      404,
      'not_found',
    );
    expect(rx.calls).toHaveLength(0);
    const own = await json<{ data: DeliveryBody[] }>(
      await call(bia, 'GET', `${HOOKS}/${biaHook}/deliveries`),
      200,
    );
    expect(own.data).toEqual([]);
    // A RLS esconde as entregas de A dentro da transação de B, mesmo sem filtro.
    const leaked = await db.withTenant(bia.tenantId, (tx) =>
      tx.query('SELECT id FROM webhook_deliveries WHERE id = $1', [
        fromPublicId('dlv', anaDelivery),
      ]),
    );
    expect(leaked).toEqual([]);

    // Logs só com metadados: nada de URL, segredo ou conteúdo.
    const dump = JSON.stringify(logs);
    for (const leak of ['receptor.exemplo', secret, 'Evento de teste']) {
      expect(dump).not.toContain(leak);
    }
  });
});
