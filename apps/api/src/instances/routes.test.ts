// "Pronto quando" da F2-05: testes de contrato contra a OpenAPI e dos limites. App inteiro (Hono +
// Better Auth de verdade) contra o Postgres local (PGlite): duas pessoas se cadastram por link
// mágico (e-mail e Turnstile falsos), criam keys pelo painel e usam `/v1/instances` com elas.

import { PROBLEM_CONTENT_TYPE, type Problem } from '@zapet/contracts';
import openapiYaml from '@zapet/contracts/openapi.yaml?raw';
import { createDb, type Db } from '@zapet/db';
import { FakeProvider, ProviderError } from '@zapet/provider';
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
import { OPEN_SIGNUP_FLAGS } from '../invites/testing.js';
import { RateLimitClient, type RateLimitNamespace } from '../ratelimit/client.js';
import { handleRateLimitRequest, RateLimitState } from '../ratelimit/durable-object.js';
import { schema } from '../test/openapi.js';
import { instancesRoutes } from './routes.js';
import { DEFAULT_TEST_INSTANCE_NAME, MAX_TEST_INSTANCES_PER_PROJECT } from './store.js';

const BASE = 'http://localhost:8787';
const INSTANCES = '/v1/instances';
/** Montagem extra, só no teste, com um sandbox que falha sob comando. */
const FLAKY = '/v1/_flaky/instances';
/** Montagem extra, só no teste, com o rate limit de leitura num DO falso de relógio parado. */
const LIMITED = '/v1/_limited/instances';

/** Namespace falso do `RateLimiter`: o relógio não anda, então o balde não reabastece. */
function frozenRateLimit(): RateLimitNamespace {
  const states = new Map<string, RateLimitState>();
  return {
    idFromName: (name) => name,
    get: (id: never) => {
      const name = id as unknown as string;
      let state = states.get(name);
      if (!state) {
        state = new RateLimitState(() => 0);
        states.set(name, state);
      }
      const current = state;
      return { fetch: (request: Request) => handleRateLimitRequest(current, request) };
    },
  };
}

interface InstanceBody {
  id: string;
  project_id: string;
  name: string;
  mode: 'test' | 'live';
  status: string;
  connected_phone: string | null;
  created_at: string;
  updated_at: string;
}

interface ListBody {
  data: InstanceBody[];
  has_more: boolean;
}

interface Session {
  cookie: string;
  tenantId: string;
  defaultProjectId: string;
}

type Operation = { method: string; path: string; status: string };

/** Operações e status que a OpenAPI declara para um path. */
function declared(path: string): Operation[] {
  const doc = parse(openapiYaml) as { paths: Record<string, Record<string, unknown>> };
  const item = doc.paths[path] ?? {};
  const ops: Operation[] = [];
  for (const [method, op] of Object.entries(item)) {
    if (method === 'parameters') continue;
    const responses = (op as { responses: Record<string, unknown> }).responses;
    for (const status of Object.keys(responses)) ops.push({ method, path, status });
  }
  return ops;
}

