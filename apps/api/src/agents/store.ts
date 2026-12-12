// Agentes no banco (`agents`, migration 0019), pela key do projeto. Toda consulta filtra por
// `tenant_id`, projeto e modo da key; a RLS é a segunda barreira (PLANO §1.2 regra 3).
//
// As escritas travam a assinatura (`lockPlan`) e depois a instância: duas criações no mesmo
// número ao mesmo tempo não passam do limite do degrau, e a troca de plano (`changePlan`, que
// também trava a assinatura) não cruza com elas.
import type {
  Agent,
  AgentRouting,
  AgentSchedule,
  AgentTemplate,
  AgentTool,
} from '@zapet/contracts';
import { type Db, isUuid, lockPlan, type TenantTx } from '@zapet/db';
import { ApiError } from '../errors.js';
import { fromPublicId, toPublicId } from '../ids.js';
import { type ApiKeyAuth, assertSameProject } from '../keys/middleware.js';
import { AGENT_TEMPLATES } from './catalog.js';
import {
  type AgentPlan,
  requireAgents,
  requireRoomOnNumber,
  requireRouting,
  requireTemplate,
  requireTools,
} from './policy.js';
import type { AgentCreateInput, AgentUpdateInput } from './validate.js';

export type AgentStatus = 'draft' | 'enabled' | 'disabled' | 'kept';

export type AgentRow = {
  readonly id: string;
  readonly project_id: string;
  readonly mode: 'live' | 'test';
  readonly instance_id: string | null;
  readonly name: string;
  readonly template: AgentTemplate;
  readonly instructions: string;
  readonly schedule: AgentSchedule | null;
  readonly tools: AgentTool[];
  readonly routing: AgentRouting | null;
  readonly status: AgentStatus;
  readonly created_at: Date | string;
  readonly updated_at: Date | string;
};

const COLUMNS = `id, project_id, mode, instance_id, name, template, instructions, schedule, tools,
  routing, status, created_at, updated_at`;

export const LIST_LIMIT_DEFAULT = 50;
export const LIST_LIMIT_MAX = 100;

export interface ListOptions {
  readonly limit?: string | null;
  readonly startingAfter?: string | null;
  readonly endingBefore?: string | null;
  readonly since?: string | null;
  readonly instanceId?: string | null;
}

export async function listAgents(
  db: Db,
  auth: ApiKeyAuth,
  options: ListOptions = {},
): Promise<{ data: AgentRow[]; hasMore: boolean }> {
  const limit = parseLimit(options.limit);
  const since = parseSince(options.since);
  const startingAfter = presentOrNull(options.startingAfter);
  const endingBefore = presentOrNull(options.endingBefore);
  if (startingAfter !== null && endingBefore !== null) {
    throw new ApiError('validation_failed', {
      detail: 'Use `starting_after` ou `ending_before`, não os dois juntos.',
      hint: 'Para a próxima página, mande só `starting_after` com o id do último item.',
    });
  }
  const instanceRaw = presentOrNull(options.instanceId);

  return db.withTenant(auth.tenantId, async (tx) => {
    const params: unknown[] = [auth.tenantId, auth.projectId, auth.mode];
    const where = ['tenant_id = $1', 'project_id = $2', 'mode = $3'];
    if (instanceRaw !== null) {
      // Instância de outro projeto ou inexistente: lista vazia, sem dizer se ela existe.
      params.push(fromPublicId('inst', instanceRaw) ?? '00000000-0000-0000-0000-000000000000');
      where.push(`instance_id = $${params.length}`);
    }
    if (since !== null) {
      params.push(since);
      where.push(`created_at >= $${params.length}`);
    }
    const cursorRaw = startingAfter ?? endingBefore;
    const newer = endingBefore !== null;
    if (cursorRaw !== null) {
      params.push(await findCursor(tx, auth, cursorRaw));
      const op = newer ? '>' : '<';
      where.push(
        `(created_at, id) ${op} (SELECT c.created_at, c.id FROM agents c
                                   WHERE c.tenant_id = $1 AND c.id = $${params.length})`,
      );
    }
    params.push(limit + 1);
    const order = newer ? 'ASC' : 'DESC';
    const rows = await tx.query<AgentRow>(
      `SELECT ${COLUMNS} FROM agents
        WHERE ${where.join(' AND ')}
        ORDER BY created_at ${order}, id ${order}
        LIMIT $${params.length}`,
      params,
    );
    const hasMore = rows.length > limit;
    const page = rows.slice(0, limit);
    if (newer) page.reverse();
    return { data: page, hasMore };
  });
}

