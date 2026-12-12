// "Pronto quando" da F8-03: contrato na OpenAPI; limites por degrau (API sem agente → 402 com
// hint de upgrade; Agentes 1 com um agente por número e sem roteamento; Agentes 3 com roteamento),
// tenant B não vê A e desligamento no downgrade para API com a configuração guardada (D-137).
// App inteiro (Hono) contra o Postgres local (PGlite) na role da aplicação (RLS valendo). Toda
// resposta é validada contra a OpenAPI.
import { changePlan, createDb, createSubscription, type Db } from '@zapet/db';
import { getPlan } from '@zapet/pricing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { type LocalDatabase, startLocalDatabase } from '../auth/testing/harness.js';
import type { Env } from '../env.js';
import { fromPublicId, toPublicId } from '../ids.js';
import { createApiKey } from '../keys/store.js';
import { schema } from '../test/openapi.js';

const BASE = 'http://localhost:8787';

interface AgentBody {
  id: string;
  project_id: string;
  mode: 'live' | 'test';
  instance_id: string | null;
  name: string;
  template: string;
  instructions: string;
  schedule: unknown;
  tools: string[];
  routing: { by: string; fallback: boolean; topics?: string[] } | null;
  status: 'draft' | 'enabled' | 'disabled' | 'kept';
  created_at: string;
  updated_at: string;
}

interface Account {
  tenantId: string;
  projectId: string;
  live: string;
  test: string;
}

const SCHEDULE = {
  timezone: 'America/Sao_Paulo',
  windows: [
    { days: ['mon', 'tue', 'wed', 'thu', 'fri'], start: '08:00', end: '19:00' },
    { days: ['sat'], start: '08:00', end: '12:00' },
  ],
};