describe('instâncias da API pública (F2-05)', () => {
  let local: LocalDatabase;
  let env: Env;
  let db: Db;
  const mailer = createMemoryMailer();
  const flaky = new FakeProvider({ autoConnect: { phone: '+5511900000000' } });
  const app = createApp({
    reporter: { bindRequest: () => {}, capture: () => {} },
    logger: () => {},
    auth: { mailer, fetch: fakeSiteverify(), signupFlags: OPEN_SIGNUP_FLAGS },
  });
  app.route(FLAKY, instancesRoutes({ sandbox: () => flaky }));
  app.route(
    LIMITED,
    instancesRoutes({ rateLimit: { client: new RateLimitClient(frozenRateLimit()) } }),
  );

  let ip = 0;
  const request = (path: string, init?: RequestInit) => {
    const req = new Request(new URL(path, BASE), init);
    ip += 1;
    req.headers.set('cf-connecting-ip', `10.5.${Math.floor(ip / 250)}.${(ip % 250) + 1}`);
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

  /** Chamada da API pública com a key, sem `Origin` (como um backend). */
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

  async function createProject(session: Session, name: string): Promise<string> {
    const response = await dashboard(session, 'POST', '/dashboard/projects', { name });
    expect(response.status).toBe(201);
    return ((await response.json()) as { id: string }).id;
  }

  async function expectInstance(response: Response, status: number): Promise<InstanceBody> {
    expect(response.status).toBe(status);
    expect(response.headers.get('Content-Type')).toContain('application/json');
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    const body = (await response.json()) as InstanceBody;
    const validate = schema('Instance');
    expect(validate(body), JSON.stringify(validate.errors)).toBe(true);
    return body;
  }

  async function expectList(response: Response): Promise<ListBody> {
    expect(response.status).toBe(200);
    const body = (await response.json()) as ListBody;
    const validate = schema('InstanceList');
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

  /** Cria uma instância de teste e devolve o corpo validado. */
  async function newInstance(key: string, name?: string): Promise<InstanceBody> {
    return expectInstance(
      await api(key, 'POST', INSTANCES, name === undefined ? undefined : { name }),
      201,
    );
  }

  /** Instância de produção direto no banco: a API ainda não cria (exige plano). */
  async function addLiveInstance(session: Session, projectPublicId: string): Promise<string> {
    const [row] = await db.withTenant(session.tenantId, (tx) =>
      tx.query<{ id: string }>(
        `INSERT INTO instances (tenant_id, project_id, mode, name)
         VALUES ($1, $2, 'live', 'Loja de verdade') RETURNING id`,
        [session.tenantId, fromPublicId('proj', projectPublicId)],
      ),
    );
    return toPublicId('inst', String(row?.id));
  }

  /** Projeto novo da Ana com uma key de teste, para cada teste ter o seu limite de 5. */
  async function freshProject(name: string): Promise<{ projectId: string; key: string }> {
    const projectId = await createProject(ana, name);
    return { projectId, key: await createKey(ana, 'test', projectId) };
  }

  let ana: Session;
  let bia: Session;
  let anaTest: string;
  let anaLive: string;

  beforeAll(async () => {
    local = await startLocalDatabase();
    env = {
      DATABASE_URL: local.url,
      // Segredo gerado na hora: nada de valor fixo no repositório.
      BETTER_AUTH_SECRET: `${crypto.randomUUID()}${crypto.randomUUID()}`,
      BETTER_AUTH_URL: BASE,
      TURNSTILE_SECRET_KEY: TURNSTILE_TEST_SECRET_PASS,
    };
    db = createDb({ connectionString: local.url, max: 1 });
    ana = await signIn('ana@exemplo.test');
    bia = await signIn('bia@exemplo.test');
    anaTest = await createKey(ana, 'test');
    anaLive = await createKey(ana, 'live');
  }, 60_000);

  afterAll(async () => {
    await db?.end();
    await local?.stop();
  });

  describe('contrato (OpenAPI)', () => {
    it('a OpenAPI declara as cinco operações com os status que a API devolve', () => {
      const ops = [...declared('/v1/instances'), ...declared('/v1/instances/{instance_id}')];
      const has = (method: string, status: string) =>
        ops.some((o) => o.method === method && o.status === status);
      expect(has('get', '200')).toBe(true);
      expect(has('post', '201')).toBe(true);
      expect(ops.filter((o) => o.method === 'get' && o.status === '200')).toHaveLength(2);
      expect(has('patch', '200')).toBe(true);
      expect(has('delete', '204')).toBe(true);
      for (const method of ['get', 'post', 'patch', 'delete']) {
        expect(has(method, '4XX'), `${method} 4XX`).toBe(true);
      }
    });

    it('cria instância de teste: 201, id inst_, projeto da key, já conectada no sandbox', async () => {
      const created = await newInstance(anaTest);
      expect(created.id).toMatch(/^inst_[0-9A-Za-z]{22}$/);
      expect(created).toMatchObject({
        project_id: ana.defaultProjectId,
        name: DEFAULT_TEST_INSTANCE_NAME,
        mode: 'test',
        status: 'connected',
      });
      expect(created.connected_phone).toMatch(/^\+551190000\d{4}$/);
      expect(created.created_at).toMatch(/Z$/);

      const read = await expectInstance(
        await api(anaTest, 'GET', `${INSTANCES}/${created.id}`),
        200,
      );
      expect(read).toEqual(created);
      await api(anaTest, 'DELETE', `${INSTANCES}/${created.id}`);
    });

    it('lista, renomeia (o id não muda) e exclui (some na hora)', async () => {
      const { key } = await freshProject('Clínica Sorriso');
      const created = await newInstance(key, '  Atendimento   da Clínica ');
      expect(created.name).toBe('Atendimento da Clínica');

      const list = await expectList(await api(key, 'GET', INSTANCES));
      expect(list).toEqual({ data: [created], has_more: false });

      const renamed = await expectInstance(
        await api(key, 'PATCH', `${INSTANCES}/${created.id}`, { name: 'Recepção' }),
        200,
      );
      expect(renamed).toMatchObject({ id: created.id, name: 'Recepção' });
      expect(renamed.connected_phone).toBe(created.connected_phone);

      const deleted = await api(key, 'DELETE', `${INSTANCES}/${created.id}`);
      expect(deleted.status).toBe(204);
      expect(await deleted.text()).toBe('');
      await expectProblem(await api(key, 'GET', `${INSTANCES}/${created.id}`), 404, 'not_found');
      await expectProblem(await api(key, 'DELETE', `${INSTANCES}/${created.id}`), 404, 'not_found');
      expect((await expectList(await api(key, 'GET', INSTANCES))).data).toEqual([]);
    });

    it('sem key, ou com key inválida: 401 invalid_api_key', async () => {
      await expectProblem(await request(INSTANCES), 401, 'invalid_api_key');
      await expectProblem(await request(INSTANCES, { method: 'POST' }), 401, 'invalid_api_key');
      await expectProblem(
        await api(`zp_test_${'C'.repeat(32)}`, 'GET', INSTANCES),
        401,
        'invalid_api_key',
      );
    });

    it('entrada inválida: problem+json com o code do catálogo', async () => {
      const created = await newInstance(anaTest);
      await expectProblem(
        await api(anaTest, 'POST', INSTANCES, { name: 'x'.repeat(101) }),
        422,
        'validation_failed',
      );
      await expectProblem(
        await api(anaTest, 'POST', INSTANCES, { name: '   ' }),
        422,
        'validation_failed',
      );
      await expectProblem(await api(anaTest, 'POST', INSTANCES, []), 400, 'invalid_request');
      await expectProblem(await api(anaTest, 'POST', INSTANCES, '{'), 400, 'invalid_request');
      await expectProblem(
        await api(anaTest, 'PATCH', `${INSTANCES}/${created.id}`, {}),
        422,
        'validation_failed',
      );
      await expectProblem(
        await api(anaTest, 'PATCH', `${INSTANCES}/${created.id}`, { name: 42 }),
        422,
        'validation_failed',
      );
      // Id malformado ou de outro recurso (D-18) é 404, como um id que não existe.
      await expectProblem(await api(anaTest, 'GET', `${INSTANCES}/inst_x`), 404, 'not_found');
      await expectProblem(
        await api(anaTest, 'GET', `${INSTANCES}/${ana.defaultProjectId}`),
        404,
        'not_found',
      );
      await api(anaTest, 'DELETE', `${INSTANCES}/${created.id}`);
    });

    it('falha do sandbox vira problem+json do catálogo', async () => {
      flaky.failNext(
        'create',
        new ProviderError('provider_unavailable', 'fora', { retryAfter: 5 }),
      );
      const response = await api(anaTest, 'POST', FLAKY);
      const problem = await expectProblem(response, 503, 'provider_unavailable');
      expect(problem.retry_after).toBe(5);
      expect(response.headers.get('Retry-After')).toBe('5');
    });
  });

  describe('limites (D-93.17)', () => {
    it(`até ${MAX_TEST_INSTANCES_PER_PROJECT} instâncias de teste por projeto; a 6ª é 422`, async () => {
      const { key } = await freshProject('Loja Bella');
      const created: InstanceBody[] = [];
      for (let i = 0; i < MAX_TEST_INSTANCES_PER_PROJECT; i += 1) {
        created.push(await newInstance(key, `Teste ${i + 1}`));
      }
      const problem = await expectProblem(
        await api(key, 'POST', INSTANCES, { name: 'Sexta' }),
        422,
        'validation_failed',
      );
      expect(problem.hint).toBeTruthy();
      const list = await expectList(await api(key, 'GET', INSTANCES));
      expect(list.data).toHaveLength(MAX_TEST_INSTANCES_PER_PROJECT);

      // O limite é por projeto: outro projeto da mesma conta cria normalmente.
      const other = await freshProject('Agência Pixel');
      await newInstance(other.key);

      // Excluir libera a vaga.
      const first = created[0];
      if (!first) throw new Error('sem instância');
      expect((await api(key, 'DELETE', `${INSTANCES}/${first.id}`)).status).toBe(204);
      await newInstance(key, 'Volta');
      await expectProblem(await api(key, 'POST', INSTANCES), 422, 'validation_failed');
    });

    it('instâncias de produção não contam no limite de teste', async () => {
      const { projectId, key } = await freshProject('Com produção');
      for (let i = 0; i < 3; i += 1) await addLiveInstance(ana, projectId);
      for (let i = 0; i < MAX_TEST_INSTANCES_PER_PROJECT; i += 1) await newInstance(key);
      await expectProblem(await api(key, 'POST', INSTANCES), 422, 'validation_failed');
    });

    it('key de produção não cria instância sem plano: 402 payment_required', async () => {
      const problem = await expectProblem(
        await api(anaLive, 'POST', INSTANCES, { name: 'Loja' }),
        402,
        'payment_required',
      );
      expect(problem.hint).toContain('zp_test_');
    });
  });

  describe('paginação (D-50, D-93.14)', () => {
    it('ordem decrescente, limit, starting_after, ending_before e since', async () => {
      const { key } = await freshProject('Paginação');
      const made: InstanceBody[] = [];
      for (let i = 0; i < 5; i += 1) made.push(await newInstance(key, `P${i}`));
      const newestFirst = [...made].reverse().map((i) => i.id);

      const all = await expectList(await api(key, 'GET', INSTANCES));
      expect(all.data.map((i) => i.id)).toEqual(newestFirst);

      const p1 = await expectList(await api(key, 'GET', `${INSTANCES}?limit=2`));
      expect(p1.has_more).toBe(true);
      const p2 = await expectList(
        await api(key, 'GET', `${INSTANCES}?limit=2&starting_after=${p1.data[1]?.id}`),
      );
      const p3 = await expectList(
        await api(key, 'GET', `${INSTANCES}?limit=2&starting_after=${p2.data[1]?.id}`),
      );
      expect(p3.has_more).toBe(false);
      expect([...p1.data, ...p2.data, ...p3.data].map((i) => i.id)).toEqual(newestFirst);

      const back = await expectList(
        await api(key, 'GET', `${INSTANCES}?limit=2&ending_before=${p3.data[0]?.id}`),
      );
      expect(back.data.map((i) => i.id)).toEqual(p2.data.map((i) => i.id));

      const future = await expectList(
        await api(key, 'GET', `${INSTANCES}?since=2999-01-01T00:00:00Z`),
      );
      expect(future.data).toEqual([]);
      const past = await expectList(
        await api(key, 'GET', `${INSTANCES}?since=2000-01-01T00:00:00Z`),
      );
      expect(past.data).toHaveLength(5);
    });

    it('parâmetros inválidos: 422 validation_failed', async () => {
      for (const query of [
        'limit=0',
        'limit=101',
        'limit=dez',
        'since=ontem',
        'starting_after=inst_x',
        `starting_after=${(await newInstance(anaTest)).id}&ending_before=${ana.defaultProjectId}`,
      ]) {
        await expectProblem(
          await api(anaTest, 'GET', `${INSTANCES}?${query}`),
          422,
          'validation_failed',
        );
      }
      // Cursor de outro projeto não é cursor desta lista.
      const other = await freshProject('Cursor alheio');
      const foreign = await newInstance(other.key);
      await expectProblem(
        await api(anaTest, 'GET', `${INSTANCES}?starting_after=${foreign.id}`),
        422,
        'validation_failed',
      );
    });
  });

  describe('modo da key (D-93.5): 409 instance_mode_mismatch', () => {
    it('key de produção com instância de teste', async () => {
      const created = await newInstance(anaTest, 'Só teste');
      const path = `${INSTANCES}/${created.id}`;
      const problem = await expectProblem(
        await api(anaLive, 'GET', path),
        409,
        'instance_mode_mismatch',
      );
      expect(problem.detail).toContain(created.id);
      expect(problem.hint).toContain('ZAPET_INSTANCE_ID');
      await expectProblem(
        await api(anaLive, 'PATCH', path, { name: 'Trocado' }),
        409,
        'instance_mode_mismatch',
      );
      await expectProblem(await api(anaLive, 'DELETE', path), 409, 'instance_mode_mismatch');
      // Nada mudou, e a lista de produção não mostra a de teste.
      expect((await expectInstance(await api(anaTest, 'GET', path), 200)).name).toBe('Só teste');
      const live = await expectList(await api(anaLive, 'GET', INSTANCES));
      expect(live.data.map((i) => i.id)).not.toContain(created.id);
      await api(anaTest, 'DELETE', path);
    });

    it('key de teste com instância de produção', async () => {
      const liveId = await addLiveInstance(ana, ana.defaultProjectId);
      await expectProblem(
        await api(anaTest, 'GET', `${INSTANCES}/${liveId}`),
        409,
        'instance_mode_mismatch',
      );
      const read = await expectInstance(await api(anaLive, 'GET', `${INSTANCES}/${liveId}`), 200);
      expect(read).toMatchObject({ mode: 'live', connected_phone: null });
      const test = await expectList(await api(anaTest, 'GET', INSTANCES));
      expect(test.data.map((i) => i.id)).not.toContain(liveId);
    });
  });

  describe('key de outro projeto → 404 (D-76)', () => {
    it('não lê, não renomeia, não exclui e não lista; 404 igual a id inexistente', async () => {
      const clinica = await freshProject('Projeto A');
      const loja = await freshProject('Projeto B');
      const inst = await newInstance(clinica.key, 'Da clínica');
      const path = `${INSTANCES}/${inst.id}`;

      const foreign = await expectProblem(await api(loja.key, 'GET', path), 404, 'not_found');
      await expectProblem(await api(loja.key, 'PATCH', path, { name: 'x' }), 404, 'not_found');
      await expectProblem(await api(loja.key, 'DELETE', path), 404, 'not_found');
      expect((await expectList(await api(loja.key, 'GET', INSTANCES))).data).toEqual([]);

      // Sem oráculo: a instância de outro projeto responde igual a uma que não existe.
      const missing = await expectProblem(
        await api(loja.key, 'GET', `${INSTANCES}/${toPublicId('inst', crypto.randomUUID())}`),
        404,
        'not_found',
      );
      expect({ detail: foreign.detail, hint: foreign.hint }).toEqual({
        detail: missing.detail,
        hint: missing.hint,
      });

      // A instância segue intacta para a key certa.
      expect((await expectInstance(await api(clinica.key, 'GET', path), 200)).name).toBe(
        'Da clínica',
      );
    });
  });

  describe('o tenant B não vê o tenant A', () => {
    it('a key da Bia não lista, não lê, não renomeia e não exclui instância da Ana', async () => {
      const inst = await newInstance(anaTest, 'Só da Ana');
      const path = `${INSTANCES}/${inst.id}`;
      const biaTest = await createKey(bia, 'test');

      const list = await expectList(await api(biaTest, 'GET', INSTANCES));
      expect(list.data.map((i) => i.id)).not.toContain(inst.id);
      await expectProblem(await api(biaTest, 'GET', path), 404, 'not_found');
      await expectProblem(await api(biaTest, 'PATCH', path, { name: 'Da Bia' }), 404, 'not_found');
      await expectProblem(await api(biaTest, 'DELETE', path), 404, 'not_found');
      await expectProblem(
        await api(biaTest, 'GET', `${INSTANCES}?starting_after=${inst.id}`),
        422,
        'validation_failed',
      );

      // A instância criada pela Bia fica no projeto dela.
      const hers = await newInstance(biaTest);
      expect(hers.project_id).toBe(bia.defaultProjectId);
      await expectProblem(await api(anaTest, 'GET', `${INSTANCES}/${hers.id}`), 404, 'not_found');

      expect((await expectInstance(await api(anaTest, 'GET', path), 200)).name).toBe('Só da Ana');
      await api(anaTest, 'DELETE', path);
    });
  });

  describe('rate limit de leitura (F2-09, D-49): 50 req/s por key', () => {
    // 50 leituras no PGlite: mais que os 5 s padrão.
    it('a 51ª leitura da key é 429; headers RateLimit-* em toda leitura; escrita não gasta', {
      timeout: 60_000,
    }, async () => {
      const { key } = await freshProject('Leitura limitada');
      const inst = await newInstance(key, 'Lida');

      // Escrita não gasta ficha de leitura e não leva os headers de leitura.
      const renamed = await api(key, 'PATCH', `${LIMITED}/${inst.id}`, { name: 'Lida 2' });
      expect(renamed.status).toBe(200);
      expect(renamed.headers.get('RateLimit-Limit')).toBeNull();

      for (let i = 1; i <= 50; i += 1) {
        // Erro depois da key também leva os headers (e gasta a ficha).
        const path =
          i === 1
            ? `${LIMITED}/${toPublicId('inst', '00000000-0000-4000-8000-000000000000')}`
            : LIMITED;
        const response = await api(key, 'GET', path);
        expect(response.status).toBe(i === 1 ? 404 : 200);
        expect(response.headers.get('RateLimit-Limit')).toBe('50');
        expect(response.headers.get('RateLimit-Remaining')).toBe(String(50 - i));
        await response.arrayBuffer();
      }

      const limited = await expectProblem(await api(key, 'GET', LIMITED), 429, 'rate_limited');
      expect(limited.retry_after).toBeGreaterThanOrEqual(1);

      // O balde é da key: outra key da mesma conta lê normalmente.
      const other = await freshProject('Outra key');
      expect((await api(other.key, 'GET', LIMITED)).status).toBe(200);
    });
  });
});
