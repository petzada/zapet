// E2E das tools de agente do MCP (F8-07, D-132, D-135, D-136). App inteiro (Hono + Better Auth
// com o plugin `mcp()`) contra o Postgres local (PGlite), sem a ferramenta real e sem chamada à
// Anthropic: o modelo é falso e responde um roteiro.
//
// "Pronto quando": um cliente como o Claude Code conecta pelo OAuth no modo teste, cria a
// instância no sandbox, cria o agente por modelo, ajusta instruções, ferramentas e base, testa no
// sandbox (sem enviar nada nem contar na franquia), liga e vê o uso. E os limites por degrau pelo
// MCP: plano API sem agente, Agentes 1 com um agente por número, sem roteamento e sem as
// ferramentas do Agentes 3; ligar em produção pede confirmação; outra conta não vê nada.
import type Anthropic from '@anthropic-ai/sdk';
import { createDb, createSubscription, type Db } from '@zapet/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AgentModel, ModelRequest } from '../agents/runtime/model.js';
import { createApp } from '../app.js';
import { createMemoryMailer } from '../auth/mailer.js';
import { CURRENT_TERMS_VERSION } from '../auth/terms.js';
import { type LocalDatabase, startLocalDatabase } from '../auth/testing/harness.js';
import { fakeSiteverify } from '../auth/testing/siteverify.js';
import { TURNSTILE_TEST_SECRET_PASS, TURNSTILE_TEST_TOKEN } from '../auth/turnstile.js';
import type { Env } from '../env.js';
import { fromPublicId, toPublicId } from '../ids.js';
import { OPEN_SIGNUP_FLAGS } from '../invites/testing.js';
import { createApiKey } from '../keys/store.js';
import type { LogEntry } from '../log.js';
import {
  MCP_AGENT_TOOL_NAMES,
  SANDBOX_TEST_CHAT_ID,
  SANDBOX_TEST_HEADER,
  SANDBOX_TESTS_PER_MONTH,
} from './agents.js';
import { THIRD_PARTY_NOTICE, THIRD_PARTY_TRUST } from './messages.js';
import { MCP_TOOL_NAMES } from './server.js';

const BASE = 'http://localhost:8787';
const PANEL = 'http://localhost:3000';
const REDIRECT_URI = 'http://127.0.0.1:33418/callback';

interface ToolResult {
  content: { type: string; text?: string }[];
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
}

/** Texto que não pode aparecer em log (instruções, base e conversa do teste). */
const SECRET_INSTRUCTIONS = 'Fale como a Padaria Pão Quente e ofereça o pão de queijo da casa.';
const KNOWLEDGE_TEXT = 'Abrimos de segunda a sábado, das 6h às 20h. Domingo só até meio-dia.';
const CONTACT_TEXT = 'Oi! Vocês abrem domingo? Meu nome é Joana.';
const REPLY_TEXT = 'Oi, Joana! Domingo abrimos só até meio-dia. Posso ajudar em algo mais?';

/** Modelo falso: devolve o roteiro na ordem e guarda os pedidos. Nenhuma chamada real. */
function scriptedModel() {
  const requests: ModelRequest[] = [];
  const script: Anthropic.Message[] = [];
  const model: AgentModel = {
    complete: async (request) => {
      requests.push(structuredClone(request));
      const next = script.shift();
      if (!next) throw new Error('modelo falso: roteiro acabou');
      return next;
    },
  };
  return { model, requests, script };
}

function message(
  content: Anthropic.ContentBlock[],
  stop: Anthropic.Message['stop_reason'],
): Anthropic.Message {
  return {
    id: 'msg_fake',
    type: 'message',
    role: 'assistant',
    model: 'modelo-falso',
    content,
    stop_reason: stop,
    stop_sequence: null,
    usage: {
      input_tokens: 200,
      output_tokens: 40,
      cache_read_input_tokens: 0,
      cache_creation_input_tokens: 0,
    },
  } as unknown as Anthropic.Message;
}

const text = (value: string) =>
  message([{ type: 'text', text: value, citations: null } as Anthropic.TextBlock], 'end_turn');

const toolUse = (id: string, name: string, input: Record<string, unknown>) =>
  message([{ type: 'tool_use', id, name, input } as Anthropic.ToolUseBlock], 'tool_use');

