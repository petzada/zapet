// Login do CLI e túnel (F5-02) em Node: app inteiro, Better Auth de verdade, Postgres local em
// PGlite e o DO `CliLogin` de verdade num namespace falso (storage em memória, relógio do teste).
// O túnel de ponta a ponta (workerd, WebSocket, localhost) está em `tunnel/worker.e2e.test.ts`.
import {
  CLI_LISTEN_CLOSE_EXPIRED,
  CLI_LOGIN_POLL_INTERVAL_SECONDS,
  CLI_LOGIN_TTL_SECONDS,
  type CliLoginStartBody,
  type CliLoginTokenBody,
  type CliLoginViewBody,
  type CliWhoamiBody,
  PROBLEM_CONTENT_TYPE,
  type Problem,
} from '@zapet/contracts';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { createMemoryMailer } from '../auth/mailer.js';
import { CURRENT_TERMS_VERSION } from '../auth/terms.js';
import { type LocalDatabase, startLocalDatabase } from '../auth/testing/harness.js';
import { fakeSiteverify } from '../auth/testing/siteverify.js';
import { TURNSTILE_TEST_SECRET_PASS, TURNSTILE_TEST_TOKEN } from '../auth/turnstile.js';
import type { Env } from '../env.js';
import { fromPublicId } from '../ids.js';
import { OPEN_SIGNUP_FLAGS } from '../invites/testing.js';
import {
  LIVE_CLOSE_EXPIRED,
  LIVE_MODE_HEADER,
  LIVE_PROJECT_HEADER,
  type LiveNamespace,
  liveModeAccepts,
  liveObjectName,
  MAX_TUNNEL_SOCKET_AGE_MS,
} from '../live/protocol.js';
import type { LogEntry } from '../log.js';
import { CliLogin, type CliLoginState } from './durable-object.js';
import {
  type CliLoginNamespace,
  cliLoginObjectName,
  displayUserCode,
  generateUserCode,
  MAX_DEVICE_CODE_FAILURES,
  normalizeUserCode,
  userCodeOfDeviceCode,
} from './protocol.js';

const BASE = 'http://localhost:8787';

/** Storage em memória com o alarme guardado. */
function memoryState(): CliLoginState & { alarm: number | null } {
  const map = new Map<string, unknown>();
  const state = {
    alarm: null as number | null,
    storage: {
      get: async <T>(key: string) => structuredClone(map.get(key)) as T | undefined,
      put: async <T>(key: string, value: T) => {
        map.set(key, structuredClone(value));
      },
      deleteAll: async () => {
        map.clear();
      },
      setAlarm: async (time: number) => {
        state.alarm = time;
      },
    },
  };
  return state;
}

/** Namespace falso com um `CliLogin` de verdade por nome e o relógio do teste. */
function cliLoginNamespace(now: () => number) {
  const objects = new Map<string, { object: CliLogin; state: ReturnType<typeof memoryState> }>();
  const namespace: CliLoginNamespace = {
    idFromName: (name) => name,
    get: (id) => {
      const name = String(id);
      let entry = objects.get(name);
      if (!entry) {
        const state = memoryState();
        entry = { object: new CliLogin(state, {}, now), state };
        objects.set(name, entry);
      }
      const object = entry.object;
      return { fetch: (request: Request) => object.fetch(request) };
    },
  };
  return { namespace, objects };
}

/** Namespace falso do inspetor: guarda a chamada do túnel. */
function liveNamespace() {
  const calls: { name: string; request: Request }[] = [];
  const namespace: LiveNamespace = {
    idFromName: (name) => name,
    get: (id) => ({
      fetch: async (request: Request) => {
        calls.push({ name: String(id), request });
        return new Response(null, { status: 200 });
      },
    }),
  };
  return { namespace, calls };
}

interface Session {
  cookie: string;
  tenantId: string;
  projectId: string;
  email: string;
}