describe('agentes: /v1/agents e limites do degrau (F8-03)', { timeout: 60_000 }, () => {
  let local: LocalDatabase;
  let db: Db;
  let env: Env;
  const app = createApp({
    reporter: { bindRequest: () => {}, capture: () => {} },
    logger: () => {},
  });
  let refCounter = 0;

  const validateAgent = schema('Agent');
  const validateList = schema('AgentList');
  const validateProblem = schema('Problem');

  function request(key: string, path: string, init: RequestInit = {}) {
    const headers = new Headers(init.headers);
    headers.set('Authorization', `Bearer ${key}`);
    if (init.body !== undefined) headers.set('Content-Type', 'application/json');
    return app.request(new Request(new URL(path, BASE), { ...init, headers }), undefined, env);
  }

  const post = (key: string, body: unknown) =>
    request(key, '/v1/agents', { method: 'POST', body: JSON.stringify(body) });
  const patch = (key: string, id: string, body: unknown) =>
    request(key, `/v1/agents/${id}`, { method: 'PATCH', body: JSON.stringify(body) });

  async function expectAgent(res: Response, status: number): Promise<AgentBody> {
    const body = (await res.json()) as AgentBody;
    expect(res.status, JSON.stringify(body)).toBe(status);
    expect(validateAgent(body), JSON.stringify(validateAgent.errors)).toBe(true);
    return body;
  }

  async function expectProblem(res: Response, status: number, code: string) {
    const body = (await res.json()) as { code: string; detail: string; hint?: string };
    expect(res.status, JSON.stringify(body)).toBe(status);
    expect(res.headers.get('Content-Type')).toContain('application/problem+json');
    expect(validateProblem(body), JSON.stringify(validateProblem.errors)).toBe(true);
    expect(body.code).toBe(code);
    return body;
  }

  async function account(name: string): Promise<Account> {
    const tenantId = crypto.randomUUID();
    const projectId = await db.withTenant(tenantId, async (tx) => {
      await tx.query('INSERT INTO tenants (id, name) VALUES ($1, $2)', [tenantId, name]);
      const [project] = await tx.query<{ id: string }>(
        'INSERT INTO projects (tenant_id, name, is_default) VALUES ($1, $2, true) RETURNING id',
        [tenantId, 'Projeto padrão'],
      );
      return String(project?.id);
    });
    const live = (await createApiKey(db, tenantId, { mode: 'live' })).secret;
    const test = (await createApiKey(db, tenantId, { mode: 'test' })).secret;
    return { tenantId, projectId, live, test };
  }

  async function instance(owner: Account, mode: 'live' | 'test' = 'live'): Promise<string> {
    refCounter += 1;
    const ref = mode === 'live' ? `zp_01JZAGENT${String(refCounter).padStart(16, '0')}` : null;
    const id = await db.withTenant(owner.tenantId, async (tx) => {
      const [row] = await tx.query<{ id: string }>(
        `INSERT INTO instances (tenant_id, project_id, mode, name, provider_instance_name, status)
         VALUES ($1, $2, $3, 'Recepção', $4, 'connected') RETURNING id`,
        [owner.tenantId, owner.projectId, mode, ref],
      );
      return String(row?.id);
    });
    return toPublicId('inst', id);
  }

  beforeAll(async () => {
    local = await startLocalDatabase();
    db = createDb({ connectionString: local.url, max: 1 });
    env = { DATABASE_URL: local.url } as Env;
  }, 60_000);

  afterAll(async () => {
    await db?.end();
    await local?.stop();
  });

  describe('plano API (sem agente)', () => {
    it('criar agente responde 402 plan_upgrade_required com o caminho do upgrade', async () => {
      const owner = await account('Conta API');
      await createSubscription(db, owner.tenantId, { plan: 'api', quantity: 2 });
      const inst = await instance(owner);
      const problem = await expectProblem(
        await post(owner.live, { instance_id: inst, template: 'support' }),
        402,
        'plan_upgrade_required',
      );
      expect(problem.detail).toBe('O plano API não tem agente de IA.');
      const entry = getPlan('agents_1');
      expect(problem.hint).toContain('plano Agentes');
      expect(problem.hint).toContain(`R$ ${entry.monthlyCents / 100}/mês`);
      // Nem no sandbox: o agente é o motivo para subir de degrau (D-135).
      const testInst = await instance(owner, 'test');
      await expectProblem(
        await post(owner.test, { instance_id: testInst, template: 'support' }),
        402,
        'plan_upgrade_required',
      );
      // Ler funciona: a lista vem vazia.
      const list = await request(owner.live, '/v1/agents');
      const body = await list.json();
      expect(list.status).toBe(200);
      expect(validateList(body), JSON.stringify(validateList.errors)).toBe(true);
      expect(body).toEqual({ data: [], has_more: false });
    });

    it('sem assinatura também responde 402', async () => {
      const owner = await account('Conta sem plano');
      const inst = await instance(owner, 'test');
      const problem = await expectProblem(
        await post(owner.test, { instance_id: inst, template: 'blank' }),
        402,
        'plan_upgrade_required',
      );
      expect(problem.hint).toContain('plano Agentes');
    });
  });

  describe('Agentes 1', () => {
    let owner: Account;
    let inst: string;

    beforeAll(async () => {
      owner = await account('Conta Agentes 1');
      await createSubscription(db, owner.tenantId, { plan: 'agents_1' });
      inst = await instance(owner);
    });

    it('cria pelo modelo, desligado, com as ferramentas do modelo', async () => {
      const agent = await expectAgent(
        await post(owner.live, { instance_id: inst, template: 'support' }),
        201,
      );
      expect(agent.id).toMatch(/^agt_/);
      expect(agent).toMatchObject({
        instance_id: inst,
        mode: 'live',
        template: 'support',
        name: 'Atendimento e dúvidas',
        tools: ['knowledge_base', 'handoff'],
        schedule: null,
        routing: null,
        status: 'draft',
      });
      expect(agent.instructions.length).toBeGreaterThan(0);
      expect(agent.project_id).toBe(toPublicId('proj', owner.projectId));
    });

    it('só 1 agente por número: o segundo no mesmo número responde 402', async () => {
      const problem = await expectProblem(
        await post(owner.live, { instance_id: inst, template: 'blank', name: 'Vendas' }),
        402,
        'plan_upgrade_required',
      );
      expect(problem.hint).toContain('Agentes 3');
      // Em outro número, cabe.
      const other = await instance(owner);
      await expectAgent(await post(owner.live, { instance_id: other, template: 'blank' }), 201);
    });

    it('roteamento, ferramentas de integração e modelos que dependem delas respondem 402', async () => {
      const fresh = await instance(owner);
      const routing = await expectProblem(
        await post(owner.live, {
          instance_id: fresh,
          template: 'support',
          schedule: SCHEDULE,
          routing: { by: 'schedule', fallback: false },
        }),
        402,
        'plan_upgrade_required',
      );
      expect(routing.hint).toContain('Agentes 3');
      const tool = await expectProblem(
        await post(owner.live, { instance_id: fresh, template: 'support', tools: ['labels'] }),
        402,
        'plan_upgrade_required',
      );
      expect(tool.detail).toContain('etiquetas');
      await expectProblem(
        await post(owner.live, { instance_id: fresh, template: 'scheduling' }),
        402,
        'plan_upgrade_required',
      );
      // Horário (sem dividir o número) é de todo plano Agentes.
      const ok = await expectAgent(
        await post(owner.live, { instance_id: fresh, template: 'support', schedule: SCHEDULE }),
        201,
      );
      expect(ok.schedule).toEqual(SCHEDULE);
      // E mover um agente para um número que já tem agente também esbarra no limite.
      await expectProblem(
        await patch(owner.live, ok.id, { instance_id: inst }),
        402,
        'plan_upgrade_required',
      );
    });

    it('liga, desliga e exige instruções para ligar', async () => {
      const fresh = await instance(owner);
      const blank = await expectAgent(
        await post(owner.live, { instance_id: fresh, template: 'blank' }),
        201,
      );
      expect(blank.tools).toEqual([]);
      await expectProblem(
        await patch(owner.live, blank.id, { enabled: true }),
        422,
        'validation_failed',
      );
      const on = await expectAgent(
        await patch(owner.live, blank.id, {
          instructions: 'Responda dúvidas sobre horários.',
          tools: ['knowledge_base'],
          enabled: true,
        }),
        200,
      );
      expect(on.status).toBe('enabled');
      expect(on.tools).toEqual(['knowledge_base']);
      const off = await expectAgent(await patch(owner.live, blank.id, { enabled: false }), 200);
      expect(off.status).toBe('disabled');
      const read = await expectAgent(await request(owner.live, `/v1/agents/${blank.id}`), 200);
      expect(read.instructions).toBe('Responda dúvidas sobre horários.');
    });

    it('valida o corpo em problem+json', async () => {
      await expectProblem(
        await post(owner.live, { template: 'support' }),
        422,
        'validation_failed',
      );
      await expectProblem(
        await post(owner.live, { instance_id: inst, template: 'nada' }),
        422,
        'validation_failed',
      );
      await expectProblem(
        await post(owner.live, { instance_id: inst, template: 'support', extra: 1 }),
        422,
        'validation_failed',
      );
      await expectProblem(
        await post(owner.live, {
          instance_id: inst,
          template: 'support',
          schedule: {
            timezone: 'America/Sao_Paulo',
            windows: [{ days: ['mon'], start: '19:00', end: '08:00' }],
          },
        }),
        422,
        'validation_failed',
      );
      await expectProblem(await patch(owner.live, 'agt_x', {}), 422, 'validation_failed');
    });

    it('modo: a key de teste não vê o agente de produção e não usa instância de produção', async () => {
      const list = await request(owner.test, '/v1/agents');
      expect(((await list.json()) as { data: unknown[] }).data).toEqual([]);
      const live = (await (await request(owner.live, '/v1/agents')).json()) as {
        data: AgentBody[];
      };
      const first = live.data[0] as AgentBody;
      await expectProblem(await request(owner.test, `/v1/agents/${first.id}`), 404, 'not_found');
      await expectProblem(
        await post(owner.test, { instance_id: inst, template: 'support' }),
        409,
        'instance_mode_mismatch',
      );
    });
  });

  describe('Agentes 3: vários agentes por número', () => {
    it('divide o número por horário, com um agente para o resto', async () => {
      const owner = await account('Conta Agentes 3');
      await createSubscription(db, owner.tenantId, { plan: 'agents_3' });
      const inst = await instance(owner);
      const recepcao = await expectAgent(
        await post(owner.live, {
          instance_id: inst,
          template: 'scheduling',
          name: 'Recepção',
          schedule: SCHEDULE,
          routing: { by: 'schedule', fallback: false },
        }),
        201,
      );
      expect(recepcao.tools).toEqual(['google_calendar', 'knowledge_base', 'handoff']);
      const fora = await expectAgent(
        await post(owner.live, {
          instance_id: inst,
          template: 'support',
          name: 'Fora do horário',
          routing: { by: 'schedule', fallback: true },
        }),
        201,
      );
      expect(fora.routing).toEqual({ by: 'schedule', fallback: true });
      // Outro jeito de dividir no mesmo número, ou um segundo "resto": 422.
      await expectProblem(
        await post(owner.live, {
          instance_id: inst,
          template: 'support',
          routing: { by: 'topic', topics: ['vendas'], fallback: false },
        }),
        422,
        'validation_failed',
      );
      await expectProblem(
        await post(owner.live, {
          instance_id: inst,
          template: 'support',
          routing: { by: 'schedule', fallback: true },
        }),
        422,
        'validation_failed',
      );
      // Por horário, quem não é o resto precisa de horário.
      await expectProblem(
        await post(owner.live, {
          instance_id: inst,
          template: 'support',
          routing: { by: 'schedule', fallback: false },
        }),
        422,
        'validation_failed',
      );
      const filtered = await request(owner.live, `/v1/agents?instance_id=${inst}&limit=1`);
      const page = (await filtered.json()) as { data: AgentBody[]; has_more: boolean };
      expect(validateList(page), JSON.stringify(validateList.errors)).toBe(true);
      expect(page.data.map((a) => a.id)).toEqual([fora.id]);
      expect(page.has_more).toBe(true);
      const next = (await (
        await request(owner.live, `/v1/agents?instance_id=${inst}&starting_after=${fora.id}`)
      ).json()) as { data: AgentBody[]; has_more: boolean };
      expect(next.data.map((a) => a.id)).toEqual([recepcao.id]);
      expect(next.has_more).toBe(false);
    });
  });

  describe('tenant B não vê A', () => {
    it('nem pela API nem pelo banco (RLS)', async () => {
      const a = await account('Conta A');
      const b = await account('Conta B');
      await createSubscription(db, a.tenantId, { plan: 'agents_3' });
      await createSubscription(db, b.tenantId, { plan: 'agents_3' });
      const instA = await instance(a);
      const agentA = await expectAgent(
        await post(a.live, { instance_id: instA, template: 'support' }),
        201,
      );

      await expectProblem(await request(b.live, `/v1/agents/${agentA.id}`), 404, 'not_found');
      await expectProblem(await patch(b.live, agentA.id, { name: 'Invasor' }), 404, 'not_found');
      await expectProblem(
        await request(b.live, `/v1/agents/${agentA.id}`, { method: 'DELETE' }),
        404,
        'not_found',
      );
      await expectProblem(
        await post(b.live, { instance_id: instA, template: 'support' }),
        404,
        'not_found',
      );
      const listB = (await (await request(b.live, `/v1/agents?instance_id=${instA}`)).json()) as {
        data: unknown[];
      };
      expect(listB.data).toEqual([]);

      // A segunda barreira: no banco, a sessão do tenant B não enxerga a linha de A.
      const uuid = fromPublicId('agt', agentA.id);
      const rows = await db.withTenant(b.tenantId, (tx) =>
        tx.query('SELECT id FROM agents WHERE id = $1', [uuid]),
      );
      expect(rows).toEqual([]);
      // E A continua lá, sem mudança.
      const still = await expectAgent(await request(a.live, `/v1/agents/${agentA.id}`), 200);
      expect(still.name).toBe(agentA.name);
    });
  });

  describe('downgrade para API (D-137)', () => {
    it('desliga os agentes, guarda a configuração e devolve desligados no upgrade', async () => {
      const owner = await account('Conta que desce');
      await createSubscription(db, owner.tenantId, { plan: 'agents_3' });
      const inst = await instance(owner);
      const created = await expectAgent(
        await post(owner.live, {
          instance_id: inst,
          template: 'scheduling',
          name: 'Recepção',
          instructions: 'Atenda a recepção da clínica.',
          schedule: SCHEDULE,
          routing: { by: 'schedule', fallback: false },
        }),
        201,
      );
      const recepcao = await expectAgent(
        await patch(owner.live, created.id, { enabled: true }),
        200,
      );
      const fora = await expectAgent(
        await post(owner.live, {
          instance_id: inst,
          template: 'support',
          name: 'Fora do horário',
          routing: { by: 'schedule', fallback: true },
        }),
        201,
      );
      await expectAgent(await patch(owner.live, fora.id, { enabled: true }), 200);

      const down = await changePlan(db, owner.tenantId, { plan: 'api', quantity: 1 });
      expect(down?.state.plan).toBe('api');
      expect(down?.agents).toEqual({ kept: 2, restored: 0 });

      const kept = await expectAgent(await request(owner.live, `/v1/agents/${recepcao.id}`), 200);
      expect(kept.status).toBe('kept');
      // A configuração fica inteira.
      expect(kept).toMatchObject({
        name: 'Recepção',
        instructions: 'Atenda a recepção da clínica.',
        schedule: SCHEDULE,
        tools: recepcao.tools,
        routing: { by: 'schedule', fallback: false },
        instance_id: inst,
      });
      // No API, ligar de novo (ou mexer) responde 402; excluir continua possível.
      const problem = await expectProblem(
        await patch(owner.live, recepcao.id, { enabled: true }),
        402,
        'plan_upgrade_required',
      );
      expect(problem.hint).toContain('guardados');
      const list = (await (await request(owner.live, '/v1/agents')).json()) as {
        data: AgentBody[];
      };
      expect(list.data.map((a) => a.status)).toEqual(['kept', 'kept']);

      // Subiu para o Agentes 1: volta um por número, desligado; o outro segue guardado.
      const up = await changePlan(db, owner.tenantId, { plan: 'agents_1' });
      expect(up?.agents).toEqual({ kept: 0, restored: 1 });
      const after = (await (await request(owner.live, '/v1/agents')).json()) as {
        data: AgentBody[];
      };
      const byId = new Map(after.data.map((a) => [a.id, a.status]));
      expect(byId.get(recepcao.id)).toBe('disabled');
      expect(byId.get(fora.id)).toBe('kept');
      // Ligar o guardado no Agentes 1 esbarra no limite do número.
      await expectProblem(
        await patch(owner.live, fora.id, { enabled: true }),
        402,
        'plan_upgrade_required',
      );
      // A Recepção veio do Agentes 3 com Google Agenda e roteamento: ligar no Agentes 1 confere o
      // plano de agora e pede para tirar o que ele não libera.
      await expectProblem(
        await patch(owner.live, recepcao.id, { enabled: true }),
        402,
        'plan_upgrade_required',
      );
      const on = await expectAgent(
        await patch(owner.live, recepcao.id, {
          enabled: true,
          tools: ['knowledge_base', 'handoff'],
          routing: null,
        }),
        200,
      );
      expect(on.status).toBe('enabled');

      // De volta ao Agentes 3: o guardado volta desligado; ninguém liga sozinho.
      const again = await changePlan(db, owner.tenantId, { plan: 'agents_3' });
      expect(again?.agents).toEqual({ kept: 0, restored: 1 });
      const back = await expectAgent(await request(owner.live, `/v1/agents/${fora.id}`), 200);
      expect(back.status).toBe('disabled');

      const del = await request(owner.live, `/v1/agents/${fora.id}`, { method: 'DELETE' });
      expect(del.status).toBe(204);
      await expectProblem(await request(owner.live, `/v1/agents/${fora.id}`), 404, 'not_found');
    });

    it('Agentes 3 → Agentes 1: fica o agente ligado de cada número', async () => {
      const owner = await account('Conta que desce um degrau');
      await createSubscription(db, owner.tenantId, { plan: 'agents_3' });
      const inst = await instance(owner);
      const vendas = await expectAgent(
        await post(owner.live, {
          instance_id: inst,
          template: 'support',
          name: 'Vendas',
          routing: { by: 'topic', topics: ['vendas'], fallback: false },
        }),
        201,
      );
      const suporte = await expectAgent(
        await post(owner.live, {
          instance_id: inst,
          template: 'support',
          name: 'Suporte',
          instructions: 'Ajude com problemas de acesso.',
          routing: { by: 'topic', fallback: true },
        }),
        201,
      );
      await expectAgent(await patch(owner.live, suporte.id, { enabled: true }), 200);
      const down = await changePlan(db, owner.tenantId, { plan: 'agents_1' });
      expect(down?.agents).toEqual({ kept: 1, restored: 0 });
      const v = await expectAgent(await request(owner.live, `/v1/agents/${vendas.id}`), 200);
      const s = await expectAgent(await request(owner.live, `/v1/agents/${suporte.id}`), 200);
      expect(v.status).toBe('kept');
      expect(v.routing).toEqual({ by: 'topic', topics: ['vendas'], fallback: false });
      expect(s.status).toBe('enabled');

      // Ligar de novo confere o plano de agora: o roteamento do degrau maior trava até sair.
      await expectAgent(await patch(owner.live, suporte.id, { enabled: false }), 200);
      await expectProblem(
        await patch(owner.live, suporte.id, { enabled: true }),
        402,
        'plan_upgrade_required',
      );
      const religado = await expectAgent(
        await patch(owner.live, suporte.id, { enabled: true, routing: null }),
        200,
      );
      expect(religado.status).toBe('enabled');

      // Número excluído: o agente fica, sem número, no mesmo tenant.
      await db.withTenant(owner.tenantId, (tx) =>
        tx.query('DELETE FROM instances WHERE tenant_id = $1 AND id = $2', [
          owner.tenantId,
          fromPublicId('inst', inst),
        ]),
      );
      const semNumero = await expectAgent(
        await request(owner.live, `/v1/agents/${suporte.id}`),
        200,
      );
      expect(semNumero.instance_id).toBeNull();
    });
  });
});
