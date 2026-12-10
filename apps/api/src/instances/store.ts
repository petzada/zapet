// Instâncias da API pública (F2-05, D-18, D-26, D-80, D-93.5, D-93.17). Tudo dentro da
// transação do tenant (`withTenant`), com filtro por `tenant_id` em toda consulta e a RLS como
// segunda barreira (PLANO §1.2 regra 3, D-56, D-121).
//
// Alcance da key (D-76): só o projeto dela (outro projeto = `404`, como um id que não existe) e
// só o modo dela (outro modo = `409 instance_mode_mismatch`, D-93.5). O store recebe a key já
// resolvida pelo `apiKeyAuth` e o uuid interno da instância; a rota cuida do id público.
//
// Instância de teste é do sandbox (D-26): nasce conectada pelo `Provider` do sandbox (hoje o
// `FakeProvider` com `autoConnect`; o Durable Object da F2-06 entra pela mesma porta) e não
// guarda referência de fornecedor. O número simulado sai do próprio id, sempre o mesmo.
import { type Db, isUuid, type TenantTx } from '@zapet/db';
import { FakeProvider, type InstanceState, type Provider, ProviderError } from '@zapet/provider';
import { ApiError } from '../errors.js';
import { fromPublicId, toPublicId } from '../ids.js';
import { type ApiKeyAuth, assertSameProject } from '../keys/middleware.js';
import { projectForNewInstance } from '../projects/store.js';

/** Instâncias de teste por projeto (D-93.17). Constante no código (D-110). */
export const MAX_TEST_INSTANCES_PER_PROJECT = 5;
/** Mesmo limite do `CHECK` de `instances.name` na migration 0001. */
export const MAX_INSTANCE_NAME_LENGTH = 100;
export const DEFAULT_TEST_INSTANCE_NAME = 'Instância de teste';
export const LIST_LIMIT_DEFAULT = 50;
export const LIST_LIMIT_MAX = 100;

export type InstanceMode = 'test' | 'live';
export type InstanceStatus = 'created' | 'connecting' | 'connected' | 'disconnected';

export interface Instance {
  id: string;
  projectId: string;
  name: string;
  mode: InstanceMode;
  status: InstanceStatus;
  connectedPhone: string | null;
  createdAt: Date;
  updatedAt: Date;
}

/**
 * Provider do sandbox para uma instância nova, já com o número simulado dela. Injetável: os
 * testes e a F2-06 trocam a implementação sem mexer nas rotas.
 */
export type SandboxProviderFactory = (phone: string) => Provider;

export const fakeSandbox: SandboxProviderFactory = (phone) =>
  new FakeProvider({ autoConnect: { phone } });

export interface ListOptions {
  limit?: string | null;
  startingAfter?: string | null;
  endingBefore?: string | null;
  since?: string | null;
}

export interface InstancePage {
  data: Instance[];
  hasMore: boolean;
}

type InstanceRow = {
  id: string;
  project_id: string;
  name: string;
  mode: InstanceMode;
  status: InstanceStatus;
  provider_instance_name: string | null;
  created_at: Date | string;
  updated_at: Date | string;
};

const COLUMNS =
  'id, project_id, name, mode, status, provider_instance_name, created_at, updated_at';

/**
 * Número simulado de uma instância de teste, em E.164, derivado do id (sempre o mesmo para a
 * mesma instância). Faixa `+55 11 9 0000-xxxx`: nunca recebe nada, o sandbox não sai do Zapet.
 */
export function sandboxPhone(instanceId: string): string {
  const tail = Number.parseInt(instanceId.replace(/-/g, '').slice(-4), 16) % 10_000;
  return `+551190000${String(tail).padStart(4, '0')}`;
}

