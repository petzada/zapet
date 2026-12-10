// Projetos da conta (D-13, D-80, D-105): CRUD, escopo do seletor global e a regra "nenhuma
// instância sem projeto". Tudo dentro da transação do tenant (`withTenant`), com o filtro por
// `tenant_id` em toda consulta e a RLS como segunda barreira (PLANO §1.2 regra 3, D-56, D-121).
//
// Ids: o CRUD trabalha com o uuid interno (`projects.id`); a rota converte para o id público
// `proj_...` (D-18, `../ids.ts`). As duas funções que outras fatias chamam com entrada da
// requisição (`resolveProjectScope`, `projectForNewInstance`) recebem o id público.
import { type Db, isUuid, type TenantTx } from '@zapet/db';
import { ApiError } from '../errors.js';
import { fromPublicId, toPublicId } from '../ids.js';

/** Teto antiabuso de projetos por conta (constante no código, D-110). */
export const MAX_PROJECTS_PER_TENANT = 100;
/** Mesmo limite do `CHECK` de `projects.name` na migration 0001. */
export const MAX_PROJECT_NAME_LENGTH = 100;

export interface Project {
  id: string;
  name: string;
  isDefault: boolean;
  instanceCount: number;
  createdAt: Date;
  updatedAt: Date;
}

/**
 * Escopo do seletor global de projeto (D-80): todos os projetos da conta ou um só. As listas do
 * painel (instâncias, keys, webhooks) recebem `?project_id=` e passam por `resolveProjectScope`.
 */
export type ProjectScope = { kind: 'all' } | { kind: 'project'; projectId: string };

/** Valor de `?project_id=` que pede todos os projetos (o mesmo que omitir). */
export const ALL_PROJECTS = 'all';

type ProjectRow = {
  id: string;
  name: string;
  is_default: boolean;
  instance_count: number | string;
  created_at: Date | string;
  updated_at: Date | string;
};

const SELECT_PROJECT = `
  SELECT p.id, p.name, p.is_default, p.created_at, p.updated_at,
         (SELECT count(*) FROM instances i
           WHERE i.tenant_id = p.tenant_id AND i.project_id = p.id)::int AS instance_count
    FROM projects p`;

/** Projetos da conta: o padrão primeiro, depois do mais novo para o mais antigo. */
export async function listProjects(db: Db, tenantId: string): Promise<Project[]> {
  return db.withTenant(tenantId, async (tx) => {
    const rows = await tx.query<ProjectRow>(
      `${SELECT_PROJECT}
        WHERE p.tenant_id = $1
        ORDER BY p.is_default DESC, p.created_at DESC, p.id DESC
        LIMIT $2`,
      [tenantId, MAX_PROJECTS_PER_TENANT],
    );
    return rows.map(toProject);
  });
}

/** Um projeto da conta. Id de outro tenant ou malformado dá `404 not_found`. */
export async function getProject(db: Db, tenantId: string, projectId: string): Promise<Project> {
  return db.withTenant(tenantId, (tx) => findProject(tx, tenantId, projectId));
}

export async function createProject(db: Db, tenantId: string, rawName: unknown): Promise<Project> {
  const name = requireName(rawName);
  return db.withTenant(tenantId, async (tx) => {
    // Serializa criações da mesma conta: o teto e o nome único não correm entre si.
    await tx.query('SELECT id FROM tenants WHERE id = $1 FOR UPDATE', [tenantId]);
    const [count] = await tx.query<{ n: number }>(
      'SELECT count(*)::int AS n FROM projects WHERE tenant_id = $1',
      [tenantId],
    );
    if (Number(count?.n ?? 0) >= MAX_PROJECTS_PER_TENANT) {
      throw new ApiError('validation_failed', {
        detail: `A conta já tem ${MAX_PROJECTS_PER_TENANT} projetos, o máximo permitido.`,
        hint: 'Exclua um projeto sem uso ou fale com o suporte.',
      });
    }
    await requireUniqueName(tx, tenantId, name, null);
    const [row] = await tx.query<{ id: string }>(
      'INSERT INTO projects (tenant_id, name) VALUES ($1, $2) RETURNING id',
      [tenantId, name],
    );
    return findProject(tx, tenantId, String(row?.id));
  });
}