/** Um agente da key. Outro projeto, outro modo ou inexistente: `404`. */
export async function getAgent(db: Db, auth: ApiKeyAuth, agentId: string): Promise<AgentRow> {
  return db.withTenant(auth.tenantId, (tx) => findAgentForKey(tx, auth, agentId));
}

export async function createAgent(
  db: Db,
  auth: ApiKeyAuth,
  input: AgentCreateInput,
): Promise<AgentRow> {
  return db.withTenant(auth.tenantId, async (tx) => {
    const plan = await planOf(tx, auth);
    requireAgents(plan);
    const instanceId = await findInstanceForKey(tx, auth, input.instanceId);
    const recipe = AGENT_TEMPLATES[input.template];
    requireTemplate(plan, input.template);
    const tools = input.tools ?? [...recipe.tools];
    requireTools(plan, tools);
    const routing = input.routing ?? null;
    if (routing !== null) requireRouting(plan);
    const schedule = input.schedule ?? null;
    const siblings = await siblingsOn(tx, auth, instanceId, null);
    requireRoomOnNumber(plan, siblings.length, toPublicId('inst', instanceId));
    assertRouting(routing, schedule, siblings);

    const [row] = await tx.query<AgentRow>(
      `INSERT INTO agents (tenant_id, project_id, mode, instance_id, name, template, instructions,
                           schedule, tools, routing)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8::text::jsonb, $9::text[], $10::text::jsonb)
       RETURNING ${COLUMNS}`,
      [
        auth.tenantId,
        auth.projectId,
        auth.mode,
        instanceId,
        input.name ?? recipe.name,
        input.template,
        input.instructions ?? recipe.instructions,
        jsonOrNull(schedule),
        tools,
        jsonOrNull(routing),
      ],
    );
    if (!row) throw new Error('agents: INSERT sem linha');
    return row;
  });
}

export async function updateAgent(
  db: Db,
  auth: ApiKeyAuth,
  agentId: string,
  input: AgentUpdateInput,
): Promise<AgentRow> {
  return db.withTenant(auth.tenantId, async (tx) => {
    const plan = await planOf(tx, auth);
    // O agente é conferido antes do plano: id errado responde 404, não 402.
    const current = await findAgentForKey(tx, auth, agentId, true);
    requireAgents(plan);

    const instanceId =
      input.instanceId !== undefined
        ? await findInstanceForKey(tx, auth, input.instanceId)
        : current.instance_id;
    if (input.tools !== undefined) requireTools(plan, input.tools);
    if (input.routing !== undefined && input.routing !== null) requireRouting(plan);

    const schedule = input.schedule !== undefined ? input.schedule : current.schedule;
    const routing = input.routing !== undefined ? input.routing : current.routing;
    const instructions = input.instructions ?? current.instructions;

    // Guardado pelo plano continua guardado, a não ser que seja ligado de novo.
    let status: AgentStatus = current.status;
    if (input.enabled === true) status = 'enabled';
    else if (input.enabled === false && current.status !== 'kept') status = 'disabled';

    if (status === 'enabled') {
      if (instanceId === null) {
        throw new ApiError('validation_failed', {
          detail: 'O agente não tem número: a instância dele foi excluída.',
          hint: 'Mande `instance_id` com o número onde ele deve responder, junto com `enabled`.',
        });
      }
      if (instructions === '') {
        throw new ApiError('validation_failed', {
          detail: 'O agente não tem instruções.',
          hint: 'Escreva em `instructions` o que ele faz e como fala, depois ligue.',
        });
      }
      // Ligar confere o estado final contra o plano de agora: um agente que voltou de um degrau
      // maior (downgrade, D-137) pode ter ferramentas ou roteamento que o plano não libera.
      requireTools(plan, input.tools ?? current.tools);
      if (routing !== null) requireRouting(plan);
    }

    if (instanceId !== null) {
      const siblings = await siblingsOn(tx, auth, instanceId, current.id);
      // Só ocupa vaga no número quem não está guardado.
      if (status !== 'kept' && (instanceId !== current.instance_id || current.status === 'kept')) {
        requireRoomOnNumber(plan, siblings.length, toPublicId('inst', instanceId));
      }
      if (status !== 'kept') assertRouting(routing, schedule, siblings);
    }

    const [row] = await tx.query<AgentRow>(
      `UPDATE agents
          SET instance_id = $3, name = $4, instructions = $5, schedule = $6::text::jsonb,
              tools = $7::text[], routing = $8::text::jsonb, status = $9,
              kept_at = CASE WHEN $9 = 'kept' THEN kept_at ELSE NULL END,
              updated_at = now()
        WHERE tenant_id = $1 AND id = $2
        RETURNING ${COLUMNS}`,
      [
        auth.tenantId,
        current.id,
        instanceId,
        input.name ?? current.name,
        instructions,
        jsonOrNull(schedule),
        input.tools ?? current.tools,
        jsonOrNull(routing),
        status,
      ],
    );
    if (!row) throw new Error('agents: UPDATE sem linha');
    return row;
  });
}

