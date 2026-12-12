// Rotas da tela Agentes do painel (F8-08), em `/dashboard/agents`, pela sessão do painel (nunca
// por API key). Contrato em `@zapet/contracts` (`dashboard-agents.ts`).
//
// As regras são as da API pública (`apps/api/src/agents/store.ts`, F8-03): o painel chama o mesmo
// store com o projeto e o modo do agente no lugar dos da key, como Instâncias já faz. Assim os
// limites do degrau (D-135: `402 plan_upgrade_required`), o roteamento e o "guardado" do plano API
// (D-137) valem igual pelos dois caminhos. Nada de regra de plano aqui.
//
// A franquia de clientes atendidos (D-136) é lida de `agent_usage_monthly` (F8-04), no mês de São
// Paulo, e os números saem de `@zapet/pricing` (`aiAllowance`, `aiUsage`).
//
// Agente de outra conta: `404 not_found`, igual a um id que não existe. Tudo filtrado por
// `tenant_id`, com a RLS como segunda barreira (D-56, D-121). Instruções nunca vão para log.
import { planName } from '@zapet/billing';
import {
  DASHBOARD_AGENTS_PATH,
  type DashboardAgent,
  type DashboardAgentInstance,
  type DashboardAgentList,
  type DashboardAgentsSummaryBody,
  type InstanceStatus,
} from '@zapet/contracts';
import { type Db, isUuid, loadPlan, type TenantTx } from '@zapet/db';
import { aiAllowance, aiUsage } from '@zapet/pricing';
import { type Context, Hono } from 'hono';
import { nextMonthStart, usageMonth } from '../agents/runtime/usage.js';
import {
  type AgentRow,
  agentBody,
  createAgent,
  deleteAgent,
  getAgent,
  LIST_LIMIT_MAX,
  listAgents,
  updateAgent,
} from '../agents/store.js';
import { parseCreate, parseUpdate } from '../agents/validate.js';
import { ApiError } from '../errors.js';
import { fromPublicId, toPublicId } from '../ids.js';
import { sandboxPhone } from '../instances/store.js';
import type { ApiKeyAuth } from '../keys/middleware.js';
import { getProject } from '../projects/store.js';
import { type DashboardEnv, dashboardSession } from './session.js';

export { DASHBOARD_AGENTS_PATH };

export interface DashboardAgentsRoutesOptions {
  /** Relógio do mês da franquia (testes). */
  readonly now?: () => Date;
}

type Mode = 'test' | 'live';

