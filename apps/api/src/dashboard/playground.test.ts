// Rotas `/dashboard/playground` (F2-23): app inteiro (Hono + Better Auth de verdade) contra o
// Postgres local (PGlite). Duas pessoas se cadastram por link mágico (e-mail e Turnstile falsos).
// O sandbox é o `SandboxEngine` da F2-06 atrás de um `DurableObjectNamespace` falso, no binding
// `SANDBOX` do env: a API pública e o Playground falam com o mesmo sandbox, e o teste compara as
// duas respostas do mesmo envio.
import { PROBLEM_CONTENT_TYPE, type Problem, type WebhookEvent } from '@zapet/contracts';
import { createDb, type Db } from '@zapet/db';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createApp } from '../app.js';
import { createMemoryMailer } from '../auth/mailer.js';
import { CURRENT_TERMS_VERSION } from '../auth/terms.js';
import { type LocalDatabase, startLocalDatabase } from '../auth/testing/harness.js';
import { fakeSiteverify } from '../auth/testing/siteverify.js';
import { TURNSTILE_TEST_SECRET_PASS, TURNSTILE_TEST_TOKEN } from '../auth/turnstile.js';
import type { Env } from '../env.js';
import { fromPublicId, toPublicId } from '../ids.js';
import { sandboxPhone } from '../instances/store.js';
import { OPEN_SIGNUP_FLAGS } from '../invites/testing.js';
import { SandboxClient, type SandboxNamespace } from '../sandbox/client.js';
import { MemorySandboxStorage, SandboxEngine } from '../sandbox/engine.js';
import { handleSandboxRequest } from '../sandbox/protocol.js';
import { schema } from '../test/openapi.js';
import { SIMULATED_INBOUND_TEXT } from './inicio.js';

const BASE = 'http://localhost:8787';
const PLAYGROUND = '/dashboard/playground';
const HOOK_URL = 'https://abc.supabase.co/functions/v1/zapet-webhook';
const CONTACT = '11 98888-7777';
const CONTACT_E164 = '+5511988887777';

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

