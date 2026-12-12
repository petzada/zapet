// E2E do MCP remoto (F5-03): o caminho de uma ferramenta de IA (Claude, Cursor) de ponta a ponta,
// sem a ferramenta real. App inteiro (Hono + Better Auth com o plugin `mcp()` de verdade) contra o
// Postgres local (PGlite), com e-mail, siteverify e receptor de webhook falsos.
//
// 1. descoberta (RFC 9728 e 8414) e registro dinâmico do cliente (RFC 7591);
// 2. /authorize → página de autorização do painel → escolha de projeto e modo → código;
// 3. troca do código com PKCE → access token preso ao recurso `/mcp`;
// 4. `tools/list` e `tools/call` no `/mcp` (HTTP streamable);
// 5. alcance: só o projeto e o modo escolhidos; outra conta não aparece;
// 6. "Ferramentas de IA": a autorização aparece e desconectar corta na hora;
// 7. a key no `Authorization` continua valendo (D-94).
import { PROBLEM_CONTENT_TYPE, type Problem } from '@zapet/contracts';
import { createDb, type Db } from '@zapet/db';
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
import type { LogEntry } from '../log.js';
import { AUTHORIZATION_CLAIM, CLIENT_REGISTRATION_RATE_LIMIT } from './config.js';
import { MCP_TOOL_NAMES } from './server.js';

const BASE = 'http://localhost:8787';
const PANEL = 'http://localhost:3000';
const REDIRECT_URI = 'http://127.0.0.1:33418/callback';
const RECEIVER = 'https://receptor.exemplo.com.br/zapet';

interface Session {
  readonly cookie: string;
  readonly tenantId: string;
  readonly projectId: string;
}

interface Tokens {
  readonly access_token: string;
  readonly refresh_token?: string;
  readonly token_type: string;
}

interface ToolResult {
  content: { type: string; text?: string; data?: string; mimeType?: string }[];
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
}