export function dashboardAgentsRoutes(
  options: DashboardAgentsRoutesOptions = {},
): Hono<DashboardEnv> {
  const app = new Hono<DashboardEnv>();
  const now = options.now ?? (() => new Date());

  app.use(dashboardSession({ originHint: 'Gerencie os agentes pelo painel.' }));

  /** A "key" de um projeto e modo da conta da sessão, para o store da API. */
  const authFor = async (
    c: Context<DashboardEnv>,
    projectId: string,
    mode: Mode,
  ): Promise<ApiKeyAuth> => {
    const tenantId = c.get('tenantId');
    const [tenant] = await c
      .get('db')
      .withTenant(tenantId, (tx) =>
        tx.query<{ status: 'active' | 'suspended' }>('SELECT status FROM tenants WHERE id = $1', [
          tenantId,
        ]),
      );
    return {
      keyId: '',
      tenantId,
      projectId,
      mode,
      tenantStatus: tenant?.status ?? 'active',
    };
  };

  /** O agente do path, na conta da sessão, como o store espera (projeto e modo dele). */
  const target = async (c: Context<DashboardEnv>): Promise<{ auth: ApiKeyAuth; id: string }> => {
    const id = c.req.param('id') ?? '';
    const uuid = fromPublicId('agt', id) ?? '';
    const tenantId = c.get('tenantId');
    const [row] = isUuid(uuid)
      ? await c
          .get('db')
          .withTenant(tenantId, (tx) =>
            tx.query<{ project_id: string; mode: Mode }>(
              'SELECT project_id, mode FROM agents WHERE tenant_id = $1 AND id = $2',
              [tenantId, uuid],
            ),
          )
      : [];
    if (!row) throw agentNotFound();
    return { id, auth: await authFor(c, String(row.project_id), row.mode) };
  };

  app.get('/', async (c) => {
    const tenantId = c.get('tenantId');
    const db = c.get('db');
    const project = await getProject(
      db,
      tenantId,
      fromPublicId('proj', c.req.query('project_id') ?? '') ?? '',
    );
    const auth = await authFor(c, project.id, modeParam(c.req.query('mode')));
    const page = await listAgents(db, auth, { limit: String(LIST_LIMIT_MAX) });
    return send(c, {
      data: await decorate(db, tenantId, page.data, now()),
      has_more: page.hasMore,
    } satisfies DashboardAgentList);
  });

  app.get('/summary', async (c) => {
    return send(c, await summary(c.get('db'), c.get('tenantId'), now()));
  });

  app.post('/', async (c) => {
    const body = await readJson(c.req.raw);
    const { project_id: projectRaw, mode: modeRaw, ...rest } = body;
    const tenantId = c.get('tenantId');
    const db = c.get('db');
    const project = await getProject(
      db,
      tenantId,
      fromPublicId('proj', typeof projectRaw === 'string' ? projectRaw : '') ?? '',
    );
    const auth = await authFor(c, project.id, modeParam(modeRaw));
    const row = await createAgent(db, auth, parseCreate(rest));
    return send(c, await one(db, tenantId, row, now()), 201);
  });

  app.get('/:id', async (c) => {
    const { auth, id } = await target(c);
    const row = await getAgent(c.get('db'), auth, id);
    return send(c, await one(c.get('db'), auth.tenantId, row, now()));
  });

  app.patch('/:id', async (c) => {
    const input = parseUpdate(await readJson(c.req.raw));
    const { auth, id } = await target(c);
    const row = await updateAgent(c.get('db'), auth, id, input);
    return send(c, await one(c.get('db'), auth.tenantId, row, now()));
  });

  app.delete('/:id', async (c) => {
    const { auth, id } = await target(c);
    await deleteAgent(c.get('db'), auth, id);
    c.header('Cache-Control', 'no-store');
    return c.body(null, 204);
  });

  return app;
}

/** Plano e franquia de clientes atendidos no mês (D-136), pelas regras de `@zapet/pricing`. */
export async function summary(
  db: Db,
  tenantId: string,
  at: Date,
): Promise<DashboardAgentsSummaryBody> {
  const snapshot = await loadPlan(db, tenantId);
  if (!snapshot) return { plan: null, usage: null };
  const plan = snapshot.state.plan;
  const allowance = aiAllowance(plan);
  const body = { plan: { id: plan, name: planName(plan) } };
  if (!allowance) return { ...body, usage: null };
  const month = usageMonth(at);
  const [row] = await db.withTenant(tenantId, (tx) =>
    tx.query<{ clients_served: number }>(
      'SELECT clients_served FROM agent_usage_monthly WHERE tenant_id = $1 AND month = $2',
      [tenantId, month],
    ),
  );
  const usage = aiUsage(allowance, Number(row?.clients_served ?? 0));
  return {
    ...body,
    usage: {
      served: usage.served,
      included: usage.included,
      hard_limit: usage.hardLimit,
      state: usage.state,
      percent: usage.percent,
      period_start: new Date(`${month}T00:00:00-03:00`).toISOString(),
      resets_at: nextMonthStart(month).toISOString(),
    },
  };
}

type InstanceRow = {
  id: string;
  name: string;
  mode: Mode;
  status: InstanceStatus;
  connected_phone: string | null;
  inbox_enabled: boolean;
};

type CountRow = { agent_id: string; n: number };