/** Cria uma instância no projeto da key. Só de teste por enquanto; produção exige plano. */
export async function createInstance(
  db: Db,
  auth: ApiKeyAuth,
  rawName: unknown,
  sandbox: SandboxProviderFactory = fakeSandbox,
): Promise<Instance> {
  if (auth.mode !== 'test') {
    throw new ApiError('payment_required', {
      detail: 'Instância de produção exige um plano ativo.',
      hint: 'Para testar de graça, use uma key zp_test_: a instância de teste conecta na hora.',
    });
  }
  const name = rawName === undefined ? DEFAULT_TEST_INSTANCE_NAME : requireName(rawName);
  return db.withTenant(auth.tenantId, async (tx) => {
    // Serializa criações no mesmo projeto: o teto de 5 não corre entre requisições paralelas.
    await tx.query('SELECT id FROM projects WHERE tenant_id = $1 AND id = $2 FOR UPDATE', [
      auth.tenantId,
      auth.projectId,
    ]);
    // Regra "nenhuma instância sem projeto" (D-80): o projeto da key precisa existir na conta.
    const projectId = await projectForNewInstance(
      tx,
      auth.tenantId,
      toPublicId('proj', auth.projectId),
    );
    const [count] = await tx.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM instances
        WHERE tenant_id = $1 AND project_id = $2 AND mode = 'test'`,
      [auth.tenantId, projectId],
    );
    if (Number(count?.n ?? 0) >= MAX_TEST_INSTANCES_PER_PROJECT) {
      throw new ApiError('validation_failed', {
        detail: `O projeto já tem ${MAX_TEST_INSTANCES_PER_PROJECT} instâncias de teste, o máximo por projeto.`,
        hint: 'Exclua uma instância de teste sem uso (DELETE /v1/instances/{id}) ou crie outro projeto no painel.',
      });
    }

    const id = crypto.randomUUID();
    const status = await connectInSandbox(sandbox(sandboxPhone(id)));
    const [row] = await tx.query<InstanceRow>(
      `INSERT INTO instances (id, tenant_id, project_id, mode, name, status)
       VALUES ($1, $2, $3, 'test', $4, $5)
       RETURNING ${COLUMNS}`,
      [id, auth.tenantId, projectId, name, status],
    );
    if (!row) throw new Error('instances: INSERT sem retorno');
    return toInstance(row);
  });
}

/** Instâncias do projeto e do modo da key, da mais nova para a mais antiga (D-50, D-93.14). */
export async function listInstances(
  db: Db,
  auth: ApiKeyAuth,
  options: ListOptions = {},
): Promise<InstancePage> {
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

  return db.withTenant(auth.tenantId, async (tx) => {
    const params: unknown[] = [auth.tenantId, auth.projectId, auth.mode];
    const where = ['tenant_id = $1', 'project_id = $2', 'mode = $3'];
    if (since !== null) {
      params.push(since);
      where.push(`created_at >= $${params.length}`);
    }
    const cursorRaw = startingAfter ?? endingBefore;
    const newer = endingBefore !== null;
    if (cursorRaw !== null) {
      // A comparação fica no banco: o `timestamptz` tem microssegundos e o `Date` do JS não.
      params.push(await findCursor(tx, auth, cursorRaw));
      const op = newer ? '>' : '<';
      where.push(
        `(created_at, id) ${op} (SELECT c.created_at, c.id FROM instances c
                                   WHERE c.tenant_id = $1 AND c.id = $${params.length})`,
      );
    }
    params.push(limit + 1);
    const order = newer ? 'ASC' : 'DESC';
    const rows = await tx.query<InstanceRow>(
      `SELECT ${COLUMNS} FROM instances
        WHERE ${where.join(' AND ')}
        ORDER BY created_at ${order}, id ${order}
        LIMIT $${params.length}`,
      params,
    );
    const hasMore = rows.length > limit;
    const page = rows.slice(0, limit);
    if (newer) page.reverse();
    return { data: page.map(toInstance), hasMore };
  });
}

/** Uma instância da key. Outro projeto ou inexistente: `404`; outro modo: `409`. */
export async function getInstance(db: Db, auth: ApiKeyAuth, instanceId: string): Promise<Instance> {
  return db.withTenant(auth.tenantId, async (tx) =>
    toInstance(await findForKey(tx, auth, instanceId)),
  );
}

/** Renomeia. O id não muda, então nada quebra no código de quem usa a instância (D-18). */
export async function renameInstance(
  db: Db,
  auth: ApiKeyAuth,
  instanceId: string,
  rawName: unknown,
): Promise<Instance> {
  return db.withTenant(auth.tenantId, async (tx) => {
    // A instância é conferida antes do nome: id errado responde 404/409, não 422.
    await findForKey(tx, auth, instanceId, true);
    const name = requireName(rawName);
    const [row] = await tx.query<InstanceRow>(
      `UPDATE instances SET name = $3, updated_at = now()
        WHERE tenant_id = $1 AND id = $2
        RETURNING ${COLUMNS}`,
      [auth.tenantId, instanceId, name],
    );
    if (!row) throw new Error('instances: UPDATE sem retorno');
    return toInstance(row);
  });
}

/** Exclui. A de teste some na hora (sem os 7 dias da produção, `instancias.html`). */
export async function deleteInstance(db: Db, auth: ApiKeyAuth, instanceId: string): Promise<void> {
  await db.withTenant(auth.tenantId, async (tx) => {
    const row = await findForKey(tx, auth, instanceId, true);
    if (row.provider_instance_name !== null) {
      // Instância com número de verdade precisa sair do fornecedor e guardar a Inbox por 7 dias:
      // isso chega com a produção. Até lá, nenhuma rota cria uma, e apagar só a linha deixaria
      // a instância órfã no fornecedor.
      throw new Error('instances: exclusão de instância com fornecedor não implementada');
    }
    await tx.query('DELETE FROM instances WHERE tenant_id = $1 AND id = $2', [
      auth.tenantId,
      instanceId,
    ]);
  });
}

/**
 * A instância pelo uuid, no tenant da key. Ordem das checagens: existe no tenant → é do projeto
 * da key (senão `404`, a mesma resposta de "não existe") → é do modo da key (senão `409`).
 */
async function findForKey(
  tx: TenantTx,
  auth: ApiKeyAuth,
  instanceId: string,
  forUpdate = false,
): Promise<InstanceRow> {
  if (!isUuid(instanceId)) notInThisProject(auth);
  const [row] = await tx.query<InstanceRow>(
    `SELECT ${COLUMNS} FROM instances
      WHERE tenant_id = $1 AND id = $2${forUpdate ? ' FOR UPDATE' : ''}`,
    [auth.tenantId, instanceId],
  );
  if (!row) notInThisProject(auth);
  assertSameProject(auth, String(row.project_id));
  if (row.mode !== auth.mode) throw modeMismatch(String(row.id), row.mode);
  return row;
}

/**
 * Id que não existe responde igual a um id de outro projeto (D-76): o mesmo `404` do
 * `assertSameProject`, sem oráculo para saber se a instância existe em outro lugar.
 */
function notInThisProject(auth: ApiKeyAuth): never {
  assertSameProject(auth, '');
  throw new Error('instances: assertSameProject deveria ter lançado');
}

async function findCursor(tx: TenantTx, auth: ApiKeyAuth, raw: string): Promise<string> {
  const uuid = fromPublicId('inst', raw);
  const [row] = uuid
    ? await tx.query<{ id: string }>(
        `SELECT id FROM instances
          WHERE tenant_id = $1 AND project_id = $2 AND mode = $3 AND id = $4`,
        [auth.tenantId, auth.projectId, auth.mode, uuid],
      )
    : [];
  if (!row) {
    throw new ApiError('validation_failed', {
      detail: 'O cursor não é uma instância desta lista.',
      hint: 'Use em `starting_after` ou `ending_before` o `id` de um item recebido nesta lista.',
    });
  }
  return String(row.id);
}

function modeMismatch(instanceId: string, mode: InstanceMode): ApiError {
  const id = toPublicId('inst', instanceId);
  if (mode === 'test') {
    return new ApiError('instance_mode_mismatch', {
      detail: `A instância ${id} é de teste e a key é de produção (zp_live_).`,
      hint: 'Use uma key zp_test_ com esta instância, ou troque ZAPET_INSTANCE_ID pelo id de uma instância de produção.',
    });
  }
  return new ApiError('instance_mode_mismatch', {
    detail: `A instância ${id} é de produção e a key é de teste (zp_test_).`,
    hint: 'Use uma key zp_live_ com esta instância, ou troque ZAPET_INSTANCE_ID pelo id de uma instância de teste.',
  });
}

/** Conecta no sandbox e devolve o status gravado. Falha do provider vira problem+json. */
async function connectInSandbox(provider: Provider): Promise<InstanceStatus> {
  try {
    const created = await provider.create();
    const connected = await provider.connect(created.ref);
    return statusFromState(connected.state);
  } catch (error) {
    if (error instanceof ProviderError) {
      throw new ApiError(error.code, {
        detail: 'O sandbox não conseguiu criar a instância de teste.',
        hint: 'Tente de novo em instantes.',
        ...(error.retryAfter !== undefined && { retryAfter: error.retryAfter }),
      });
    }
    throw error;
  }
}

function statusFromState(state: InstanceState): InstanceStatus {
  switch (state) {
    case 'connected':
      return 'connected';
    case 'connecting':
    case 'awaiting_scan':
      return 'connecting';
    case 'disconnected':
      return 'created';
  }
}

/** Nome sem espaços nas pontas, de 1 a 100 caracteres. */
export function requireName(raw: unknown): string {
  const name = typeof raw === 'string' ? raw.trim().replace(/\s+/g, ' ') : '';
  if (!name || [...name].length > MAX_INSTANCE_NAME_LENGTH) {
    throw new ApiError('validation_failed', {
      detail: `O nome da instância precisa ter de 1 a ${MAX_INSTANCE_NAME_LENGTH} caracteres.`,
      hint: 'Envie `name` com o nome de exibição, ex.: "Atendimento da Loja".',
    });
  }
  return name;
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

const ISO_UTC_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;

function parseSince(raw: string | null | undefined): Date | null {
  const value = presentOrNull(raw);
  if (value === null) return null;
  const date = ISO_UTC_RE.test(value) ? new Date(value) : new Date(Number.NaN);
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

function toInstance(row: InstanceRow): Instance {
  const id = String(row.id);
  const connected = row.status === 'connected';
  return {
    id,
    projectId: String(row.project_id),
    name: row.name,
    mode: row.mode,
    status: row.status,
    // No sandbox o número é simulado e sai do id. Produção ganha o número real com a F3.
    connectedPhone: connected && row.mode === 'test' ? sandboxPhone(id) : null,
    createdAt: new Date(row.created_at),
    updatedAt: new Date(row.updated_at),
  };
}