describe('Playground pelo painel (F2-23)', () => {
  let local: LocalDatabase;
  let env: Env;
  let db: Db;
  const mailer = createMemoryMailer();
  const namespace = fakeNamespace();
  const sandbox = new SandboxClient(namespace);
  /** Tudo o que sai para log: nem telefone nem conteúdo de mensagem podem aparecer. */
  const logs: unknown[] = [];
  for (const level of ['log', 'info', 'warn', 'error', 'debug'] as const) {
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
      logs.push(args);
    });
  }
  /** Receptor falso do webhook de teste. */
  const received: Request[] = [];
  let hookStatus = 200;
  const hookFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    received.push(new Request(input, init));
    return new Response('ok', { status: hookStatus });
  }) as typeof globalThis.fetch;

  const app = createApp({
    reporter: {
      bindRequest: () => {},
      capture: (error, report) => logs.push({ error: String(error), report }),
    },
    logger: (entry) => logs.push(entry),
    auth: { mailer, fetch: fakeSiteverify(), signupFlags: OPEN_SIGNUP_FLAGS },
    playground: { webhookQueue: null, fetch: hookFetch, waitMs: 2_000 },
    webhooks: { fetch: hookFetch },
  });

  let ip = 0;
  const request = (path: string, init?: RequestInit) => {
    const req = new Request(new URL(path, BASE), init);
    ip += 1;
    req.headers.set('cf-connecting-ip', `10.9.${Math.floor(ip / 250)}.${(ip % 250) + 1}`);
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

  async function expectProblem(response: Response, status: number, code: string) {
    expect(response.status).toBe(status);
    expect(response.headers.get('Content-Type')).toBe(PROBLEM_CONTENT_TYPE);
    const body = (await response.json()) as Problem;
    const validate = schema('Problem');
    expect(validate(body), JSON.stringify(validate.errors)).toBe(true);
    expect(body.code).toBe(code);
    return body;
  }

  async function createKey(session: Session): Promise<string> {
    const response = await call(session, 'POST', '/dashboard/keys', { mode: 'test' });
    expect(response.status).toBe(201);
    return String(((await response.json()) as { key: string }).key);
  }

  async function newTestInstance(key: string): Promise<string> {
    const response = await api(key, 'POST', '/v1/instances');
    expect(response.status).toBe(201);
    return ((await response.json()) as { id: string }).id;
  }

  async function addLiveInstance(session: Session): Promise<string> {
    const [row] = await db.withTenant(session.tenantId, (tx) =>
      tx.query<{ id: string }>(
        `INSERT INTO instances (tenant_id, project_id, mode, name, status)
         VALUES ($1, $2, 'live', 'Loja Centro', 'disconnected') RETURNING id`,
        [session.tenantId, fromPublicId('proj', session.defaultProjectId)],
      ),
    );
    return toPublicId('inst', String(row?.id));
  }

  const events = (session: Session, instanceId: string): Promise<WebhookEvent[]> => {
    const uuid = fromPublicId('inst', instanceId) ?? '';
    return sandbox.events({
      tenantId: session.tenantId,
      projectId: fromPublicId('proj', session.defaultProjectId) ?? '',
      instanceId: uuid,
      phone: sandboxPhone(uuid),
    });
  };

  const sendPath = (session: Session, instanceId: string) =>
    `${PLAYGROUND}/${session.defaultProjectId}/instances/${instanceId}/messages`;

  let ana: Session;
  let bia: Session;
  let anaKey: string;
  let anaInstance: string;

  beforeAll(async () => {
    local = await startLocalDatabase();
    env = {
      DATABASE_URL: local.url,
      BETTER_AUTH_SECRET: `${crypto.randomUUID()}${crypto.randomUUID()}`,
      BETTER_AUTH_URL: BASE,
      AUTH_TRUSTED_ORIGINS: BASE,
      TURNSTILE_SECRET_KEY: TURNSTILE_TEST_SECRET_PASS,
      WEBHOOK_SECRETS_KEY: `${crypto.randomUUID()}${crypto.randomUUID()}`,
      SANDBOX: namespace as unknown as DurableObjectNamespace,
    };
    db = createDb({ connectionString: local.url, max: 1 });
    ana = await signIn('ana@exemplo.test');
    bia = await signIn('bia@exemplo.test');
    anaKey = await createKey(ana);
    anaInstance = await newTestInstance(anaKey);
  }, 60_000);

  afterAll(async () => {
    vi.restoreAllMocks();
    await db?.end();
    await local?.stop();
  });

  it('sem sessão: 401 em todas as rotas; POST fora da origem do painel: 400', async () => {
    const project = ana.defaultProjectId;
    const before = (await events(ana, anaInstance)).length;
    await expectProblem(
      await request(`${PLAYGROUND}/${project}?mode=test`),
      401,
      'invalid_api_key',
    );
    for (const action of ['conversation', 'messages', 'simulate-inbound']) {
      const response = await request(
        `${PLAYGROUND}/${project}/instances/${anaInstance}/${action}`,
        {
          method: 'POST',
          headers: { Origin: BASE, 'Content-Type': 'application/json' },
          body: JSON.stringify({ to: CONTACT, text: 'Oi' }),
        },
      );
      await expectProblem(response, 401, 'invalid_api_key');
    }
    const foreign = await request(sendPath(ana, anaInstance), {
      method: 'POST',
      headers: {
        Cookie: ana.cookie,
        Origin: 'https://malicioso.exemplo.com',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ to: CONTACT, text: 'Oi' }),
    });
    await expectProblem(foreign, 400, 'invalid_request');
    expect(await events(ana, anaInstance)).toHaveLength(before);
  });

  it('setup: instâncias do modo, datas do funil e nada de cache', async () => {
    const response = await call(ana, 'GET', `${PLAYGROUND}/${ana.defaultProjectId}?mode=test`);
    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    const body = (await response.json()) as Record<string, unknown>;
    const uuid = fromPublicId('inst', anaInstance) ?? '';
    expect(body).toMatchObject({
      project_id: ana.defaultProjectId,
      mode: 'test',
      instances: [{ id: anaInstance, status: 'connected', phone: sandboxPhone(uuid) }],
      own_phone: null,
      first_message_at: null,
    });
    expect(Date.now() - Date.parse(String(body.started_at))).toBeLessThan(5 * 60_000);

    const live = await addLiveInstance(ana);
    const liveSetup = (await (
      await call(ana, 'GET', `${PLAYGROUND}/${ana.defaultProjectId}?mode=live`)
    ).json()) as { instances: { id: string; status: string; disconnected_at: string | null }[] };
    expect(liveSetup.instances).toHaveLength(1);
    expect(liveSetup.instances[0]).toMatchObject({ id: live, status: 'disconnected' });
    expect(liveSetup.instances[0]?.disconnected_at).not.toBeNull();

    await expectProblem(
      await call(ana, 'GET', `${PLAYGROUND}/${ana.defaultProjectId}?mode=outro`),
      422,
      'validation_failed',
    );
  });

  it('tenant B não usa o projeto nem a instância do tenant A: 404 em tudo', async () => {
    const before = (await events(ana, anaInstance)).length;
    await expectProblem(
      await call(bia, 'GET', `${PLAYGROUND}/${ana.defaultProjectId}`),
      404,
      'not_found',
    );
    for (const action of ['conversation', 'messages', 'simulate-inbound']) {
      await expectProblem(
        await call(
          bia,
          'POST',
          `${PLAYGROUND}/${ana.defaultProjectId}/instances/${anaInstance}/${action}`,
          { to: CONTACT, text: 'Oi' },
        ),
        404,
        'not_found',
      );
      // Nem com o projeto dela no path: a instância é de outra conta.
      await expectProblem(
        await call(
          bia,
          'POST',
          `${PLAYGROUND}/${bia.defaultProjectId}/instances/${anaInstance}/${action}`,
          { to: CONTACT, text: 'Oi' },
        ),
        404,
        'not_found',
      );
    }
    expect(await events(ana, anaInstance)).toHaveLength(before);
  });

  it('envio no sandbox: mesmo status e corpo da API pública, com source playground', async () => {
    const body = { to: CONTACT, text: 'Oi! Teste do Zapet funcionando?' };
    const viaApi = await api(anaKey, 'POST', `/v1/instances/${anaInstance}/messages`, body);
    const viaPlayground = await call(ana, 'POST', sendPath(ana, anaInstance), {
      ...body,
      text: 'Outro texto, para não cair no dedupe',
    });
    expect(viaPlayground.status).toBe(viaApi.status);
    expect(viaPlayground.status).toBe(201);
    expect(viaPlayground.headers.get('Cache-Control')).toBe('no-store');
    const a = (await viaApi.json()) as Record<string, unknown>;
    const p = (await viaPlayground.json()) as Record<string, unknown>;
    const validate = schema('Message');
    expect(validate(p), JSON.stringify(validate.errors)).toBe(true);
    expect(Object.keys(p).sort()).toEqual(Object.keys(a).sort());
    expect({ ...p, id: '', created_at: '' }).toEqual({ ...a, id: '', created_at: '' });

    const sent = (await events(ana, anaInstance)).filter((e) => e.type === 'message.sent');
    expect(sent.map((e) => e.source)).toEqual(['api', 'playground']);
    expect(sent[1]?.data).toMatchObject({ message_id: p.id });
  });

  it('erro da API volta como veio: problem+json com o caminho público e Retry-After', async () => {
    const strip = (problem: Problem) => ({ ...problem, request_id: '' });
    for (const [ending, status, code] of [
      ['0400', 422, 'invalid_phone'],
      ['0409', 409, 'instance_disconnected'],
      ['0429', 429, 'rate_limited'],
    ] as const) {
      const body = { to: `11 99999-${ending}`, text: 'Oi' };
      const viaApi = await api(anaKey, 'POST', `/v1/instances/${anaInstance}/messages`, body);
      const viaPlayground = await call(ana, 'POST', sendPath(ana, anaInstance), body);
      const a = await expectProblem(viaApi, status, code);
      const p = await expectProblem(viaPlayground, status, code);
      expect(strip(p)).toEqual(strip(a));
      expect(p.instance).toBe(`/v1/instances/${anaInstance}/messages`);
      expect(viaPlayground.headers.get('Retry-After')).toBe(viaApi.headers.get('Retry-After'));
    }
    // Corpo inválido e instância inexistente também saem como na API pública.
    const missingTo = await call(ana, 'POST', sendPath(ana, anaInstance), { text: 'Oi' });
    await expectProblem(missingTo, 422, 'validation_failed');
    const ghost = toPublicId('inst', crypto.randomUUID());
    const ghostApi = await api(anaKey, 'POST', `/v1/instances/${ghost}/messages`, {
      to: CONTACT,
      text: 'Oi',
    });
    const ghostPlayground = await call(ana, 'POST', sendPath(ana, ghost), {
      to: CONTACT,
      text: 'Oi',
    });
    expect((await expectProblem(ghostPlayground, 404, 'not_found')).detail).toBe(
      (await expectProblem(ghostApi, 404, 'not_found')).detail,
    );
  });

  it('CORS do painel expõe Retry-After e Zapet-Duplicate-Of', async () => {
    const response = await call(ana, 'POST', sendPath(ana, anaInstance), {
      to: '11 99999-0429',
      text: 'Oi',
    });
    expect(response.headers.get('Access-Control-Allow-Origin')).toBe(BASE);
    expect(response.headers.get('Access-Control-Expose-Headers')).toBe(
      'Retry-After, Zapet-Duplicate-Of',
    );
    // O resto do `/dashboard` não expõe esses cabeçalhos.
    const other = await call(ana, 'GET', `/dashboard/inicio/${ana.defaultProjectId}`);
    expect(other.headers.get('Access-Control-Allow-Origin')).toBe(BASE);
    expect(other.headers.get('Access-Control-Expose-Headers')).toBeNull();
  });

  it('a key sintética não sai na resposta nem nos cabeçalhos', async () => {
    const response = await call(ana, 'POST', sendPath(ana, anaInstance), {
      to: '11 99999-0430',
      text: 'Sem key',
    });
    const text = await response.text();
    const headers = [...response.headers.entries()].map(([k, v]) => `${k}: ${v}`).join('\n');
    for (const leak of ['apiKey', 'keyId', 'zp_test_', 'zp_live_', 'Authorization']) {
      expect(text).not.toContain(leak);
      expect(headers).not.toContain(leak);
    }
  });

  it('conversa: enviadas com status, recebida simulada; destinatário só no corpo', async () => {
    const path = `${PLAYGROUND}/${ana.defaultProjectId}/instances/${anaInstance}/conversation`;
    const response = await call(ana, 'POST', path, { to: CONTACT });
    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    const body = (await response.json()) as {
      contact: { phone: string; name: string | null };
      messages: { direction: string; status: string | null; text: string }[];
    };
    expect(body.contact).toEqual({ phone: CONTACT_E164, name: null });
    expect(body.messages.map((m) => [m.direction, m.status])).toEqual([
      ['out', 'sent'],
      ['out', 'sent'],
    ]);
    expect(body.messages[0]?.text).toBe('Mensagem de texto');

    // Outro contato: conversa vazia. Telefone inválido: 422.
    const other = (await (await call(ana, 'POST', path, { to: '11 97777-6666' })).json()) as {
      messages: unknown[];
    };
    expect(other.messages).toEqual([]);
    await expectProblem(await call(ana, 'POST', path, { to: '123' }), 422, 'invalid_phone');
    await expectProblem(await call(ana, 'POST', path, {}), 422, 'validation_failed');
  });

  it('simular recebida: evento, bolha e o status do webhook de teste do projeto', async () => {
    const path = `${PLAYGROUND}/${ana.defaultProjectId}/instances/${anaInstance}/simulate-inbound`;
    // Sem webhook: `delivery_status` nulo.
    const first = await call(ana, 'POST', path, { to: CONTACT });
    expect(first.status).toBe(200);
    const plain = (await first.json()) as {
      message: { direction: string; simulated: boolean; text: string };
      event: WebhookEvent;
      delivery_status: number | null;
    };
    expect(plain.message).toMatchObject({
      direction: 'in',
      simulated: true,
      text: SIMULATED_INBOUND_TEXT,
    });
    expect(plain.event.type).toBe('message.received');
    expect(plain.delivery_status).toBeNull();

    // Com o webhook de teste salvo: a entrega sai na hora e volta o status do app.
    const saved = await call(ana, 'PUT', `/dashboard/inicio/${ana.defaultProjectId}/webhook`, {
      url: HOOK_URL,
    });
    expect(saved.status).toBe(200);
    hookStatus = 500;
    const failing = (await (await call(ana, 'POST', path, { to: CONTACT })).json()) as {
      delivery_status: number | null;
    };
    expect(failing.delivery_status).toBe(500);
    hookStatus = 200;
    const ok = (await (await call(ana, 'POST', path, { to: CONTACT })).json()) as {
      event: WebhookEvent;
      delivery_status: number | null;
    };
    expect(ok.delivery_status).toBe(200);
    const last = received.at(-1);
    if (!last) throw new Error('o webhook não recebeu nada');
    expect(last.url).toBe(HOOK_URL);
    expect(((await last.json()) as { id: string }).id).toBe(ok.event.id);

    const conversation = (await (
      await call(
        ana,
        'POST',
        `${PLAYGROUND}/${ana.defaultProjectId}/instances/${anaInstance}/conversation`,
        { to: CONTACT },
      )
    ).json()) as { messages: { direction: string; simulated: boolean }[] };
    expect(conversation.messages.filter((m) => m.direction === 'in')).toHaveLength(3);
    expect(conversation.messages.every((m) => m.direction === 'out' || m.simulated)).toBe(true);
  });

  it('simular recebida no modo live: recusado com 409 instance_mode_mismatch', async () => {
    const setup = (await (
      await call(ana, 'GET', `${PLAYGROUND}/${ana.defaultProjectId}?mode=live`)
    ).json()) as { instances: { id: string }[] };
    const live = setup.instances[0]?.id ?? '';
    await expectProblem(
      await call(
        ana,
        'POST',
        `${PLAYGROUND}/${ana.defaultProjectId}/instances/${live}/simulate-inbound`,
        { to: CONTACT },
      ),
      409,
      'instance_mode_mismatch',
    );
  });

  it('nenhum log com telefone ou conteúdo de mensagem', () => {
    const text = JSON.stringify(logs);
    for (const secret of [CONTACT_E164, '98888-7777', 'Teste do Zapet', SIMULATED_INBOUND_TEXT]) {
      expect(text).not.toContain(secret);
    }
  });
});