describe('E2E: MCP remoto com OAuth por projeto e modo (F5-03)', () => {
  let local: LocalDatabase;
  let db: Db;
  let env: Env;
  const mailer = createMemoryMailer();
  const logs: LogEntry[] = [];
  const received: Request[] = [];
  const captured: unknown[] = [];

  const app = createApp({
    reporter: { bindRequest: () => {}, capture: (error) => captured.push(error) },
    logger: (entry) => logs.push(entry),
    auth: {
      mailer,
      fetch: fakeSiteverify(),
      validateSchema: true,
      signupFlags: OPEN_SIGNUP_FLAGS,
    },
    mcp: {
      webhookFetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
        received.push(new Request(input, init));
        return new Response('ok', { status: 200 });
      }) as typeof fetch,
    },
  });

  let ip = 0;
  const request = (path: string, init?: RequestInit) => {
    const req = new Request(new URL(path, BASE), init);
    ip += 1;
    req.headers.set('cf-connecting-ip', `10.9.${Math.floor(ip / 250)}.${(ip % 250) + 1}`);
    return app.request(req, undefined, env);
  };

  /** Mesma requisição, mas sempre do mesmo IP (para o limite por IP). */
  const requestFrom = (from: string, path: string, init?: RequestInit) => {
    const req = new Request(new URL(path, BASE), init);
    req.headers.set('cf-connecting-ip', from);
    return app.request(req, undefined, env);
  };

  async function signIn(email: string): Promise<Session> {
    const sent = await request('/auth/signup/magic-link', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: PANEL },
      body: JSON.stringify({
        email,
        terms_accepted: true,
        terms_version: CURRENT_TERMS_VERSION,
        turnstile_token: TURNSTILE_TEST_TOKEN,
        callback_url: `${PANEL}/painel`,
      }),
    });
    expect(sent.status).toBe(202);
    const message = mailer.outbox.findLast((m) => m.to === email);
    if (!message) throw new Error(`nenhum e-mail para ${email}`);
    const link = new URL(message.url);
    const clicked = await request(`${link.pathname}${link.search}`, { redirect: 'manual' });
    const cookie = clicked.headers
      .getSetCookie()
      .map((c) => c.split(';')[0])
      .find((c) => c?.includes('session_token'));
    if (!cookie) throw new Error('login sem cookie de sessão');
    const me = (await (await request('/auth/me', { headers: { Cookie: cookie } })).json()) as {
      account: { tenant_id: string; default_project_id: string };
    };
    return {
      cookie,
      tenantId: me.account.tenant_id,
      projectId: me.account.default_project_id,
    };
  }

  async function newProject(session: Session, name: string): Promise<string> {
    const [row] = await db.withTenant(session.tenantId, (tx) =>
      tx.query<{ id: string }>(
        'INSERT INTO projects (tenant_id, name) VALUES ($1, $2) RETURNING id',
        [session.tenantId, name],
      ),
    );
    return toPublicId('proj', String(row?.id));
  }

  async function newInstance(
    session: Session,
    projectId: string,
    mode: 'test' | 'live',
    name: string,
  ): Promise<string> {
    const [row] = await db.withTenant(session.tenantId, (tx) =>
      tx.query<{ id: string }>(
        `INSERT INTO instances (tenant_id, project_id, mode, name, status)
         VALUES ($1, $2, $3, $4, 'disconnected') RETURNING id`,
        [session.tenantId, fromPublicId('proj', projectId), mode, name],
      ),
    );
    return toPublicId('inst', String(row?.id));
  }

  async function registerClient(name: string): Promise<string> {
    const metadata = (await (
      await request('/.well-known/oauth-authorization-server/auth')
    ).json()) as { registration_endpoint: string };
    const registered = await request(new URL(metadata.registration_endpoint).pathname, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        client_name: name,
        redirect_uris: [REDIRECT_URI],
        token_endpoint_auth_method: 'none',
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
      }),
    });
    expect(registered.status).toBeLessThan(300);
    return ((await registered.json()) as { client_id: string }).client_id;
  }

  async function pkce(): Promise<{ verifier: string; challenge: string }> {
    const verifier = `${crypto.randomUUID()}${crypto.randomUUID()}`.replaceAll('-', '');
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
    const challenge = btoa(String.fromCharCode(...new Uint8Array(digest)))
      .replaceAll('+', '-')
      .replaceAll('/', '_')
      .replace(/=+$/, '');
    return { verifier, challenge };
  }

  /** /authorize com a sessão: devolve a query que a página de autorização recebe. */
  async function startAuthorize(
    session: Session | null,
    clientId: string,
    challenge: string,
  ): Promise<URL> {
    const params = new URLSearchParams({
      response_type: 'code',
      client_id: clientId,
      redirect_uri: REDIRECT_URI,
      scope: 'openid offline_access',
      state: crypto.randomUUID(),
      code_challenge: challenge,
      code_challenge_method: 'S256',
      resource: `${BASE}/mcp`,
    });
    const response = await request(`/auth/oauth2/authorize?${params}`, {
      redirect: 'manual',
      headers: session ? { Cookie: session.cookie } : {},
    });
    expect(response.status).toBe(302);
    return new URL(String(response.headers.get('Location')));
  }

  async function authorizeOnPanel(
    session: Session,
    page: URL,
    body: { accept: boolean; project_id?: string; mode?: 'test' | 'live' },
  ): Promise<Response> {
    return request('/dashboard/mcp/authorize', {
      method: 'POST',
      headers: { Cookie: session.cookie, Origin: PANEL, 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...body, oauth_query: page.search.slice(1) }),
    });
  }

  async function exchange(code: string, clientId: string, verifier: string): Promise<Tokens> {
    const response = await request('/auth/oauth2/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code,
        redirect_uri: REDIRECT_URI,
        client_id: clientId,
        code_verifier: verifier,
        resource: `${BASE}/mcp`,
      }),
    });
    expect(response.status).toBe(200);
    return (await response.json()) as Tokens;
  }

  /** Fluxo completo de uma ferramenta: registro, autorização no painel e token. */
  async function connectTool(
    session: Session,
    choice: { project_id: string; mode: 'test' | 'live' },
    clientName = 'Claude',
  ): Promise<{ tokens: Tokens; clientId: string; authorizationId: string }> {
    const clientId = await registerClient(clientName);
    const { verifier, challenge } = await pkce();
    const page = await startAuthorize(session, clientId, challenge);
    const authorized = await authorizeOnPanel(session, page, { accept: true, ...choice });
    expect(authorized.status).toBe(200);
    const result = (await authorized.json()) as {
      redirect_url: string;
      authorization_id: string;
    };
    const back = new URL(result.redirect_url);
    expect(`${back.origin}${back.pathname}`).toBe(REDIRECT_URI);
    const code = back.searchParams.get('code');
    if (!code) throw new Error(`sem código: ${result.redirect_url}`);
    return {
      tokens: await exchange(code, clientId, verifier),
      clientId,
      authorizationId: result.authorization_id,
    };
  }

  let rpcId = 0;
  async function mcp(token: string, method: string, params: unknown = {}): Promise<Response> {
    rpcId += 1;
    return request('/mcp', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        // Como um cliente real (e o Worker): o handler do MCP confere o Host em localhost.
        Host: new URL(BASE).host,
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        'MCP-Protocol-Version': '2025-06-18',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: rpcId, method, params }),
    });
  }

  async function rpcResult<T>(response: Response): Promise<T> {
    expect(response.status).toBe(200);
    const text = await response.text();
    const json = response.headers.get('Content-Type')?.includes('text/event-stream')
      ? text
          .split('\n')
          .filter((line) => line.startsWith('data:'))
          .map((line) => line.slice(5).trim())
          .join('')
      : text;
    const body = JSON.parse(json) as { result?: T; error?: unknown };
    if (!body.result) throw new Error(`JSON-RPC sem result: ${json}`);
    return body.result;
  }

  const call = async (token: string, name: string, args: Record<string, unknown> = {}) =>
    rpcResult<ToolResult>(await mcp(token, 'tools/call', { name, arguments: args }));

  async function expectProblem(response: Response, status: number, code: string) {
    expect(response.status).toBe(status);
    expect(response.headers.get('Content-Type')).toBe(PROBLEM_CONTENT_TYPE);
    const body = (await response.json()) as Problem;
    expect(body.code).toBe(code);
    return body;
  }

  let ana: Session;
  let bia: Session;
  let lojaB: string;

  beforeAll(async () => {
    local = await startLocalDatabase();
    db = createDb({ connectionString: local.url, max: 1 });
    env = {
      DATABASE_URL: local.url,
      BETTER_AUTH_SECRET: `${crypto.randomUUID()}${crypto.randomUUID()}`,
      BETTER_AUTH_URL: BASE,
      AUTH_TRUSTED_ORIGINS: PANEL,
      TURNSTILE_SECRET_KEY: TURNSTILE_TEST_SECRET_PASS,
      WEBHOOK_SECRETS_KEY: `${crypto.randomUUID()}${crypto.randomUUID()}`,
    };
    ana = await signIn('ana.mcp@exemplo.test');
    bia = await signIn('bia.mcp@exemplo.test');
    lojaB = await newProject(ana, 'Loja B');
  }, 90_000);

  afterAll(async () => {
    // Nenhum erro inesperado chegou ao Sentry durante o fluxo.
    expect(captured).toEqual([]);
    await db?.end();
    await local?.stop();
  });

  it('descoberta: recurso protegido e servidor de autorização na raiz do domínio', async () => {
    const resource = await request('/.well-known/oauth-protected-resource/mcp');
    expect(resource.status).toBe(200);
    const body = (await resource.json()) as { resource: string; authorization_servers: string[] };
    expect(body.resource).toBe(`${BASE}/mcp`);
    expect(body.authorization_servers).toHaveLength(1);

    const server = await request('/.well-known/oauth-authorization-server/auth');
    expect(server.status).toBe(200);
    const metadata = (await server.json()) as Record<string, unknown>;
    expect(metadata.authorization_endpoint).toBe(`${BASE}/auth/oauth2/authorize`);
    expect(metadata.token_endpoint).toBe(`${BASE}/auth/oauth2/token`);
    expect(metadata.registration_endpoint).toBe(`${BASE}/auth/oauth2/register`);
    expect(metadata.code_challenge_methods_supported).toContain('S256');

    await expectProblem(await request('/.well-known/nada'), 404, 'not_found');
  });

  it('sem credencial: 401 com WWW-Authenticate apontando os metadados do recurso', async () => {
    const response = await request('/mcp', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });
    expect(response.status).toBe(401);
    expect(response.headers.get('WWW-Authenticate')).toContain(
      `resource_metadata="${BASE}/.well-known/oauth-protected-resource/mcp"`,
    );
  });

  it('sem sessão, /authorize manda para a página de autorização do painel', async () => {
    const clientId = await registerClient('Cursor');
    const { challenge } = await pkce();
    const page = await startAuthorize(null, clientId, challenge);
    expect(`${page.origin}${page.pathname}`).toBe(`${PANEL}/autorizar`);
    expect(page.searchParams.get('client_id')).toBe(clientId);
  });

  it('a página mostra quem pede e os projetos; cancelar devolve access_denied', async () => {
    const clientId = await registerClient('Cursor');
    const { challenge } = await pkce();
    const page = await startAuthorize(ana, clientId, challenge);
    expect(`${page.origin}${page.pathname}`).toBe(`${PANEL}/autorizar`);

    const info = await request(`/dashboard/mcp/authorize${page.search}`, {
      headers: { Cookie: ana.cookie },
    });
    expect(info.status).toBe(200);
    const body = (await info.json()) as {
      client_name: string;
      user_email: string;
      projects: { id: string; is_default: boolean }[];
      default_mode: string;
    };
    expect(body.client_name).toBe('Cursor');
    expect(body.user_email).toBe('ana.mcp@exemplo.test');
    expect(body.default_mode).toBe('test');
    expect(body.projects.map((p) => p.id)).toEqual([ana.projectId, lojaB]);

    const cancelled = await authorizeOnPanel(ana, page, { accept: false });
    expect(cancelled.status).toBe(200);
    const result = (await cancelled.json()) as { redirect_url: string; authorization_id: null };
    expect(result.authorization_id).toBeNull();
    expect(new URL(result.redirect_url).searchParams.get('error')).toBe('access_denied');

    // Projeto de outra conta: 404, e nenhum código sai.
    const other = await authorizeOnPanel(ana, page, {
      accept: true,
      project_id: bia.projectId,
      mode: 'test',
    });
    await expectProblem(other, 404, 'not_found');
    // Fora da origem do painel: recusado antes de tudo.
    const csrf = await request('/dashboard/mcp/authorize', {
      method: 'POST',
      headers: { Cookie: ana.cookie, Origin: 'https://malicioso.test' },
      body: JSON.stringify({ accept: true, oauth_query: page.search.slice(1) }),
    });
    await expectProblem(csrf, 400, 'invalid_request');
  });

  it('autoriza a Loja B em teste: tools listadas e chamadas só nesse projeto e modo', {
    timeout: 60_000,
  }, async () => {
    const { tokens, authorizationId } = await connectTool(ana, { project_id: lojaB, mode: 'test' });
    expect(tokens.token_type.toLowerCase()).toBe('bearer');
    expect(tokens.refresh_token).toBeTruthy();
    const [, payload] = tokens.access_token.split('.');
    const claims = JSON.parse(atob(String(payload).replaceAll('-', '+').replaceAll('_', '/')));
    expect(claims.aud).toContain(`${BASE}/mcp`);
    expect(claims[AUTHORIZATION_CLAIM]).toBe(fromPublicId('mcpa', authorizationId));

    const init = await rpcResult<{ serverInfo: { name: string } }>(
      await mcp(tokens.access_token, 'initialize', {
        protocolVersion: '2025-06-18',
        capabilities: {},
        clientInfo: { name: 'teste', version: '0' },
      }),
    );
    expect(init.serverInfo.name).toBe('zapet');

    const listed = await rpcResult<{ tools: { name: string }[] }>(
      await mcp(tokens.access_token, 'tools/list'),
    );
    expect(listed.tools.map((t) => t.name)).toEqual([...MCP_TOOL_NAMES]);
    // Nada de mensagens nesta fatia (F5-04).
    expect(listed.tools.some((t) => /message/.test(t.name))).toBe(false);

    const context = await call(tokens.access_token, 'get_context');
    expect(context.structuredContent).toMatchObject({
      project_id: lojaB,
      project_name: 'Loja B',
      mode: 'test',
      authorized_via: 'oauth',
    });

    // Criar e conectar no sandbox, dentro da Loja B.
    const created = await call(tokens.access_token, 'create_instance', { name: 'Atendimento' });
    expect(created.isError).toBeFalsy();
    const instanceId = String(created.structuredContent?.id);
    expect(created.structuredContent).toMatchObject({ project_id: lojaB, mode: 'test' });
    // Desconectar, gerar o link para outra pessoa e reconectar (no sandbox, na hora).
    const disconnected = await call(tokens.access_token, 'disconnect_instance', {
      instance_id: instanceId,
    });
    expect(disconnected.structuredContent?.status).toBe('disconnected');
    const link = await call(tokens.access_token, 'create_connect_link', {
      instance_id: instanceId,
      inviter_name: 'Ana',
    });
    expect(String(link.structuredContent?.url)).toMatch(/^https:\/\/conectar\.zapet\.dev\//);
    const connected = await call(tokens.access_token, 'connect_instance', {
      instance_id: instanceId,
    });
    expect(connected.isError).toBeFalsy();
    const status = await call(tokens.access_token, 'get_instance_status', {
      instance_id: instanceId,
    });
    expect(status.structuredContent?.status).toBe('connected');

    // Alcance: instância do projeto padrão (outro projeto) → 404; da Loja B em produção → 409;
    // de outra conta → 404. A lista só tem a da Loja B em teste.
    const otherProject = await newInstance(ana, ana.projectId, 'test', 'Padrão');
    const otherMode = await newInstance(ana, lojaB, 'live', 'Produção B');
    const otherTenant = await newInstance(bia, bia.projectId, 'test', 'Da Bia');
    for (const [id, code] of [
      [otherProject, 'not_found'],
      [otherMode, 'instance_mode_mismatch'],
      [otherTenant, 'not_found'],
    ] as const) {
      const denied = await call(tokens.access_token, 'get_instance', { instance_id: id });
      expect(denied.isError).toBe(true);
      expect(denied.structuredContent).toMatchObject({ code });
    }
    const list = await call(tokens.access_token, 'list_instances');
    const ids = ((list.structuredContent?.data ?? []) as { id: string }[]).map((i) => i.id);
    expect(ids).toEqual([instanceId]);

    // Webhook do projeto e modo: segredo uma vez, evento de teste, log sem corpo.
    const webhook = await call(tokens.access_token, 'set_webhook', { url: RECEIVER });
    expect(webhook.isError).toBeFalsy();
    expect(String(webhook.structuredContent?.secret)).toMatch(/^whsec_/);
    expect(webhook.structuredContent?.webhook).toMatchObject({ project_id: lojaB, mode: 'test' });
    const sent = await call(tokens.access_token, 'send_test_webhook', {
      type: 'message.received',
    });
    expect(sent.isError).toBeFalsy();
    expect(received).toHaveLength(1);
    expect(sent.structuredContent).toMatchObject({ status: 'succeeded' });
    expect(sent.structuredContent).not.toHaveProperty('payload');
    expect(sent.structuredContent).not.toHaveProperty('response_body');
    const deliveries = await call(tokens.access_token, 'list_webhook_deliveries');
    const first = ((deliveries.structuredContent?.data ?? []) as Record<string, unknown>[])[0];
    expect(first).toMatchObject({ event_type: 'message.received' });
    const detail = await call(tokens.access_token, 'get_webhook_delivery', {
      delivery_id: String(first?.id),
    });
    expect(detail.structuredContent?.attempt_log).toHaveLength(1);
    expect(JSON.stringify(detail)).not.toContain('"data"');

    // Código: id da instância preenchido, key só de variável de ambiente.
    const code = await call(tokens.access_token, 'generate_integration_code', {
      stack: 'nextjs',
      task: 'send_message',
      instance_id: instanceId,
    });
    const source = String(code.structuredContent?.code);
    expect(source).toContain(instanceId);
    expect(source).toContain('process.env.ZAPET_API_KEY');
    expect(source).not.toMatch(/zp_(test|live)_[A-Za-z0-9]{8,}/);

    // Bia não vê nada da Ana pelo token dela.
    const biaTool = await connectTool(bia, { project_id: bia.projectId, mode: 'test' });
    const biaList = await call(biaTool.tokens.access_token, 'list_instances');
    expect(((biaList.structuredContent?.data ?? []) as { id: string }[]).map((i) => i.id)).toEqual([
      otherTenant,
    ]);
    const biaGet = await call(biaTool.tokens.access_token, 'get_instance', {
      instance_id: instanceId,
    });
    expect(biaGet.structuredContent).toMatchObject({ code: 'not_found' });

    // Nada de token, segredo ou corpo de evento nos logs.
    const logged = JSON.stringify(logs);
    expect(logged).not.toContain(tokens.access_token);
    expect(logged).not.toContain(String(webhook.structuredContent?.secret));
  });

  it('a autorização aparece em Ferramentas de IA; desconectar corta na hora', {
    timeout: 60_000,
  }, async () => {
    const { tokens, clientId, authorizationId } = await connectTool(
      ana,
      { project_id: ana.projectId, mode: 'live' },
      'Cursor',
    );
    const context = await call(tokens.access_token, 'get_context');
    expect(context.structuredContent).toMatchObject({ project_id: ana.projectId, mode: 'live' });

    const listed = await request('/dashboard/mcp/authorizations', {
      headers: { Cookie: ana.cookie },
    });
    expect(listed.status).toBe(200);
    const list = (await listed.json()) as {
      data: {
        id: string;
        client_name: string;
        mode: string;
        project_id: string;
        user_email: string;
        status: string;
        last_used_at: string | null;
      }[];
    };
    const row = list.data.find((a) => a.id === authorizationId);
    expect(row).toMatchObject({
      client_name: 'Cursor',
      mode: 'live',
      project_id: ana.projectId,
      user_email: 'ana.mcp@exemplo.test',
      status: 'active',
    });
    expect(row?.last_used_at).not.toBeNull();
    // Filtro por projeto e isolamento: a Bia não vê as da Ana.
    const byProject = (await (
      await request(`/dashboard/mcp/authorizations?project_id=${lojaB}`, {
        headers: { Cookie: ana.cookie },
      })
    ).json()) as { data: { project_id: string }[] };
    expect(byProject.data.every((a) => a.project_id === lojaB)).toBe(true);
    const biaList = (await (
      await request('/dashboard/mcp/authorizations', { headers: { Cookie: bia.cookie } })
    ).json()) as { data: { id: string }[] };
    expect(biaList.data.some((a) => a.id === authorizationId)).toBe(false);
    const biaRevoke = await request(`/dashboard/mcp/authorizations/${authorizationId}/revoke`, {
      method: 'POST',
      headers: { Cookie: bia.cookie, Origin: PANEL },
    });
    await expectProblem(biaRevoke, 404, 'not_found');

    const revoked = await request(`/dashboard/mcp/authorizations/${authorizationId}/revoke`, {
      method: 'POST',
      headers: { Cookie: ana.cookie, Origin: PANEL },
    });
    expect(revoked.status).toBe(200);
    expect(((await revoked.json()) as { status: string }).status).toBe('revoked');

    // O access token que já saiu para de valer na próxima chamada.
    const after = await mcp(tokens.access_token, 'tools/list');
    expect(after.status).toBe(401);
    expect(after.headers.get('WWW-Authenticate')).toContain('invalid_token');
    // E o refresh token não emite outro.
    const refreshed = await request('/auth/oauth2/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'refresh_token',
        refresh_token: String(tokens.refresh_token),
        client_id: clientId,
        resource: `${BASE}/mcp`,
      }),
    });
    expect(refreshed.status).toBeGreaterThanOrEqual(400);
    // Some da lista.
    const again = (await (
      await request('/dashboard/mcp/authorizations', { headers: { Cookie: ana.cookie } })
    ).json()) as { data: { id: string }[] };
    expect(again.data.some((a) => a.id === authorizationId)).toBe(false);
  });

  it('PKCE obrigatório e redirect_uri exato: nenhum código sai fora disso', async () => {
    const clientId = await registerClient('Cursor');
    const base = {
      response_type: 'code',
      client_id: clientId,
      scope: 'openid offline_access',
      state: 'estado',
      resource: `${BASE}/mcp`,
    };
    // Sem code_challenge: volta para a ferramenta com invalid_request, sem código.
    const noPkce = await request(
      `/auth/oauth2/authorize?${new URLSearchParams({ ...base, redirect_uri: REDIRECT_URI })}`,
      { redirect: 'manual', headers: { Cookie: ana.cookie } },
    );
    const back = new URL(String(noPkce.headers.get('Location')));
    expect(`${back.origin}${back.pathname}`).toBe(REDIRECT_URI);
    expect(back.searchParams.get('error')).toBe('invalid_request');
    expect(back.searchParams.get('code')).toBeNull();
    // Com `plain`: recusado também (só S256).
    const plain = await request(
      `/auth/oauth2/authorize?${new URLSearchParams({
        ...base,
        redirect_uri: REDIRECT_URI,
        code_challenge: 'a'.repeat(43),
        code_challenge_method: 'plain',
      })}`,
      { redirect: 'manual', headers: { Cookie: ana.cookie } },
    );
    expect(String(plain.headers.get('Location'))).not.toContain('code=');
    // redirect_uri fora do registrado: nunca redireciona para ele.
    const { challenge } = await pkce();
    for (const other of ['https://malicioso.test/callback', 'http://127.0.0.1:33418/outro']) {
      const wrong = await request(
        `/auth/oauth2/authorize?${new URLSearchParams({
          ...base,
          redirect_uri: other,
          code_challenge: challenge,
          code_challenge_method: 'S256',
        })}`,
        { redirect: 'manual', headers: { Cookie: ana.cookie } },
      );
      expect(String(wrong.headers.get('Location') ?? '')).not.toContain(
        new URL(other).host + new URL(other).pathname,
      );
    }
    // Código trocado sem o verifier certo: recusado.
    const flow = await pkce();
    const page = await startAuthorize(ana, clientId, flow.challenge);
    const done = await authorizeOnPanel(ana, page, {
      accept: true,
      project_id: ana.projectId,
      mode: 'test',
    });
    const code = new URL(
      ((await done.json()) as { redirect_url: string }).redirect_url,
    ).searchParams.get('code');
    const badVerifier = await request('/auth/oauth2/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code: String(code),
        redirect_uri: REDIRECT_URI,
        client_id: clientId,
        code_verifier: `${flow.verifier}x`,
        resource: `${BASE}/mcp`,
      }),
    });
    expect(badVerifier.status).toBeGreaterThanOrEqual(400);
  });

  it('pedido OAuth adulterado: 400 e a escolha pendente não sobra', async () => {
    const clientId = await registerClient('Cursor');
    const { challenge } = await pkce();
    const page = await startAuthorize(ana, clientId, challenge);
    const tampered = new URLSearchParams(page.search);
    tampered.set('scope', 'openid offline_access profile');
    const response = await request('/dashboard/mcp/authorize', {
      method: 'POST',
      headers: { Cookie: ana.cookie, Origin: PANEL, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        accept: true,
        project_id: ana.projectId,
        mode: 'live',
        oauth_query: tampered.toString(),
      }),
    });
    await expectProblem(response, 400, 'invalid_request');
    const pending = await db.withTenant(ana.tenantId, (tx) =>
      tx.query<{ id: string }>(
        `SELECT id FROM mcp_authorizations
          WHERE tenant_id = $1 AND authorized_at IS NULL AND revoked_at IS NULL`,
        [ana.tenantId],
      ),
    );
    expect(pending).toEqual([]);
  });

  it('registro aberto com teto por IP; gestão de clientes pela sessão fechada', async () => {
    const body = JSON.stringify({
      client_name: 'Robô',
      redirect_uris: [REDIRECT_URI],
      token_endpoint_auth_method: 'none',
    });
    const statuses: number[] = [];
    for (let i = 0; i <= CLIENT_REGISTRATION_RATE_LIMIT.max; i += 1) {
      const registered = await requestFrom('10.77.0.1', '/auth/oauth2/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body,
      });
      statuses.push(registered.status);
    }
    expect(statuses.slice(0, -1).every((s) => s < 300)).toBe(true);
    expect(statuses.at(-1)).toBe(429);
    // Outro IP continua registrando.
    expect(
      (
        await requestFrom('10.77.0.2', '/auth/oauth2/register', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body,
        })
      ).status,
    ).toBeLessThan(300);

    // Conta logada não cria, lista nem altera cliente OAuth pela sessão.
    const created = await request('/auth/oauth2/create-client', {
      method: 'POST',
      headers: { Cookie: ana.cookie, Origin: PANEL, 'Content-Type': 'application/json' },
      body: JSON.stringify({ client_name: 'Meu', redirect_uris: [REDIRECT_URI] }),
    });
    expect(created.status).toBe(401);
    const listed = await request('/auth/oauth2/get-clients', { headers: { Cookie: ana.cookie } });
    expect(listed.status).toBe(401);
  });

  it('o access token do MCP só vale no /mcp', { timeout: 60_000 }, async () => {
    const { tokens } = await connectTool(ana, { project_id: lojaB, mode: 'test' }, 'Claude');
    const auth = { Authorization: `Bearer ${tokens.access_token}` };
    await expectProblem(await request('/v1/instances', { headers: auth }), 401, 'invalid_api_key');
    const panel = await request('/dashboard/mcp/authorizations', { headers: auth });
    expect(panel.status).toBe(401);
  });

  it('a key no Authorization continua valendo para automação (D-94)', async () => {
    const created = await request('/dashboard/keys', {
      method: 'POST',
      headers: { Cookie: ana.cookie, Origin: PANEL, 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: 'test', project_id: lojaB, name: 'CI' }),
    });
    expect(created.status).toBe(201);
    const { key } = (await created.json()) as { key: string };
    const context = await call(key, 'get_context');
    expect(context.structuredContent).toMatchObject({
      project_id: lojaB,
      mode: 'test',
      authorized_via: 'api_key',
    });
    await expectProblem(
      await mcp(`zp_test_${'x'.repeat(32)}`, 'tools/list'),
      401,
      'invalid_api_key',
    );
    // Token qualquer (nem key, nem JWT nosso): 401 do OAuth.
    expect((await mcp('nao-e-um-token', 'tools/list')).status).toBe(401);
  });
});
