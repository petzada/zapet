// Inspetor ao vivo (F2-12) em Node: as barreiras da rota `/dashboard/live` (app inteiro, Better
// Auth de verdade, Postgres local em PGlite), a publicação no DO do projeto certo e o gancho do
// sandbox que publica cada evento. O WebSocket de ponta a ponta está em `worker.e2e.test.ts`.
import { PROBLEM_CONTENT_TYPE, type Problem, type WebhookEvent } from '@zapet/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { createMemoryMailer } from '../auth/mailer.js';
import { CURRENT_TERMS_VERSION } from '../auth/terms.js';
import { type LocalDatabase, startLocalDatabase } from '../auth/testing/harness.js';
import { fakeSiteverify } from '../auth/testing/siteverify.js';
import { TURNSTILE_TEST_SECRET_PASS, TURNSTILE_TEST_TOKEN } from '../auth/turnstile.js';
import type { Env } from '../env.js';
import { fromPublicId, toPublicId } from '../ids.js';
import { OPEN_SIGNUP_FLAGS } from '../invites/testing.js';
import { MemorySandboxStorage, SandboxEngine, type SandboxTarget } from '../sandbox/engine.js';
import { LIVE_PROJECT_HEADER, type LiveNamespace, liveObjectName } from './protocol.js';
import { publishLiveEvent } from './publish.js';

const BASE = 'http://localhost:8787';

/** Namespace falso: guarda o nome do DO e a requisição; responde o que o teste mandar. */
function fakeNamespace(respond: () => Response = () => new Response(null, { status: 200 })) {
  const calls: { name: string; request: Request }[] = [];
  const namespace: LiveNamespace = {
    idFromName: (name) => name,
    get: (id) => ({
      fetch: async (request: Request) => {
        calls.push({ name: String(id), request });
        return respond();
      },
    }),
  };
  return { namespace, calls };
}

interface Session {
  cookie: string;
  tenantId: string;
  projectId: string;
}

describe('Inspetor ao vivo: rota do painel (F2-12)', () => {
  let local: LocalDatabase;
  let env: Env;
  const live = fakeNamespace();
  const mailer = createMemoryMailer();
  const app = createApp({
    reporter: { bindRequest: () => {}, capture: () => {} },
    logger: () => {},
    auth: { mailer, fetch: fakeSiteverify(), signupFlags: OPEN_SIGNUP_FLAGS },
  });

  let ip = 0;
  const request = (path: string, init?: RequestInit, envOverride?: Env) => {
    const req = new Request(new URL(path, BASE), init);
    ip += 1;
    req.headers.set('cf-connecting-ip', `10.9.${Math.floor(ip / 250)}.${(ip % 250) + 1}`);
    return app.request(req, undefined, envOverride ?? env);
  };

  const connect = (
    projectId: string,
    headers: Record<string, string>,
    envOverride?: Env,
  ): Promise<Response> =>
    Promise.resolve(request(`/dashboard/live?project_id=${projectId}`, { headers }, envOverride));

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
    return { cookie, tenantId: body.account.tenant_id, projectId: body.account.default_project_id };
  }

  async function expectProblem(response: Response, status: number, code: string) {
    expect(response.status).toBe(status);
    expect(response.headers.get('Content-Type')).toBe(PROBLEM_CONTENT_TYPE);
    expect(((await response.json()) as Problem).code).toBe(code);
  }

  const ws = (session: Session) => ({
    Cookie: session.cookie,
    Origin: BASE,
    Upgrade: 'websocket',
  });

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
      LIVE_INSPECTOR: live.namespace as unknown as DurableObjectNamespace,
    };
    ana = await signIn('ana.inspetor@exemplo.test');
    bia = await signIn('bia.inspetor@exemplo.test');
  }, 60_000);

  afterAll(async () => {
    await local?.stop();
  });

  it('sem o binding LIVE_INSPECTOR a rota não existe', async () => {
    const { LIVE_INSPECTOR: _, ...without } = env;
    await expectProblem(await connect(ana.projectId, ws(ana), without), 404, 'not_found');
  });

  it('sem sessão: 401', async () => {
    await expectProblem(
      await connect(ana.projectId, { Origin: BASE, Upgrade: 'websocket' }),
      401,
      'invalid_api_key',
    );
  });

  it('origem fora do painel ou ausente: 400 (barreira contra CSWSH)', async () => {
    await expectProblem(
      await connect(ana.projectId, { ...ws(ana), Origin: 'https://evil.exemplo.test' }),
      400,
      'invalid_request',
    );
    const { Origin: _, ...noOrigin } = ws(ana);
    await expectProblem(await connect(ana.projectId, noOrigin), 400, 'invalid_request');
  });

  it('sem Upgrade: websocket: 400', async () => {
    const { Upgrade: _, ...plain } = ws(ana);
    await expectProblem(await connect(ana.projectId, plain), 400, 'invalid_request');
  });

  it('o tenant B não abre o inspetor do projeto do tenant A (404)', async () => {
    const before = live.calls.length;
    await expectProblem(await connect(ana.projectId, ws(bia)), 404, 'not_found');
    await expectProblem(await connect('proj_invalido', ws(bia)), 404, 'not_found');
    await expectProblem(
      await connect(toPublicId('proj', crypto.randomUUID()), ws(bia)),
      404,
      'not_found',
    );
    expect(live.calls.length).toBe(before);
  });

  it('projeto da sessão: leva ao DO do par tenant + projeto', async () => {
    const before = live.calls.length;
    // O fake não sabe responder 101 (o Node não cria essa resposta): a rota trata como falha.
    await expectProblem(await connect(ana.projectId, ws(ana)), 500, 'internal_error');
    const call = live.calls[before];
    expect(call?.name).toBe(
      liveObjectName(ana.tenantId, fromPublicId('proj', ana.projectId) ?? ''),
    );
    expect(new URL(call?.request.url ?? '').pathname).toBe('/connect');
    expect(call?.request.headers.get('Upgrade')).toBe('websocket');
    expect(call?.request.headers.get(LIVE_PROJECT_HEADER)).toBe(ana.projectId);
    // Nada da sessão vai para o DO.
    expect(call?.request.headers.get('Cookie')).toBeNull();
  });
});