/** Junta a cada agente o número dele e o uso do mês. Uma consulta por tipo, nunca por agente. */
async function decorate(
  db: Db,
  tenantId: string,
  rows: readonly AgentRow[],
  at: Date,
): Promise<DashboardAgent[]> {
  if (rows.length === 0) return [];
  const agentIds = rows.map((row) => String(row.id));
  const instanceIds = [
    ...new Set(rows.flatMap((row) => (row.instance_id === null ? [] : [String(row.instance_id)]))),
  ];
  const monthStart = new Date(`${usageMonth(at)}T00:00:00-03:00`);
  const { instances, served, paused } = await db.withTenant(tenantId, async (tx: TenantTx) => ({
    instances: instanceIds.length
      ? await tx.query<InstanceRow>(
          `SELECT id, name, mode, status, connected_phone, inbox_enabled FROM instances
            WHERE tenant_id = $1 AND id = ANY($2::uuid[])`,
          [tenantId, instanceIds],
        )
      : [],
    // Contatos que o agente atendeu no mês: execuções que responderam, um por conversa.
    served: await tx.query<CountRow>(
      `SELECT agent_id, count(DISTINCT (instance_id, chat_id))::int AS n FROM agent_runs
        WHERE tenant_id = $1 AND agent_id = ANY($2::uuid[]) AND status = 'replied'
          AND created_at >= $3
        GROUP BY agent_id`,
      [tenantId, agentIds, monthStart],
    ),
    paused: await tx.query<CountRow & { reason: 'phone' | 'handoff' }>(
      `SELECT agent_id, paused_reason AS reason, count(*)::int AS n FROM agent_conversations
        WHERE tenant_id = $1 AND agent_id = ANY($2::uuid[])
          AND paused_until IS NOT NULL AND paused_until > $3
        GROUP BY agent_id, paused_reason`,
      [tenantId, agentIds, at],
    ),
  }));
  const byInstance = new Map(instances.map((row) => [String(row.id), row]));
  const count = (list: readonly CountRow[], id: string) =>
    Number(list.find((row) => String(row.agent_id) === id)?.n ?? 0);
  return rows.map((row) => {
    const id = String(row.id);
    const instance = row.instance_id === null ? undefined : byInstance.get(String(row.instance_id));
    return {
      ...agentBody(row),
      instance: instance ? instanceInfo(instance) : null,
      clients_served: count(served, id),
      paused_handoff: count(
        paused.filter((p) => p.reason === 'handoff'),
        id,
      ),
      paused_phone: count(
        paused.filter((p) => p.reason === 'phone'),
        id,
      ),
    };
  });
}

async function one(db: Db, tenantId: string, row: AgentRow, at: Date): Promise<DashboardAgent> {
  const [agent] = await decorate(db, tenantId, [row], at);
  if (!agent) throw agentNotFound();
  return agent;
}

function instanceInfo(row: InstanceRow): DashboardAgentInstance {
  const id = String(row.id);
  const connected = row.status === 'connected';
  return {
    id: toPublicId('inst', id),
    name: row.name,
    // No sandbox o número é simulado e sai do id; em produção, o que o fornecedor informou.
    phone: connected ? (row.mode === 'test' ? sandboxPhone(id) : row.connected_phone) : null,
    status: row.status,
    store_conversations: row.inbox_enabled,
  };
}

function agentNotFound(): ApiError {
  return new ApiError('not_found', {
    detail: 'Esse agente não existe nesta conta.',
    hint: 'Confira na tela Agentes do painel.',
  });
}

function modeParam(raw: unknown): Mode {
  if (raw === 'test' || raw === 'live') return raw;
  throw new ApiError('validation_failed', {
    detail: '`mode` precisa ser "test" ou "live".',
    hint: 'Use "test" para o sandbox e "live" para números de verdade.',
  });
}

function send(c: Context<DashboardEnv>, body: unknown, status: 200 | 201 = 200): Response {
  c.header('Cache-Control', 'no-store');
  return c.json(body, status);
}

async function readJson(request: Request): Promise<Record<string, unknown>> {
  const text = await request.text().catch(() => '');
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    body = undefined;
  }
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw new ApiError('invalid_request', {
      detail: 'O corpo da requisição precisa ser um objeto JSON.',
      hint: 'Envie `Content-Type: application/json` com um objeto.',
    });
  }
  return body as Record<string, unknown>;
}