/** Renomeia. O id não muda, então nada quebra no código de quem usa o projeto. */
export async function renameProject(
  db: Db,
  tenantId: string,
  projectId: string,
  rawName: unknown,
): Promise<Project> {
  const name = requireName(rawName);
  return db.withTenant(tenantId, async (tx) => {
    await lockProject(tx, tenantId, projectId);
    await requireUniqueName(tx, tenantId, name, projectId);
    await tx.query(
      'UPDATE projects SET name = $3, updated_at = now() WHERE tenant_id = $1 AND id = $2',
      [tenantId, projectId, name],
    );
    return findProject(tx, tenantId, projectId);
  });
}

/**
 * Exclui um projeto vazio. O projeto padrão nunca sai (todo cadastro tem um, D-80). Projeto com
 * instância não sai: a instância não muda de projeto (D-105) e a FK em cascata a apagaria junto.
 * Projeto com key ativa também não: apagar quebraria o código de quem usa a key.
 */
export async function deleteProject(db: Db, tenantId: string, projectId: string): Promise<void> {
  await db.withTenant(tenantId, async (tx) => {
    // `FOR UPDATE` conflita com o `KEY SHARE` da FK: instância ou key criada ao mesmo tempo
    // espera esta transação, e a contagem abaixo já enxerga o que entrou antes.
    const project = await lockProject(tx, tenantId, projectId);
    if (project.is_default) {
      throw new ApiError('validation_failed', {
        detail: 'O projeto padrão não pode ser excluído.',
        hint: 'Toda conta precisa de um projeto padrão. Renomeie-o, se quiser.',
      });
    }
    const [usage] = await tx.query<{ instances: number; keys: number }>(
      `SELECT
         (SELECT count(*) FROM instances WHERE tenant_id = $1 AND project_id = $2)::int AS instances,
         (SELECT count(*) FROM api_keys
           WHERE tenant_id = $1 AND project_id = $2 AND revoked_at IS NULL)::int AS keys`,
      [tenantId, projectId],
    );
    const instances = Number(usage?.instances ?? 0);
    const keys = Number(usage?.keys ?? 0);
    if (instances > 0) {
      throw new ApiError('validation_failed', {
        detail: `O projeto tem ${instances} ${instances === 1 ? 'instância' : 'instâncias'}.`,
        hint: 'Instância não muda de projeto. Exclua as instâncias deste projeto antes.',
      });
    }
    if (keys > 0) {
      throw new ApiError('validation_failed', {
        detail: `O projeto tem ${keys} ${keys === 1 ? 'API key ativa' : 'API keys ativas'}.`,
        hint: 'Revogue as keys deste projeto antes de excluí-lo.',
      });
    }
    await tx.query('DELETE FROM projects WHERE tenant_id = $1 AND id = $2', [tenantId, projectId]);
  });
}

/**
 * Escopo do seletor global a partir de `?project_id=`. Ausente, vazio ou `all` = todos os
 * projetos. Um id público `proj_...` precisa ser de um projeto da conta; senão, `404 not_found`.
 * O escopo devolvido traz o uuid interno, pronto para a consulta.
 */
export async function resolveProjectScope(
  tx: TenantTx,
  tenantId: string,
  raw: string | null | undefined,
): Promise<ProjectScope> {
  const value = raw?.trim();
  if (!value || value === ALL_PROJECTS) return { kind: 'all' };
  const project = await findProject(tx, tenantId, fromPublicId('proj', value) ?? '');
  return { kind: 'project', projectId: project.id };
}