describe('Inspetor ao vivo: publicação (F2-12)', () => {
  const tenantId = crypto.randomUUID();
  const projectId = crypto.randomUUID();
  const event = {
    id: 'evt_0000000000000000000000',
    type: 'message.received',
    project_id: toPublicId('proj', projectId),
  } as unknown as WebhookEvent;

  it('publica no DO do projeto do evento, dentro do tenant', async () => {
    const { namespace, calls } = fakeNamespace();
    await publishLiveEvent(namespace, tenantId, event);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.name).toBe(liveObjectName(tenantId, projectId));
    expect(new URL(calls[0]?.request.url ?? '').pathname).toBe('/publish');
    expect(await calls[0]?.request.json()).toEqual(event);
  });

  it('sem binding, com projeto inválido ou com o DO fora: não publica e não lança', async () => {
    await expect(publishLiveEvent(undefined, tenantId, event)).resolves.toBeUndefined();
    const { namespace, calls } = fakeNamespace();
    await publishLiveEvent(namespace, tenantId, { ...event, project_id: 'proj_x' });
    expect(calls).toHaveLength(0);
    const broken = fakeNamespace(() => {
      throw new Error('fora do ar');
    });
    await expect(publishLiveEvent(broken.namespace, tenantId, event)).resolves.toBeUndefined();
  });

  it('o sandbox avisa cada evento gravado, inclusive os do alarme, com o tenant', async () => {
    const seen: { tenantId: string; event: WebhookEvent }[] = [];
    let now = Date.parse('2026-12-10T12:00:00Z');
    const storage = new MemorySandboxStorage();
    const engine = new SandboxEngine(
      storage,
      () => now,
      (t, e) => seen.push({ tenantId: t, event: e }),
    );
    const target: SandboxTarget = {
      tenantId,
      projectId,
      instanceId: crypto.randomUUID(),
      phone: '+5511900001234',
    };
    await engine.connect(target);
    await engine.send(target, {
      message: { to: { phone: '+5511988887777' }, content: { type: 'text', text: 'oi' } },
    } as never);
    now += 5_000;
    await engine.alarm();

    const stored = await engine.events(target);
    expect(seen.map((s) => s.event)).toEqual(stored);
    expect(seen.map((s) => s.event.type)).toEqual([
      'instance.connected',
      'message.sent',
      'message.status',
      'message.status',
    ]);
    expect(new Set(seen.map((s) => s.tenantId))).toEqual(new Set([tenantId]));
  });
});