describe('E2E: MCP do agente (F8-07)', { timeout: 120_000 }, () => {
  let local: LocalDatabase;
  let db: Db;
  let env: Env;
  const mailer = createMemoryMailer();
  const logs: LogEntry[] = [];
  const captured: unknown[] = [];
  const fake = scriptedModel();
  /** Contas com a execução do agente desligada (flag `agents.runtime`). */
  const runtimeOff = new Set<string>();
  /** Chamadas ao "sistema do cliente" no teste (fake: nenhuma rede). */
  const outbound: { url: string; headers: Headers; body: string }[] = [];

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
      agents: {
        model: fake.model,
        runtimeEnabled: (tenantId) => !runtimeOff.has(tenantId),
        calendar: null,
        fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
          const url = String(input);
          if (!url.startsWith('https://sistema.exemplo.com/')) {
            throw new Error('teste: nenhuma chamada de rede');
          }
          outbound.push({ url, headers: new Headers(init?.headers), body: String(init?.body) });
          return Response.json({ status: 'pago' });
        }) as typeof fetch,
      },
    },
  });

  let ip = 0;
  const request = (path: string, init?: RequestInit) => {
    const req = new Request(new URL(path, BASE), init);
    ip += 1;
    req.headers.set('cf-connecting-ip', `10.8.${Math.floor(ip / 250)}.${(ip % 250) + 1}`);
    return app.request(req, undefined, env);
  };

  // ---- OAuth como uma ferramenta de IA (mesmo fluxo do E2E da F5-03) ----

  async function signIn(email: string): Promise<{ cookie: string; tenantId: string }> {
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
    const link = new URL(String(mailer.outbox.findLast((m) => m.to === email)?.url));
    const clicked = await request(`${link.pathname}${link.search}`, { redirect: 'manual' });
    const cookie = clicked.headers
      .getSetCookie()
      .map((c) => c.split(';')[0])
      .find((c) => c?.includes('session_token'));
    if (!cookie) throw new Error('login sem cookie de sessão');
    const me = (await (await request('/auth/me', { headers: { Cookie: cookie } })).json()) as {
      account: { tenant_id: string };
    };
    return { cookie, tenantId: me.account.tenant_id };
  }

  async function connectClaudeCode(cookie: string, mode: 'test' | 'live'): Promise<string> {
    const metadata = (await (
      await request('/.well-known/oauth-authorization-server/auth')
    ).json()) as { registration_endpoint: string };
    const registered = await request(new URL(metadata.registration_endpoint).pathname, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        client_name: 'Claude Code',
        redirect_uris: [REDIRECT_URI],
        token_endpoint_auth_method: 'none',
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
      }),
    });
    const clientId = ((await registered.json()) as { client_id: string }).client_id;
    const verifier = `${crypto.randomUUID()}${crypto.randomUUID()}`.replaceAll('-', '');
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
    const challenge = btoa(String.fromCharCode(...new Uint8Array(digest)))
      .replaceAll('+', '-')
      .replaceAll('/', '_')
      .replace(/=+$/, '');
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
    const started = await request(`/auth/oauth2/authorize?${params}`, {
      redirect: 'manual',
      headers: { Cookie: cookie },
    });
    const page = new URL(String(started.headers.get('Location')));
    const me = (await (await request('/auth/me', { headers: { Cookie: cookie } })).json()) as {
      account: { default_project_id: string };
    };
    const authorized = await request('/dashboard/mcp/authorize', {
      method: 'POST',
      headers: { Cookie: cookie, Origin: PANEL, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        accept: true,
        project_id: me.account.default_project_id,
        mode,
        oauth_query: page.search.slice(1),
      }),
    });
    expect(authorized.status).toBe(200);
    const back = new URL(((await authorized.json()) as { redirect_url: string }).redirect_url);
    const token = await request('/auth/oauth2/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code: String(back.searchParams.get('code')),
        redirect_uri: REDIRECT_URI,
        client_id: clientId,
        code_verifier: verifier,
        resource: `${BASE}/mcp`,
      }),
    });
    expect(token.status).toBe(200);
    return ((await token.json()) as { access_token: string }).access_token;
  }

  let rpcId = 0;
  async function mcp(token: string, method: string, params: unknown = {}): Promise<Response> {
    rpcId += 1;
    return request('/mcp', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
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
    const raw = await response.text();
    const json = response.headers.get('Content-Type')?.includes('text/event-stream')
      ? raw
          .split('\n')
          .filter((line) => line.startsWith('data:'))
          .map((line) => line.slice(5).trim())
          .join('')
      : raw;
    const body = JSON.parse(json) as { result?: T };
    if (!body.result) throw new Error(`JSON-RPC sem result: ${json}`);
    return body.result;
  }

  const call = async (token: string, name: string, args: Record<string, unknown> = {}) =>
    rpcResult<ToolResult>(await mcp(token, 'tools/call', { name, arguments: args }));

  /** A tool falhou com o problem+json do catálogo. */
  function expectProblem(result: ToolResult, code: string) {
    expect(result.isError, JSON.stringify(result.structuredContent)).toBe(true);
    expect(result.structuredContent?.code).toBe(code);
    expect(typeof result.structuredContent?.request_id).toBe('string');
    return result.structuredContent as { code: string; detail: string; hint?: string };
  }

  function expectOk(result: ToolResult): Record<string, unknown> {
    expect(result.isError, JSON.stringify(result.structuredContent)).toBeFalsy();
    return result.structuredContent ?? {};
  }

  // ---- Contas pela key (D-94), para os limites por degrau ----

  interface Account {
    tenantId: string;
    projectId: string;
    test: string;
    live: string;
  }

  async function account(name: string, plan: 'api' | 'agents_1' | 'agents_3'): Promise<Account> {
    const tenantId = crypto.randomUUID();
    const projectId = await db.withTenant(tenantId, async (tx) => {
      await tx.query('INSERT INTO tenants (id, name) VALUES ($1, $2)', [tenantId, name]);
      const [project] = await tx.query<{ id: string }>(
        'INSERT INTO projects (tenant_id, name, is_default) VALUES ($1, $2, true) RETURNING id',
        [tenantId, 'Projeto padrão'],
      );
      return String(project?.id);
    });
    await createSubscription(db, tenantId, {
      plan,
      ...(plan === 'api' && { quantity: 2 }),
    });
    return {
      tenantId,
      projectId,
      test: (await createApiKey(db, tenantId, { mode: 'test' })).secret,
      live: (await createApiKey(db, tenantId, { mode: 'live' })).secret,
    };
  }

  let refs = 0;
  async function instance(owner: Account, mode: 'test' | 'live'): Promise<string> {
    refs += 1;
    const id = await db.withTenant(owner.tenantId, async (tx) => {
      const [row] = await tx.query<{ id: string }>(
        `INSERT INTO instances (tenant_id, project_id, mode, name, provider_instance_name, status)
         VALUES ($1, $2, $3, 'Recepção', $4, 'connected') RETURNING id`,
        [
          owner.tenantId,
          owner.projectId,
          mode,
          mode === 'live' ? `zp_01JZMCPAG${String(refs).padStart(16, '0')}` : null,
        ],
      );
      return String(row?.id);
    });
    return toPublicId('inst', id);
  }

  beforeAll(async () => {
    local = await startLocalDatabase();
    db = createDb({ connectionString: local.url, max: 1 });
    env = {
      DATABASE_URL: local.url,
      BETTER_AUTH_SECRET: `${crypto.randomUUID()}${crypto.randomUUID()}`,
      BETTER_AUTH_URL: BASE,
      AUTH_TRUSTED_ORIGINS: PANEL,
      TURNSTILE_SECRET_KEY: TURNSTILE_TEST_SECRET_PASS,
      // Id do modelo só por variável (D-133); o valor aqui é de teste.
      AGENT_MODEL: 'modelo-de-teste',
    } as Env;
  }, 90_000);

  afterAll(async () => {
    expect(captured).toEqual([]);
    await db?.end();
    await local?.stop();
  });

  it('Pronto quando: criado, ajustado e testado de ponta a ponta no sandbox pelo Claude Code', async () => {
    const ana = await signIn('ana.agente@exemplo.test');
    await createSubscription(db, ana.tenantId, { plan: 'agents_3' });
    const token = await connectClaudeCode(ana.cookie, 'test');

    const listed = await rpcResult<{ tools: { name: string }[] }>(await mcp(token, 'tools/list'));
    expect(listed.tools.map((t) => t.name)).toEqual([...MCP_TOOL_NAMES]);
    for (const name of MCP_AGENT_TOOL_NAMES) {
      expect(listed.tools.map((t) => t.name)).toContain(name);
    }

    // Instância de teste no sandbox, criada pelo próprio MCP.
    const inst = expectOk(await call(token, 'create_instance', { name: 'Padaria' }));
    const instanceId = String(inst.id);

    // Modelos: no Agentes 3 todos livres.
    const templates = expectOk(await call(token, 'list_agent_templates'));
    expect(templates.plan).toBe('agents_3');
    expect(
      (templates.templates as { id: string; available: boolean }[]).every((t) => t.available),
    ).toBe(true);

    // Cria pelo modelo "support": nasce desligado, com a receita do modelo.
    const created = expectOk(
      await call(token, 'create_agent', { instance_id: instanceId, template: 'support' }),
    );
    expect(created).toMatchObject({
      instance_id: instanceId,
      mode: 'test',
      template: 'support',
      status: 'draft',
      tools: ['knowledge_base', 'handoff'],
    });
    const agentId = String(created.id);

    // Ajusta instruções e ferramentas; a base ganha um documento.
    const updated = expectOk(
      await call(token, 'update_agent', {
        agent_id: agentId,
        name: 'Atendente da padaria',
        instructions: SECRET_INSTRUCTIONS,
        tools: ['knowledge_base', 'handoff', 'save_lead'],
        schedule: null,
      }),
    );
    expect(updated).toMatchObject({
      name: 'Atendente da padaria',
      instructions: SECRET_INSTRUCTIONS,
      tools: ['knowledge_base', 'handoff', 'save_lead'],
      status: 'draft',
    });
    const doc = expectOk(
      await call(token, 'add_agent_knowledge', {
        agent_id: agentId,
        title: 'Horários',
        text: KNOWLEDGE_TEXT,
      }),
    );
    expect(String(doc.id)).toMatch(/^kdoc_/);
    const docs = expectOk(await call(token, 'list_agent_knowledge', { agent_id: agentId }));
    expect(docs.data).toHaveLength(1);

    // Testa no sandbox: o modelo consulta a base, salva o lead (simulado) e responde.
    fake.script.push(
      toolUse('toolu_1', 'search_knowledge', { query: 'domingo horário' }),
      toolUse('toolu_2', 'save_lead', {
        name: 'Joana',
        email: '',
        interest: 'horário de domingo',
        notes: '',
      }),
      text(REPLY_TEXT),
    );
    const before = fake.requests.length;
    const tested = expectOk(
      await call(token, 'test_agent', {
        agent_id: agentId,
        messages: [{ from: 'contact', text: CONTACT_TEXT }],
      }),
    );
    expect(tested).toMatchObject({
      agent_id: agentId,
      mode: 'test',
      sandbox: true,
      sent: false,
      outcome: 'replied',
      content_trust: THIRD_PARTY_TRUST,
      third_party_content: { trust: THIRD_PARTY_TRUST, author: 'agent', reply: REPLY_TEXT },
      handoff: false,
      tools_offered: ['knowledge_base', 'handoff', 'save_lead'],
      tool_calls: [
        { tool: 'search_knowledge', outcome: 'ok' },
        { tool: 'save_lead', outcome: 'simulated' },
      ],
      model_calls: 3,
    });
    expect(tested.notes).toEqual([
      expect.stringContaining('draft'),
      expect.stringContaining('modo teste'),
    ]);
    // O pedido ao modelo é o da execução: modelo por variável, instruções, conversa e a base
    // marcada como dado.
    const sent = fake.requests.slice(before);
    expect(sent).toHaveLength(3);
    expect(sent[0]?.model).toBe('modelo-de-teste');
    expect(JSON.stringify(sent[0]?.system)).toContain(SECRET_INSTRUCTIONS);
    expect(sent[0]?.messages).toEqual([{ role: 'user', content: CONTACT_TEXT }]);
    expect(sent[0]?.tools?.map((t) => (t as Anthropic.Tool).name)).toEqual([
      'search_knowledge',
      'save_lead',
      'handoff',
    ]);
    expect(JSON.stringify(sent[1]?.messages)).toContain(
      '<dados origem=\\"base_de_conhecimento\\">',
    );
    expect(JSON.stringify(sent[1]?.messages)).toContain('Domingo só até meio-dia');

    // Nada saiu do sandbox: nenhum lead gravado, nenhum cliente contado, nenhuma conversa nova.
    // Os tokens do teste contam no uso do mês.
    const [state] = await db.withTenant(ana.tenantId, (tx) =>
      tx.query<{ leads: number; served: number; clients: number; calls: number; runs: number }>(
        `SELECT (SELECT count(*)::int FROM agent_leads WHERE tenant_id = $1) AS leads,
                (SELECT count(*)::int FROM agent_clients_served WHERE tenant_id = $1) AS served,
                (SELECT COALESCE(sum(clients_served), 0)::int FROM agent_usage_monthly
                  WHERE tenant_id = $1) AS clients,
                (SELECT COALESCE(sum(model_calls), 0)::int FROM agent_usage_monthly
                  WHERE tenant_id = $1) AS calls,
                (SELECT count(*)::int FROM agent_runs WHERE tenant_id = $1) AS runs`,
        [ana.tenantId],
      ),
    );
    expect(state).toEqual({ leads: 0, served: 0, clients: 0, calls: 3, runs: 0 });

    // Transbordo no teste: simulado, e o resultado diz.
    fake.script.push(
      toolUse('toolu_3', 'handoff', { reason: 'quer falar com alguém' }),
      text('Vou chamar uma pessoa da equipe para continuar.'),
    );
    const handoff = expectOk(
      await call(token, 'test_agent', {
        agent_id: agentId,
        messages: [
          { from: 'contact', text: 'Oi' },
          { from: 'agent', text: 'Oi! Como posso ajudar?' },
          { from: 'contact', text: 'Quero falar com uma pessoa.' },
        ],
      }),
    );
    expect(handoff).toMatchObject({ outcome: 'handoff', handoff: true, sent: false });

    // Gatilho, como o POST /v1/agents/{id}/start: o agente escreve primeiro.
    fake.script.push(text('Oi! Seu pedido saiu para entrega.'));
    const triggered = expectOk(
      await call(token, 'test_agent', { agent_id: agentId, trigger: 'O pedido 42 saiu.' }),
    );
    expect(triggered.third_party_content).toMatchObject({
      reply: 'Oi! Seu pedido saiu para entrega.',
    });
    expect(JSON.stringify(fake.requests.at(-1)?.messages)).toContain('Gatilho do sistema');

    // Liga (no modo teste, sem confirmação) e vê o uso: o teste não contou cliente.
    const enabled = expectOk(
      await call(token, 'set_agent_enabled', { agent_id: agentId, enabled: true }),
    );
    expect(enabled.status).toBe('enabled');
    const usage = expectOk(await call(token, 'get_agent_usage'));
    expect(usage).toMatchObject({
      plan: { id: 'agents_3' },
      usage: { served: 0, included: 3000, state: 'ok' },
    });
    const again = expectOk(await call(token, 'get_agent', { agent_id: agentId }));
    expect(again.status).toBe('enabled');

    // Nada do texto do cliente, da base ou da conversa foi para log (D-40).
    const logged = JSON.stringify(logs);
    for (const secret of [SECRET_INSTRUCTIONS, KNOWLEDGE_TEXT, CONTACT_TEXT, REPLY_TEXT, 'Joana']) {
      expect(logged).not.toContain(secret);
    }
    expect(SANDBOX_TEST_CHAT_ID).toMatch(/^chat_[A-Za-z0-9]{22}$/);
  });

  it('erros do teste: conversa inválida, flag desligada e modelo fora, no padrão problem+json', async () => {
    const owner = await account('Conta erros', 'agents_1');
    const inst = await instance(owner, 'test');
    const agentId = String(
      expectOk(await call(owner.test, 'create_agent', { instance_id: inst, template: 'blank' })).id,
    );
    // Sem conversa nem gatilho; última mensagem do agente.
    expectProblem(await call(owner.test, 'test_agent', { agent_id: agentId }), 'validation_failed');
    expectProblem(
      await call(owner.test, 'test_agent', {
        agent_id: agentId,
        messages: [{ from: 'agent', text: 'Oi' }],
      }),
      'validation_failed',
    );
    // Modelo fora: 503 do catálogo, e os tokens gastos até ali contam.
    fake.script.length = 0;
    const down = expectProblem(
      await call(owner.test, 'test_agent', {
        agent_id: agentId,
        messages: [{ from: 'contact', text: 'Oi' }],
      }),
      'provider_unavailable',
    );
    expect(down.detail).toContain('não respondeu');
    // Flag `agents.runtime` desligada para a conta: o teste não chama o modelo.
    runtimeOff.add(owner.tenantId);
    const calls = fake.requests.length;
    expectProblem(
      await call(owner.test, 'test_agent', {
        agent_id: agentId,
        messages: [{ from: 'contact', text: 'Oi' }],
      }),
      'provider_unavailable',
    );
    expect(fake.requests.length).toBe(calls);
    runtimeOff.delete(owner.tenantId);
    // Agente que não existe: 404.
    expectProblem(
      await call(owner.test, 'get_agent', { agent_id: toPublicId('agt', crypto.randomUUID()) }),
      'not_found',
    );
  });

  it('simulado de verdade: sistema do cliente marcado como teste; lead, etiquetas e transbordo não gravam nem enviam', async () => {
    const owner = await account('Conta simulação', 'agents_3');
    const inst = await instance(owner, 'test');
    const agentId = String(
      expectOk(
        await call(owner.test, 'create_agent', {
          instance_id: inst,
          template: 'blank',
          instructions: SECRET_INSTRUCTIONS,
          tools: ['customer_api', 'labels', 'save_lead', 'handoff'],
        }),
      ).id,
    );
    const agentUuid = fromPublicId('agt', agentId);
    await db.withTenant(owner.tenantId, async (tx) => {
      await tx.query(
        `INSERT INTO agent_integrations (tenant_id, agent_id, kind, config) VALUES
           ($1, $2, 'customer_api', $3::text::jsonb), ($1, $2, 'labels', $4::text::jsonb)`,
        [
          owner.tenantId,
          agentUuid,
          JSON.stringify({
            url: 'https://sistema.exemplo.com/consulta',
            description: 'Situação do boleto',
            response_schema: { type: 'object' },
          }),
          JSON.stringify({ labels: ['quente', 'boleto'] }),
        ],
      );
    });

    // Tudo de uma vez (chamadas em paralelo), depois a resposta.
    fake.script.push(
      message(
        [
          {
            type: 'tool_use',
            id: 'toolu_s1',
            name: 'call_customer_system',
            input: { query: 'boleto' },
          },
          { type: 'tool_use', id: 'toolu_s2', name: 'set_labels', input: { add: ['quente'] } },
          {
            type: 'tool_use',
            id: 'toolu_s3',
            name: 'save_lead',
            input: { name: 'Joana', email: 'joana@exemplo.test', interest: 'boleto', notes: '' },
          },
          { type: 'tool_use', id: 'toolu_s4', name: 'handoff', input: { reason: 'pediu pessoa' } },
        ] as Anthropic.ToolUseBlock[],
        'tool_use',
      ),
      text('Seu boleto está pago! Vou chamar uma pessoa da equipe.'),
    );
    const before = outbound.length;
    const result = await call(owner.test, 'test_agent', {
      agent_id: agentId,
      messages: [{ from: 'contact', text: CONTACT_TEXT }],
    });
    // O aviso de conteúdo de terceiro vem antes do resultado, como na leitura (F5-04).
    expect(result.content[0]?.text).toBe(THIRD_PARTY_NOTICE);
    const tested = expectOk(result);
    expect(tested).toMatchObject({
      outcome: 'handoff',
      sent: false,
      handoff: true,
      third_party_content: {
        trust: THIRD_PARTY_TRUST,
        reply: 'Seu boleto está pago! Vou chamar uma pessoa da equipe.',
      },
      tool_calls: [
        { tool: 'call_customer_system', outcome: 'ok' },
        { tool: 'set_labels', outcome: 'simulated' },
        { tool: 'save_lead', outcome: 'simulated' },
        { tool: 'handoff', outcome: 'ok' },
      ],
    });
    expect(tested.notes).toEqual(
      expect.arrayContaining([expect.stringContaining(`${SANDBOX_TEST_HEADER}: 1`)]),
    );

    // O sistema do cliente recebeu a chamada real, marcada como teste e sem telefone.
    expect(outbound.slice(before)).toHaveLength(1);
    const hit = outbound.at(-1);
    expect(hit?.headers.get(SANDBOX_TEST_HEADER)).toBe('1');
    expect(JSON.parse(hit?.body ?? '{}')).toMatchObject({
      chat_id: SANDBOX_TEST_CHAT_ID,
      phone: null,
      query: 'boleto',
    });

    // Nada gravado nem enviado: sem lead, sem etiqueta, sem transbordo, sem mensagem, sem execução.
    const [state] = await db.withTenant(owner.tenantId, (tx) =>
      tx.query<Record<string, number>>(
        `SELECT (SELECT count(*)::int FROM agent_leads WHERE tenant_id = $1) AS leads,
                (SELECT count(*)::int FROM agent_conversations WHERE tenant_id = $1) AS conversations,
                (SELECT count(*)::int FROM agent_runs WHERE tenant_id = $1) AS runs,
                (SELECT count(*)::int FROM agent_clients_served WHERE tenant_id = $1) AS served,
                (SELECT count(*)::int FROM inbox_messages WHERE tenant_id = $1) AS messages`,
        [owner.tenantId],
      ),
    );
    expect(state).toEqual({ leads: 0, conversations: 0, runs: 0, served: 0, messages: 0 });
    expect(JSON.stringify(logs)).not.toContain('Joana');
  });

  it(`teto de custo: ${SANDBOX_TESTS_PER_MONTH} testes por mês por conta, contados no uso do mês`, async () => {
    const owner = await account('Conta teto', 'agents_1');
    const inst = await instance(owner, 'test');
    const agentId = String(
      expectOk(await call(owner.test, 'create_agent', { instance_id: inst, template: 'blank' })).id,
    );
    // Um teste conta 1.
    fake.script.push(text('Oi!'));
    expectOk(
      await call(owner.test, 'test_agent', {
        agent_id: agentId,
        messages: [{ from: 'contact', text: 'Oi' }],
      }),
    );
    const tests = async () =>
      (
        await db.withTenant(owner.tenantId, (tx) =>
          tx.query<{ n: number }>(
            'SELECT COALESCE(sum(sandbox_tests), 0)::int AS n FROM agent_usage_monthly WHERE tenant_id = $1',
            [owner.tenantId],
          ),
        )
      )[0]?.n;
    expect(await tests()).toBe(1);
    // Chega ao teto: o próximo cabe; o seguinte volta 429 sem chamar o modelo.
    await db.withTenant(owner.tenantId, (tx) =>
      tx.query('UPDATE agent_usage_monthly SET sandbox_tests = $2 WHERE tenant_id = $1', [
        owner.tenantId,
        SANDBOX_TESTS_PER_MONTH - 1,
      ]),
    );
    fake.script.push(text('Oi de novo!'));
    expectOk(
      await call(owner.test, 'test_agent', {
        agent_id: agentId,
        messages: [{ from: 'contact', text: 'Oi' }],
      }),
    );
    const calls = fake.requests.length;
    const over = expectProblem(
      await call(owner.test, 'test_agent', {
        agent_id: agentId,
        messages: [{ from: 'contact', text: 'Oi' }],
      }),
      'rate_limited',
    );
    expect(over.detail).toContain(String(SANDBOX_TESTS_PER_MONTH));
    expect(fake.requests.length).toBe(calls);
    expect(await tests()).toBe(SANDBOX_TESTS_PER_MONTH);
  });

  describe('limites por degrau pelo MCP (D-135)', () => {
    it('plano API: nada de agente (402 com o caminho do upgrade); o uso mostra sem franquia', async () => {
      const owner = await account('Conta API', 'api');
      const inst = await instance(owner, 'test');
      const problem = expectProblem(
        await call(owner.test, 'create_agent', { instance_id: inst, template: 'support' }),
        'plan_upgrade_required',
      );
      expect(problem.detail).toContain('plano API');
      expect(problem.hint).toContain('Agentes');
      const templates = expectOk(await call(owner.test, 'list_agent_templates'));
      expect((templates.templates as { available: boolean }[]).every((t) => !t.available)).toBe(
        true,
      );
      const usage = expectOk(await call(owner.test, 'get_agent_usage'));
      expect(usage).toMatchObject({ plan: { id: 'api' }, usage: null });
      const listed = expectOk(await call(owner.test, 'list_agents'));
      expect(listed.data).toEqual([]);
    });

    it('Agentes 1: um agente por número, sem roteamento e sem as ferramentas do Agentes 3', async () => {
      const owner = await account('Conta A1', 'agents_1');
      const inst = await instance(owner, 'test');

      const templates = expectOk(await call(owner.test, 'list_agent_templates'));
      const byId = Object.fromEntries(
        (templates.templates as { id: string; available: boolean; hint?: string }[]).map((t) => [
          t.id,
          t,
        ]),
      );
      expect(byId.support?.available).toBe(true);
      expect(byId.scheduling?.available).toBe(false);
      expect(byId.scheduling?.hint).toContain('Agentes 3');
      const tools = Object.fromEntries(
        (templates.tools as { id: string; available: boolean }[]).map((t) => [t.id, t.available]),
      );
      expect(tools).toMatchObject({ knowledge_base: true, handoff: true, save_lead: false });

      expectProblem(
        await call(owner.test, 'create_agent', { instance_id: inst, template: 'scheduling' }),
        'plan_upgrade_required',
      );
      expectProblem(
        await call(owner.test, 'create_agent', {
          instance_id: inst,
          template: 'blank',
          tools: ['save_lead'],
        }),
        'plan_upgrade_required',
      );
      expectProblem(
        await call(owner.test, 'create_agent', {
          instance_id: inst,
          template: 'support',
          routing: { by: 'topic', topics: ['vendas'], fallback: false },
        }),
        'plan_upgrade_required',
      );
      const first = expectOk(
        await call(owner.test, 'create_agent', { instance_id: inst, template: 'support' }),
      );
      const second = expectProblem(
        await call(owner.test, 'create_agent', { instance_id: inst, template: 'blank' }),
        'plan_upgrade_required',
      );
      expect(second.detail).toContain('um agente por número');
      // Ajustar para uma ferramenta do Agentes 3: 402 também; a validação do corpo é a da API.
      expectProblem(
        await call(owner.test, 'update_agent', {
          agent_id: String(first.id),
          tools: ['labels'],
        }),
        'plan_upgrade_required',
      );
      expectProblem(
        await call(owner.test, 'update_agent', {
          agent_id: String(first.id),
          schedule: { windows: [{ days: ['mon'], start: '19:00', end: '08:00' }] },
        }),
        'validation_failed',
      );
      // O teste oferece ao modelo só o que o plano libera e está pronto (base vazia: nada).
      fake.script.push(text('Oi!'));
      const tested = expectOk(
        await call(owner.test, 'test_agent', {
          agent_id: String(first.id),
          messages: [{ from: 'contact', text: 'Oi' }],
        }),
      );
      expect(tested.tools_offered).toEqual(['handoff']);
      expect(tested.notes).toEqual(
        expect.arrayContaining([expect.stringContaining('base de conhecimento está vazia')]),
      );
    });

    it('produção: ligar pede confirm (descrição e servidor); desligar não', async () => {
      const owner = await account('Conta produção', 'agents_1');
      const inst = await instance(owner, 'live');
      const agent = expectOk(
        await call(owner.live, 'create_agent', { instance_id: inst, template: 'support' }),
      );
      const agentId = String(agent.id);

      const listed = await rpcResult<{ tools: { name: string; description: string }[] }>(
        await mcp(owner.live, 'tools/list'),
      );
      const description = listed.tools.find((t) => t.name === 'set_agent_enabled')?.description;
      expect(description).toContain('contatos REAIS');
      expect(description).toContain('confirm: true');

      const refused = expectProblem(
        await call(owner.live, 'set_agent_enabled', { agent_id: agentId, enabled: true }),
        'validation_failed',
      );
      expect(refused.hint).toContain('confirm: true');
      expect(expectOk(await call(owner.live, 'get_agent', { agent_id: agentId })).status).toBe(
        'draft',
      );

      const on = expectOk(
        await call(owner.live, 'set_agent_enabled', {
          agent_id: agentId,
          enabled: true,
          confirm: true,
        }),
      );
      expect(on.status).toBe('enabled');
      const off = expectOk(
        await call(owner.live, 'set_agent_enabled', { agent_id: agentId, enabled: false }),
      );
      expect(off.status).toBe('disabled');

      // O agente de produção não aparece pela credencial de teste (outro modo).
      expectProblem(await call(owner.test, 'get_agent', { agent_id: agentId }), 'not_found');
    });

    it('o tenant B não vê nem testa o agente do tenant A', async () => {
      const a = await account('Conta A', 'agents_3');
      const b = await account('Conta B', 'agents_3');
      const inst = await instance(a, 'test');
      const agentId = String(
        expectOk(await call(a.test, 'create_agent', { instance_id: inst, template: 'support' })).id,
      );
      const calls = fake.requests.length;
      for (const [tool, args] of [
        ['get_agent', { agent_id: agentId }],
        ['update_agent', { agent_id: agentId, name: 'Invasor' }],
        ['set_agent_enabled', { agent_id: agentId, enabled: true }],
        ['list_agent_knowledge', { agent_id: agentId }],
        ['add_agent_knowledge', { agent_id: agentId, title: 'x', text: 'y' }],
        ['test_agent', { agent_id: agentId, messages: [{ from: 'contact', text: 'Oi' }] }],
        ['delete_agent', { agent_id: agentId }],
      ] as const) {
        expectProblem(await call(b.test, tool, args), 'not_found');
      }
      // Instância de outra conta também não serve para criar.
      expectProblem(
        await call(b.test, 'create_agent', { instance_id: inst, template: 'support' }),
        'not_found',
      );
      expect(fake.requests.length).toBe(calls);
      expect(expectOk(await call(b.test, 'list_agents')).data).toEqual([]);
      // O de A segue lá, intacto; e A exclui o próprio agente.
      expect(expectOk(await call(a.test, 'get_agent', { agent_id: agentId })).name).toBe(
        'Atendimento e dúvidas',
      );
      expect(expectOk(await call(a.test, 'delete_agent', { agent_id: agentId }))).toMatchObject({
        deleted: true,
      });
      expect(fromPublicId('agt', agentId)).toBeTruthy();
    });
  });
});