describe('Login do CLI por código de confirmação e túnel (F5-02)', () => {
  let local: LocalDatabase;
  let env: Env;
  let clock = Date.now();
  const now = () => clock;
  const logs: LogEntry[] = [];
  const cli = cliLoginNamespace(now);
  const live = liveNamespace();
  const mailer = createMemoryMailer();
  let limited = new Set<string>();
  const app = createApp({
    reporter: { bindRequest: () => {}, capture: () => {} },
    logger: (entry) => logs.push(entry),
    auth: { mailer, fetch: fakeSiteverify(), signupFlags: OPEN_SIGNUP_FLAGS },
    cli: {
      rateLimit: {
        consume: async (name) => {
          const blocked = [...limited].some((prefix) => name.startsWith(prefix));
          return blocked
            ? { allowed: false, limit: 1, remaining: 0, reset: 30, retryAfter: 30 }
            : { allowed: true, limit: 10, remaining: 9, reset: 0 };
        },
      },
    },
  });

  let ip = 0;
  const request = (path: string, init?: RequestInit) => {
    const req = new Request(new URL(path, BASE), init);
    ip += 1;
    req.headers.set('cf-connecting-ip', `10.7.${Math.floor(ip / 250)}.${(ip % 250) + 1}`);
    return Promise.resolve(app.request(req, undefined, env));
  };

  const post = (path: string, body?: unknown, headers: Record<string, string> = {}) =>
    request(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });

  async function signIn(email: string): Promise<Session> {
    const sent = await post(
      '/auth/signup/magic-link',
      {
        email,
        terms_accepted: true,
        terms_version: CURRENT_TERMS_VERSION,
        turnstile_token: TURNSTILE_TEST_TOKEN,
        callback_url: `${BASE}/painel`,
      },
      { Origin: BASE },
    );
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
      projectId: body.account.default_project_id,
      email,
    };
  }

  async function expectProblem(response: Response, status: number, code: string) {
    expect(response.status).toBe(status);
    expect(response.headers.get('Content-Type')).toBe(PROBLEM_CONTENT_TYPE);
    expect(((await response.json()) as Problem).code).toBe(code);
  }

  async function start(deviceName = 'MacBook da Ana'): Promise<CliLoginStartBody> {
    const response = await post('/cli/login', { device_name: deviceName });
    expect(response.status).toBe(201);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    return (await response.json()) as CliLoginStartBody;
  }

  /** Pergunta pelo resultado, andando o relógio o intervalo antes. */
  async function poll(deviceCode: string): Promise<Response> {
    clock += CLI_LOGIN_POLL_INTERVAL_SECONDS * 1_000;
    return post('/cli/login/token', { device_code: deviceCode });
  }

  const panel = (s: Session) => ({ Cookie: s.cookie, Origin: BASE });

  async function approve(s: Session, userCode: string, body: unknown = {}): Promise<Response> {
    return post(`/dashboard/cli-login/${userCode}/approve`, body, panel(s));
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
      AUTH_TRUSTED_ORIGINS: 'https://app.zapet.exemplo.test',
      TURNSTILE_SECRET_KEY: TURNSTILE_TEST_SECRET_PASS,
      CLI_LOGIN: cli.namespace as unknown as DurableObjectNamespace,
      LIVE_INSPECTOR: live.namespace as unknown as DurableObjectNamespace,
    };
    ana = await signIn('ana.cli@exemplo.test');
    bia = await signIn('bia.cli@exemplo.test');
  }, 60_000);

  afterAll(async () => {
    await local?.stop();
  });

  beforeEach(() => {
    limited = new Set();
    logs.length = 0;
  });

  it('código curto, legível e no nome do DO; segredo do CLI carrega o código', async () => {
    for (let i = 0; i < 200; i++) expect(generateUserCode()).toMatch(/^[BCDFGHJKLMNPQRSTVWXZ]{8}$/);
    expect(displayUserCode('WDJBMJHT')).toBe('WDJB-MJHT');
    expect(normalizeUserCode(' wdjb-mjht ')).toBe('WDJBMJHT');
    expect(normalizeUserCode('WDJB-MJHA')).toBeNull(); // vogal não existe no alfabeto
    expect(normalizeUserCode('WDJB')).toBeNull();

    const started = await start();
    expect(started.user_code).toMatch(/^[BCDFGHJKLMNPQRSTVWXZ]{4}-[BCDFGHJKLMNPQRSTVWXZ]{4}$/);
    expect(started.expires_in).toBe(CLI_LOGIN_TTL_SECONDS);
    expect(started.interval).toBe(CLI_LOGIN_POLL_INTERVAL_SECONDS);
    // Sem CLI_VERIFY_URL: a página `/cli` do painel (primeira origem que não é a da API).
    expect(started.verification_uri).toBe('https://app.zapet.exemplo.test/cli');
    expect(started.verification_uri_complete).toBe(
      `https://app.zapet.exemplo.test/cli?code=${started.user_code}`,
    );
    const code = normalizeUserCode(started.user_code) ?? '';
    expect(userCodeOfDeviceCode(started.device_code)).toBe(code);
    expect(cli.objects.has(cliLoginObjectName(code))).toBe(true);
    // O DO guarda só o hash do segredo, e agenda a própria limpeza.
    const state = cli.objects.get(cliLoginObjectName(code))?.state;
    const stored = JSON.stringify(await state?.storage.get('login'));
    expect(stored).not.toContain(started.device_code);
    expect(state?.alarm).toBeGreaterThan(clock + CLI_LOGIN_TTL_SECONDS * 1_000);
  });

  it('caminho feliz: pendente → autorizado no painel → key uma vez só, origem cli', async () => {
    const started = await start();
    const pending = await poll(started.device_code);
    expect(await pending.json()).toEqual({ status: 'pending', interval: 5 });

    const view = await request(`/dashboard/cli-login/${started.user_code}`, {
      headers: { Cookie: ana.cookie },
    });
    expect(view.status).toBe(200);
    expect(await view.json()).toMatchObject({
      status: 'pending',
      user_code: started.user_code,
      device_name: 'MacBook da Ana',
    } satisfies Partial<CliLoginViewBody>);

    const approved = await approve(ana, started.user_code.toLowerCase());
    expect(approved.status).toBe(200);
    expect(((await approved.json()) as CliLoginViewBody).status).toBe('approved');

    const token = await poll(started.device_code);
    expect(token.status).toBe(200);
    expect(token.headers.get('Cache-Control')).toBe('no-store');
    const body = (await token.json()) as Extract<CliLoginTokenBody, { status: 'approved' }>;
    expect(body).toMatchObject({
      status: 'approved',
      project_id: ana.projectId,
      mode: 'test',
      email: ana.email,
    });
    expect(body.api_key).toMatch(/^zp_test_[0-9A-Za-z]{32}$/);

    // A key funciona na API e só no projeto autorizado.
    const whoami = await request('/cli/whoami', {
      headers: { Authorization: `Bearer ${body.api_key}` },
    });
    expect(whoami.status).toBe(200);
    expect(await whoami.json()).toMatchObject({
      key_id: body.key_id,
      project_id: ana.projectId,
      mode: 'test',
    } satisfies Partial<CliWhoamiBody>);
    const instances = await request('/v1/instances', {
      headers: { Authorization: `Bearer ${body.api_key}` },
    });
    expect(instances.status).toBe(200);

    // Gravada como key do CLI, com o nome do aparelho.
    // Lida como a aplicação: dentro do tenant (a RLS esconde as linhas dos outros).
    const row = await local.pg.transaction(async (tx) => {
      await tx.query("SELECT set_config('app.tenant_id', $1, true)", [ana.tenantId]);
      const result = await tx.query<{ source: string; name: string; tenant_id: string }>(
        'SELECT source, name, tenant_id FROM api_keys WHERE id = $1',
        [fromPublicId('key', body.key_id)],
      );
      return result.rows[0];
    });
    expect(row).toEqual({ source: 'cli', name: 'CLI · MacBook da Ana', tenant_id: ana.tenantId });

    // Uso único: a segunda pergunta não acha mais o pedido.
    await expectProblem(await poll(started.device_code), 404, 'not_found');
    // O painel vê "Já autorizado"; autorizar de novo não muda nada.
    const again = await approve(ana, started.user_code);
    expect(((await again.json()) as CliLoginViewBody).status).toBe('approved');

    // Nenhum segredo nos logs.
    const text = JSON.stringify(logs);
    expect(text).not.toContain(body.api_key);
    expect(text).not.toContain(started.device_code);
  });

  it('contra phishing: o painel vê de onde veio o pedido (IP, país, cidade, aparelho) e se é a mesma rede', async () => {
    const opened = new Request(new URL('/cli/login', BASE), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'cf-connecting-ip': '203.0.113.9',
        'cf-ipcountry': 'PT',
      },
      body: JSON.stringify({ device_name: 'notebook-\u0007estranho' }),
    });
    Object.defineProperty(opened, 'cf', { value: { city: 'Lisboa' } });
    const response = await app.request(opened, undefined, env);
    expect(response.status).toBe(201);
    const started = (await response.json()) as CliLoginStartBody;

    // Outra rede (o `request` sorteia IPs 10.7.x.x): a página avisa com mais força.
    const other = await request(`/dashboard/cli-login/${started.user_code}`, {
      headers: { Cookie: ana.cookie },
    });
    expect(await other.json()).toMatchObject({
      status: 'pending',
      device_name: 'notebook-estranho',
      request_ip: '203.0.113.9',
      request_country: 'PT',
      request_city: 'Lisboa',
      same_network: false,
    } satisfies Partial<CliLoginViewBody>);

    const same = await app.request(
      new Request(new URL(`/dashboard/cli-login/${started.user_code}`, BASE), {
        headers: { Cookie: ana.cookie, 'cf-connecting-ip': '203.0.113.9' },
      }),
      undefined,
      env,
    );
    expect(((await same.json()) as CliLoginViewBody).same_network).toBe(true);

    // País desconhecido (`XX`) ou Tor (`T1`) não viram país; sem IP, nunca é "a mesma rede".
    const unknown = await app.request(
      new Request(new URL('/cli/login', BASE), {
        method: 'POST',
        headers: { 'cf-ipcountry': 'T1' },
      }),
      undefined,
      env,
    );
    const code = ((await unknown.json()) as CliLoginStartBody).user_code;
    const viewed = await app.request(
      new Request(new URL(`/dashboard/cli-login/${code}`, BASE), {
        headers: { Cookie: ana.cookie },
      }),
      undefined,
      env,
    );
    expect(await viewed.json()).toMatchObject({
      device_name: null,
      request_ip: null,
      request_country: null,
      request_city: null,
      same_network: false,
    } satisfies Partial<CliLoginViewBody>);
  });

  it('perguntar antes do intervalo dá 429 com Retry-After', async () => {
    const started = await start();
    expect((await poll(started.device_code)).status).toBe(200);
    const fast = await post('/cli/login/token', { device_code: started.device_code });
    await expectProblem(fast, 429, 'rate_limited');
    expect(Number(fast.headers.get('Retry-After'))).toBeGreaterThanOrEqual(1);
  });

  it('cancelado no painel: o CLI recebe denied e nada é criado', async () => {
    const started = await start();
    const denied = await post(
      `/dashboard/cli-login/${started.user_code}/deny`,
      undefined,
      panel(ana),
    );
    expect(((await denied.json()) as CliLoginViewBody).status).toBe('denied');
    expect(await (await poll(started.device_code)).json()).toEqual({ status: 'denied' });
    // Depois de cancelado, não dá para autorizar.
    const late = await approve(ana, started.user_code);
    expect(((await late.json()) as CliLoginViewBody).status).toBe('denied');
  });

  it('vence em 10 min: o CLI recebe expired e o painel não autoriza mais', async () => {
    const started = await start();
    clock += CLI_LOGIN_TTL_SECONDS * 1_000;
    const late = await approve(ana, started.user_code);
    expect(((await late.json()) as CliLoginViewBody).status).toBe('expired');
    expect(await (await poll(started.device_code)).json()).toEqual({ status: 'expired' });

    // Autorizado mas não buscado dentro do prazo também vence.
    const other = await start();
    await approve(ana, other.user_code);
    clock += CLI_LOGIN_TTL_SECONDS * 1_000;
    expect(await (await poll(other.device_code)).json()).toEqual({ status: 'expired' });

    // O alarme apaga o pedido: depois, `404` no painel.
    const code = normalizeUserCode(other.user_code) ?? '';
    await cli.objects.get(cliLoginObjectName(code))?.object.alarm();
    await expectProblem(
      await request(`/dashboard/cli-login/${other.user_code}`, { headers: { Cookie: ana.cookie } }),
      404,
      'not_found',
    );
  });

  it('segredo do CLI errado: 404, e o pedido é invalidado depois de 5 tentativas', async () => {
    const started = await start();
    const code = normalizeUserCode(started.user_code) ?? '';
    const forged = `zpcli_${code}_${'A'.repeat(40)}`;
    for (let i = 0; i < MAX_DEVICE_CODE_FAILURES; i++) {
      await expectProblem(await poll(forged), 404, 'not_found');
    }
    // Nem o CLI legítimo nem o painel conseguem seguir: a pessoa gera outro código.
    expect(await (await poll(started.device_code)).json()).toEqual({ status: 'expired' });
    const view = await request(`/dashboard/cli-login/${started.user_code}`, {
      headers: { Cookie: ana.cookie },
    });
    expect(((await view.json()) as CliLoginViewBody).status).toBe('expired');
    // Formato inválido nem chega ao DO.
    await expectProblem(await poll('zpcli_nada'), 404, 'not_found');
    await expectProblem(await post('/cli/login/token', { device_code: 42 }), 404, 'not_found');
  });

  it('o tenant B não autoriza com o projeto do tenant A, e a key nasce no tenant de quem autorizou', async () => {
    const started = await start();
    await expectProblem(
      await approve(bia, started.user_code, { project_id: ana.projectId }),
      404,
      'not_found',
    );
    const stillPending = await request(`/dashboard/cli-login/${started.user_code}`, {
      headers: { Cookie: ana.cookie },
    });
    expect(((await stillPending.json()) as CliLoginViewBody).status).toBe('pending');

    const ok = await approve(bia, started.user_code, { project_id: bia.projectId, mode: 'test' });
    expect(ok.status).toBe(200);
    const body = (await (await poll(started.device_code)).json()) as Extract<
      CliLoginTokenBody,
      { status: 'approved' }
    >;
    expect(body.project_id).toBe(bia.projectId);
    expect(body.email).toBe(bia.email);
    // A key de B não alcança nada de A.
    const whoami = (await (
      await request('/cli/whoami', { headers: { Authorization: `Bearer ${body.api_key}` } })
    ).json()) as CliWhoamiBody;
    expect(whoami.project_id).toBe(bia.projectId);
  });

  it('modo produção só se a pessoa escolher; modo inválido é 422', async () => {
    const started = await start();
    await expectProblem(
      await approve(ana, started.user_code, { mode: 'prod' }),
      422,
      'validation_failed',
    );
    await approve(ana, started.user_code, { mode: 'live' });
    const body = (await (await poll(started.device_code)).json()) as Extract<
      CliLoginTokenBody,
      { status: 'approved' }
    >;
    expect(body.mode).toBe('live');
    expect(body.api_key).toMatch(/^zp_live_/);
  });

  it('painel: sem sessão 401, POST sem a origem do painel 400, código malformado 404', async () => {
    const started = await start();
    await expectProblem(
      await request(`/dashboard/cli-login/${started.user_code}`),
      401,
      'invalid_api_key',
    );
    await expectProblem(
      await post(`/dashboard/cli-login/${started.user_code}/approve`, {}, { Cookie: ana.cookie }),
      400,
      'invalid_request',
    );
    await expectProblem(
      await request('/dashboard/cli-login/AAAA-AAAA', { headers: { Cookie: ana.cookie } }),
      404,
      'not_found',
    );
    await expectProblem(
      await request('/dashboard/cli-login/BBBB-BBBB', { headers: { Cookie: ana.cookie } }),
      404,
      'not_found',
    );
  });

  it('rate limit: abrir pedido, perguntar e consultar no painel', async () => {
    limited.add('ratelimit:cli:start:');
    const blocked = await post('/cli/login', {});
    await expectProblem(blocked, 429, 'rate_limited');
    expect(blocked.headers.get('Retry-After')).toBe('30');

    limited = new Set(['ratelimit:cli:token:']);
    await expectProblem(await post('/cli/login/token', { device_code: 'x' }), 429, 'rate_limited');

    limited = new Set([`ratelimit:cli:dashboard:${ana.tenantId}`]);
    await expectProblem(
      await request('/dashboard/cli-login/WDJB-MJHT', { headers: { Cookie: ana.cookie } }),
      429,
      'rate_limited',
    );
  });

  it('o navegador não usa as rotas do CLI', async () => {
    await expectProblem(
      await post('/cli/login', {}, { Origin: 'https://evil.exemplo.test' }),
      403,
      'browser_requests_blocked',
    );
    await expectProblem(
      await request('/cli/listen', {
        headers: { Origin: 'https://evil.exemplo.test', Upgrade: 'websocket' },
      }),
      403,
      'browser_requests_blocked',
    );
    // O `fetch` do Node manda `Sec-Fetch-Mode: cors` sozinho: sem `Origin`, é o CLI e passa.
    const node = await post('/cli/login', {}, { 'Sec-Fetch-Mode': 'cors' });
    expect(node.status).toBe(201);
  });

  it('sem o binding CLI_LOGIN o login não existe', async () => {
    const { CLI_LOGIN: _, ...without } = env;
    const response = await app.request(
      new Request(`${BASE}/cli/login`, { method: 'POST', body: '{}' }),
      undefined,
      without,
    );
    await expectProblem(response, 404, 'not_found');
  });

  it('logout revoga só a própria key do CLI', async () => {
    const started = await start();
    await approve(ana, started.user_code);
    const { api_key } = (await (await poll(started.device_code)).json()) as Extract<
      CliLoginTokenBody,
      { status: 'approved' }
    >;
    const auth = { Authorization: `Bearer ${api_key}` };
    const out = await post('/cli/logout', undefined, auth);
    expect(out.status).toBe(204);
    await expectProblem(await request('/cli/whoami', { headers: auth }), 401, 'invalid_api_key');
    await expectProblem(await post('/cli/logout', undefined, auth), 401, 'invalid_api_key');

    // Key do painel não é revogada pelo logout do CLI.
    const created = await post('/dashboard/keys', { mode: 'test' }, panel(ana));
    const { key } = (await created.json()) as { key: string };
    expect((await post('/cli/logout', undefined, { Authorization: `Bearer ${key}` })).status).toBe(
      204,
    );
    expect(
      (await request('/cli/whoami', { headers: { Authorization: `Bearer ${key}` } })).status,
    ).toBe(200);
  });

  it('túnel: key obrigatória, só WebSocket, e o DO do projeto recebe a conexão presa ao modo', async () => {
    await expectProblem(
      await request('/cli/listen', { headers: { Upgrade: 'websocket' } }),
      401,
      'invalid_api_key',
    );

    const started = await start();
    await approve(ana, started.user_code);
    const { api_key } = (await (await poll(started.device_code)).json()) as Extract<
      CliLoginTokenBody,
      { status: 'approved' }
    >;
    const auth = { Authorization: `Bearer ${api_key}` };
    await expectProblem(await request('/cli/listen', { headers: auth }), 400, 'invalid_request');

    live.calls.length = 0;
    // O fake responde 200 (não dá para montar um 101 no Node): a rota recusa, mas a chamada fica.
    await request('/cli/listen', { headers: { ...auth, Upgrade: 'websocket' } });
    expect(live.calls).toHaveLength(1);
    const call = live.calls[0];
    expect(call?.name).toBe(
      liveObjectName(ana.tenantId, fromPublicId('proj', ana.projectId) ?? ''),
    );
    expect(call?.request.headers.get(LIVE_MODE_HEADER)).toBe('test');
    expect(call?.request.headers.get(LIVE_PROJECT_HEADER)).toBe(ana.projectId);

    limited = new Set(['ratelimit:cli:listen:']);
    await expectProblem(
      await request('/cli/listen', { headers: { ...auth, Upgrade: 'websocket' } }),
      429,
      'rate_limited',
    );
  });

  it('o túnel preso a um modo só recebe eventos daquele modo; o painel recebe os dois', () => {
    expect(liveModeAccepts('test', { livemode: false })).toBe(true);
    expect(liveModeAccepts('test', { livemode: true })).toBe(false);
    expect(liveModeAccepts('live', { livemode: true })).toBe(true);
    expect(liveModeAccepts('live', { livemode: false })).toBe(false);
    expect(liveModeAccepts(undefined, { livemode: true })).toBe(true);
    expect(liveModeAccepts(undefined, { livemode: false })).toBe(true);
    // O túnel vencido fecha com o código que o CLI entende como "reconecte já".
    expect(LIVE_CLOSE_EXPIRED).toBe(CLI_LISTEN_CLOSE_EXPIRED);
    expect(MAX_TUNNEL_SOCKET_AGE_MS).toBeLessThanOrEqual(5 * 60 * 1_000);
  });
});