/**
 * Regra "nenhuma instância sem projeto" (D-80): o uuid do projeto de uma instância nova. Sem
 * `projectId`, vai para o projeto padrão; com ele (id público `proj_...`), precisa ser um projeto
 * da conta, senão `404 not_found`. Chame dentro
 * da mesma transação do `INSERT` da instância: o `FOR SHARE` segura o projeto até o commit.
 */
export async function projectForNewInstance(
  tx: TenantTx,
  tenantId: string,
  projectId?: string | null,
): Promise<string> {
  if (projectId === undefined || projectId === null) {
    const [row] = await tx.query<{ id: string }>(
      'SELECT id FROM projects WHERE tenant_id = $1 AND is_default FOR SHARE',
      [tenantId],
    );
    if (!row) throw new Error('projects: conta sem projeto padrão');
    return String(row.id);
  }
  const uuid = fromPublicId('proj', projectId);
  if (!uuid) throw projectNotFound('');
  const [row] = await tx.query<{ id: string }>(
    'SELECT id FROM projects WHERE tenant_id = $1 AND id = $2 FOR SHARE',
    [tenantId, uuid],
  );
  if (!row) throw projectNotFound(uuid);
  return String(row.id);
}

async function findProject(tx: TenantTx, tenantId: string, projectId: string): Promise<Project> {
  if (!isUuid(projectId)) throw projectNotFound(projectId);
  const [row] = await tx.query<ProjectRow>(
    `${SELECT_PROJECT} WHERE p.tenant_id = $1 AND p.id = $2`,
    [tenantId, projectId],
  );
  if (!row) throw projectNotFound(projectId);
  return toProject(row);
}

async function lockProject(
  tx: TenantTx,
  tenantId: string,
  projectId: string,
): Promise<{ id: string; is_default: boolean }> {
  if (!isUuid(projectId)) throw projectNotFound(projectId);
  const [row] = await tx.query<{ id: string; is_default: boolean }>(
    'SELECT id, is_default FROM projects WHERE tenant_id = $1 AND id = $2 FOR UPDATE',
    [tenantId, projectId],
  );
  if (!row) throw projectNotFound(projectId);
  return row;
}

async function requireUniqueName(
  tx: TenantTx,
  tenantId: string,
  name: string,
  exceptId: string | null,
): Promise<void> {
  const [clash] = await tx.query(
    `SELECT 1 FROM projects
      WHERE tenant_id = $1 AND lower(name) = lower($2) AND ($3::uuid IS NULL OR id <> $3::uuid)
      LIMIT 1`,
    [tenantId, name, exceptId],
  );
  if (clash) {
    throw new ApiError('validation_failed', {
      detail: `Já existe um projeto chamado "${name}".`,
      hint: 'Escolha outro nome para não confundir no seletor de projeto.',
    });
  }
}

/** Nome sem espaços nas pontas, de 1 a 100 caracteres. */
export function requireName(raw: unknown): string {
  const name = typeof raw === 'string' ? raw.trim().replace(/\s+/g, ' ') : '';
  if (!name || [...name].length > MAX_PROJECT_NAME_LENGTH) {
    throw new ApiError('validation_failed', {
      detail: 'O nome do projeto precisa ter de 1 a 100 caracteres.',
      hint: 'Envie `name` com o nome do projeto, ex.: o nome do cliente.',
    });
  }
  return name;
}

function projectNotFound(projectId: string): ApiError {
  // O id volta no `detail` só no formato público e só se for um id válido: nada de eco de
  // entrada arbitrária nem do uuid interno.
  const shown = isUuid(projectId) ? ` ${toPublicId('proj', projectId)}` : '';
  return new ApiError('not_found', {
    detail: `O projeto${shown} não existe nesta conta.`,
    hint: 'Confira o id no seletor de projeto do painel.',
  });
}

function toProject(row: ProjectRow): Project {
  return {
    id: String(row.id),
    name: row.name,
    isDefault: row.is_default === true,
    instanceCount: Number(row.instance_count),
    createdAt: new Date(row.created_at),
    updatedAt: new Date(row.updated_at),
  };
}