/** Exclui em qualquer plano. As conversas ficam na Inbox (não dependem do agente). */
export async function deleteAgent(db: Db, auth: ApiKeyAuth, agentId: string): Promise<void> {
  await db.withTenant(auth.tenantId, async (tx) => {
    const current = await findAgentForKey(tx, auth, agentId, true);
    await tx.query('DELETE FROM agents WHERE tenant_id = $1 AND id = $2', [
      auth.tenantId,
      current.id,
    ]);
  });
}

/** Corpo público (schema `Agent`): snake_case (D-17), datas em ISO 8601 UTC. */
export function agentBody(row: AgentRow): Agent {
  return {
    id: toPublicId('agt', String(row.id)),
    project_id: toPublicId('proj', String(row.project_id)),
    mode: row.mode,
    instance_id: row.instance_id === null ? null : toPublicId('inst', String(row.instance_id)),
    name: row.name,
    template: row.template,
    instructions: row.instructions,
    schedule: row.schedule,
    tools: [...row.tools],
    routing: row.routing,
    status: row.status,
    created_at: iso(row.created_at),
    updated_at: iso(row.updated_at),
  };
}

/** Plano da conta com a assinatura travada até o fim da transação; `null` sem assinatura. */
async function planOf(tx: TenantTx, auth: ApiKeyAuth): Promise<AgentPlan> {
  const snap = await lockPlan(tx, auth.tenantId);
  return snap?.state.plan ?? null;
}

type Sibling = {
  readonly id: string;
  readonly routing: AgentRouting | null;
};

/** Agentes não guardados do número, fora `exceptId`. A instância fica travada até o fim. */
async function siblingsOn(
  tx: TenantTx,
  auth: ApiKeyAuth,
  instanceId: string,
  exceptId: string | null,
): Promise<Sibling[]> {
  await tx.query('SELECT 1 FROM instances WHERE tenant_id = $1 AND id = $2 FOR UPDATE', [
    auth.tenantId,
    instanceId,
  ]);
  return tx.query<Sibling>(
    `SELECT id, routing FROM agents
      WHERE tenant_id = $1 AND instance_id = $2 AND status <> 'kept'
        AND ($3::uuid IS NULL OR id <> $3::uuid)`,
    [auth.tenantId, instanceId, exceptId],
  );
}

/**
 * Coerência do roteamento no número (D-135): todos dividem do mesmo jeito, um só agente cobre o
 * resto (`fallback`) e, por horário, quem não é o `fallback` precisa de horário.
 */
function assertRouting(
  routing: AgentRouting | null,
  schedule: AgentSchedule | null,
  siblings: readonly Sibling[],
): void {
  if (routing === null) return;
  const other = siblings.find((s) => s.routing !== null && s.routing.by !== routing.by);
  if (other) {
    throw new ApiError('validation_failed', {
      detail: `Os agentes deste número já dividem por ${routing.by === 'topic' ? 'horário' : 'assunto'}.`,
      hint: 'Todos os agentes do mesmo número dividem do mesmo jeito: use o mesmo `routing.by`.',
    });
  }
  if (routing.fallback && siblings.some((s) => s.routing?.fallback === true)) {
    throw new ApiError('validation_failed', {
      detail: 'Este número já tem um agente que cobre o resto (`routing.fallback`).',
      hint: 'Só um agente por número tem `fallback: true`. Mande `false` neste.',
    });
  }
  if (routing.by === 'schedule' && !routing.fallback && schedule === null) {
    throw new ApiError('validation_failed', {
      detail: 'Para dividir o número por horário, o agente precisa de `schedule`.',
      hint: 'Mande as faixas em `schedule`, ou marque este agente como `fallback`.',
    });
  }
}

/**
 * Agente pelo id público, no tenant, projeto e modo da key. Fora disso, o mesmo `404` de um id
 * que não existe.
 */
export async function findAgentForKey(
  tx: TenantTx,
  auth: ApiKeyAuth,
  agentId: string,
  forUpdate = false,
): Promise<AgentRow> {
  const uuid = fromPublicId('agt', agentId);
  const [row] =
    uuid && isUuid(uuid)
      ? await tx.query<AgentRow>(
          `SELECT ${COLUMNS} FROM agents
            WHERE tenant_id = $1 AND project_id = $2 AND mode = $3 AND id = $4
            ${forUpdate ? 'FOR UPDATE' : ''}`,
          [auth.tenantId, auth.projectId, auth.mode, uuid],
        )
      : [];
  if (!row) {
    throw new ApiError('not_found', {
      detail: `O agente ${agentId.slice(0, 64)} não existe neste projeto e modo.`,
      hint: 'Confira o id em GET /v1/agents, com a key do mesmo projeto e modo.',
    });
  }
  return row;
}

/** Uuid da instância da key: outro projeto ou inexistente `404`; outro modo `409` (D-93.5). */
async function findInstanceForKey(tx: TenantTx, auth: ApiKeyAuth, raw: string): Promise<string> {
  const uuid = fromPublicId('inst', raw);
  const [row] =
    uuid && isUuid(uuid)
      ? await tx.query<{ id: string; project_id: string; mode: 'live' | 'test' }>(
          'SELECT id, project_id, mode FROM instances WHERE tenant_id = $1 AND id = $2',
          [auth.tenantId, uuid],
        )
      : [];
  assertSameProject(auth, row ? String(row.project_id) : '');
  if (!row) throw new Error('agents: assertSameProject deveria ter lançado');
  if (row.mode !== auth.mode) {
    throw new ApiError('instance_mode_mismatch', {
      detail:
        row.mode === 'test'
          ? `A instância ${raw} é de teste e a key é de produção (zp_live_).`
          : `A instância ${raw} é de produção e a key é de teste (zp_test_).`,
      hint: 'O agente é do modo da key: use uma instância do mesmo modo, ou a key do outro modo.',
    });
  }
  return String(row.id);
}

async function findCursor(tx: TenantTx, auth: ApiKeyAuth, raw: string): Promise<string> {
  const uuid = fromPublicId('agt', raw);
  const [row] = uuid
    ? await tx.query<{ id: string }>(
        `SELECT id FROM agents
          WHERE tenant_id = $1 AND project_id = $2 AND mode = $3 AND id = $4`,
        [auth.tenantId, auth.projectId, auth.mode, uuid],
      )
    : [];
  if (!row) {
    throw new ApiError('validation_failed', {
      detail: 'O cursor não é um agente desta lista.',
      hint: 'Use em `starting_after` ou `ending_before` o `id` de um item recebido nesta lista.',
    });
  }
  return String(row.id);
}

function parseLimit(raw: string | null | undefined): number {
  const value = presentOrNull(raw);
  if (value === null) return LIST_LIMIT_DEFAULT;
  const n = /^\d+$/.test(value) ? Number(value) : Number.NaN;
  if (!Number.isInteger(n) || n < 1 || n > LIST_LIMIT_MAX) {
    throw new ApiError('validation_failed', {
      detail: `\`limit\` precisa ser um número inteiro de 1 a ${LIST_LIMIT_MAX}.`,
      hint: `Omita \`limit\` para receber ${LIST_LIMIT_DEFAULT} itens.`,
    });
  }
  return n;
}

const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;

function parseSince(raw: string | null | undefined): Date | null {
  const value = presentOrNull(raw);
  if (value === null) return null;
  const date = ISO_RE.test(value) ? new Date(value) : new Date(Number.NaN);
  if (Number.isNaN(date.getTime())) {
    throw new ApiError('validation_failed', {
      detail: '`since` precisa ser uma data ISO 8601.',
      hint: 'Exemplo: since=2026-12-10T00:00:00Z',
    });
  }
  return date;
}

function presentOrNull(raw: string | null | undefined): string | null {
  const value = raw?.trim();
  return value ? value : null;
}

function jsonOrNull(value: unknown): string | null {
  return value === null || value === undefined ? null : JSON.stringify(value);
}

function iso(value: Date | string): string {
  return new Date(value).toISOString();
}
