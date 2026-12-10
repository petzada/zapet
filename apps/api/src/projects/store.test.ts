// CRUD de projetos, regra "nenhuma instância sem projeto" e isolamento entre tenants, direto na
// camada de dados, contra o Postgres local (PGlite) com as migrations do repositório e a sessão
// na role da aplicação (RLS valendo).
import { createDb, type Db } from '@zapet/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type LocalDatabase, startLocalDatabase } from '../auth/testing/harness.js';
import { ApiError } from '../errors.js';
import { toPublicId } from '../ids.js';
import {
  createProject,
  deleteProject,
  getProject,
  listProjects,
  MAX_PROJECTS_PER_TENANT,
  projectForNewInstance,
  renameProject,
  requireName,
  resolveProjectScope,
} from './store.js';

interface Seed {
  tenantId: string;
  defaultProjectId: string;
}

async function seedTenant(db: Db, name: string): Promise<Seed> {
  const tenantId = crypto.randomUUID();
  return db.withTenant(tenantId, async (tx) => {
    await tx.query('INSERT INTO tenants (id, name) VALUES ($1, $2)', [tenantId, name]);
    const [project] = await tx.query<{ id: string }>(
      'INSERT INTO projects (tenant_id, name, is_default) VALUES ($1, $2, true) RETURNING id',
      [tenantId, 'Projeto padrão'],
    );
    return { tenantId, defaultProjectId: String(project?.id) };
  });
}

async function addInstance(db: Db, tenantId: string, projectId: string): Promise<void> {
  await db.withTenant(tenantId, (tx) =>
    tx.query('INSERT INTO instances (tenant_id, project_id, mode, name) VALUES ($1, $2, $3, $4)', [
      tenantId,
      projectId,
      'test',
      'Loja',
    ]),
  );
}

async function expectApiError(promise: Promise<unknown>, code: string): Promise<ApiError> {
  const error = await promise.then(
    () => null,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(ApiError);
  expect((error as ApiError).code).toBe(code);
  return error as ApiError;
}

describe('projetos: camada de dados (F2-02)', () => {
  let local: LocalDatabase;
  let db: Db;
  let a: Seed;
  let b: Seed;

  beforeAll(async () => {
    local = await startLocalDatabase();
    db = createDb({ connectionString: local.url, max: 1 });
    a = await seedTenant(db, 'Conta A');
    b = await seedTenant(db, 'Conta B');
  }, 60_000);

  afterAll(async () => {
    await db?.end();
    await local?.stop();
  });

  it('CRUD: cria, lê, lista, renomeia e exclui', async () => {
    const created = await createProject(db, a.tenantId, '  Clínica   Sorriso ');
    expect(created).toMatchObject({ name: 'Clínica Sorriso', isDefault: false, instanceCount: 0 });

    expect(await getProject(db, a.tenantId, created.id)).toEqual(created);

    const list = await listProjects(db, a.tenantId);
    expect(list.map((p) => p.id)).toEqual([a.defaultProjectId, created.id]);
    expect(list[0]?.isDefault).toBe(true);

    const renamed = await renameProject(db, a.tenantId, created.id, 'Loja Bella');
    expect(renamed).toMatchObject({ id: created.id, name: 'Loja Bella' });
    expect(renamed.updatedAt.getTime()).toBeGreaterThanOrEqual(created.updatedAt.getTime());

    await deleteProject(db, a.tenantId, created.id);
    await expectApiError(getProject(db, a.tenantId, created.id), 'not_found');
    expect((await listProjects(db, a.tenantId)).map((p) => p.id)).toEqual([a.defaultProjectId]);
  });

  it('valida o nome: vazio, longo demais e repetido na mesma conta', async () => {
    await expectApiError(createProject(db, a.tenantId, '   '), 'validation_failed');
    await expectApiError(createProject(db, a.tenantId, 42), 'validation_failed');
    await expectApiError(createProject(db, a.tenantId, 'x'.repeat(101)), 'validation_failed');
    expect(requireName('x'.repeat(100))).toHaveLength(100);

    const one = await createProject(db, a.tenantId, 'Repetido');
    await expectApiError(createProject(db, a.tenantId, 'repetido'), 'validation_failed');
    const other = await createProject(db, a.tenantId, 'Outro');
    await expectApiError(renameProject(db, a.tenantId, other.id, 'REPETIDO'), 'validation_failed');
    // Renomear para o próprio nome não conflita com ele mesmo.
    await renameProject(db, a.tenantId, one.id, 'Repetido');
    // O mesmo nome em outra conta é permitido.
    await createProject(db, b.tenantId, 'Repetido');

    await deleteProject(db, a.tenantId, one.id);
    await deleteProject(db, a.tenantId, other.id);
  });

  it('o projeto padrão não pode ser excluído, mas pode ser renomeado', async () => {
    const error = await expectApiError(
      deleteProject(db, a.tenantId, a.defaultProjectId),
      'validation_failed',
    );
    expect(error.detail).toContain('padrão');
    const renamed = await renameProject(db, a.tenantId, a.defaultProjectId, 'Principal');
    expect(renamed.isDefault).toBe(true);
  });

  it('projeto com instância ou key ativa não é excluído; vazio sai', async () => {
    const project = await createProject(db, a.tenantId, 'Com instância');
    await addInstance(db, a.tenantId, project.id);
    expect((await getProject(db, a.tenantId, project.id)).instanceCount).toBe(1);
    const error = await expectApiError(
      deleteProject(db, a.tenantId, project.id),
      'validation_failed',
    );
    expect(error.detail).toBe('O projeto tem 1 instância.');
    // A instância continua lá: nada de cascata silenciosa.
    const [count] = await db.withTenant(a.tenantId, (tx) =>
      tx.query<{ n: number }>(
        'SELECT count(*)::int AS n FROM instances WHERE tenant_id = $1 AND project_id = $2',
        [a.tenantId, project.id],
      ),
    );
    expect(count?.n).toBe(1);

    const withKey = await createProject(db, a.tenantId, 'Com key');
    await db.withTenant(a.tenantId, (tx) =>
      tx.query(
        `INSERT INTO api_keys (tenant_id, project_id, mode, prefix, key_hash)
         VALUES ($1, $2, 'test', 'zp_test_abcd', $3)`,
        [a.tenantId, withKey.id, 'a'.repeat(64)],
      ),
    );
    await expectApiError(deleteProject(db, a.tenantId, withKey.id), 'validation_failed');
    await db.withTenant(a.tenantId, (tx) =>
      tx.query('UPDATE api_keys SET revoked_at = now() WHERE tenant_id = $1 AND project_id = $2', [
        a.tenantId,
        withKey.id,
      ]),
    );
    // Key revogada não segura o projeto.
    await deleteProject(db, a.tenantId, withKey.id);
  });

  it('nenhuma instância sem projeto: sem projeto vai para o padrão; projeto alheio é 404', async () => {
    const extra = await createProject(db, a.tenantId, 'Destino');
    await db.withTenant(a.tenantId, async (tx) => {
      expect(await projectForNewInstance(tx, a.tenantId)).toBe(a.defaultProjectId);
      expect(await projectForNewInstance(tx, a.tenantId, null)).toBe(a.defaultProjectId);
      expect(await projectForNewInstance(tx, a.tenantId, toPublicId('proj', extra.id))).toBe(
        extra.id,
      );
    });
    await expectApiError(
      db.withTenant(a.tenantId, (tx) =>
        projectForNewInstance(tx, a.tenantId, toPublicId('proj', b.defaultProjectId)),
      ),
      'not_found',
    );
    // Malformado, ou o uuid cru no lugar do id público: 404.
    for (const raw of ['proj_x', a.defaultProjectId]) {
      await expectApiError(
        db.withTenant(a.tenantId, (tx) => projectForNewInstance(tx, a.tenantId, raw)),
        'not_found',
      );
    }
    await deleteProject(db, a.tenantId, extra.id);
  });

  it('seletor global: todos, um projeto da conta, ou 404', async () => {
    await db.withTenant(a.tenantId, async (tx) => {
      expect(await resolveProjectScope(tx, a.tenantId, undefined)).toEqual({ kind: 'all' });
      expect(await resolveProjectScope(tx, a.tenantId, '')).toEqual({ kind: 'all' });
      expect(await resolveProjectScope(tx, a.tenantId, 'all')).toEqual({ kind: 'all' });
      expect(
        await resolveProjectScope(tx, a.tenantId, toPublicId('proj', a.defaultProjectId)),
      ).toEqual({
        kind: 'project',
        projectId: a.defaultProjectId,
      });
    });
    await expectApiError(
      db.withTenant(a.tenantId, (tx) =>
        resolveProjectScope(tx, a.tenantId, toPublicId('proj', b.defaultProjectId)),
      ),
      'not_found',
    );
  });

  it('teto de projetos por conta', async () => {
    const c = await seedTenant(db, 'Conta C');
    await db.withTenant(c.tenantId, (tx) =>
      tx.query(
        `INSERT INTO projects (tenant_id, name)
         SELECT $1, 'P' || g FROM generate_series(2, $2::int) g`,
        [c.tenantId, MAX_PROJECTS_PER_TENANT],
      ),
    );
    expect(await listProjects(db, c.tenantId)).toHaveLength(MAX_PROJECTS_PER_TENANT);
    await expectApiError(createProject(db, c.tenantId, 'Mais um'), 'validation_failed');
  });

  describe('o tenant B não vê o tenant A', () => {
    it('lista, leitura, renomear e excluir não alcançam projeto de outra conta', async () => {
      const secret = await createProject(db, a.tenantId, 'Só da A');

      const listB = await listProjects(db, b.tenantId);
      expect(listB.map((p) => p.id)).not.toContain(secret.id);
      expect(listB.map((p) => p.id)).not.toContain(a.defaultProjectId);

      await expectApiError(getProject(db, b.tenantId, secret.id), 'not_found');
      await expectApiError(renameProject(db, b.tenantId, secret.id, 'Invadido'), 'not_found');
      await expectApiError(deleteProject(db, b.tenantId, secret.id), 'not_found');

      // Nada mudou na conta A.
      expect(await getProject(db, a.tenantId, secret.id)).toMatchObject({ name: 'Só da A' });
      await deleteProject(db, a.tenantId, secret.id);
    });

    it('a RLS barra mesmo sem o filtro por tenant_id na consulta', async () => {
      const rows = await db.withTenant(b.tenantId, (tx) =>
        tx.query<{ tenant_id: string }>('SELECT tenant_id FROM projects'),
      );
      expect(rows.length).toBeGreaterThan(0);
      expect(rows.every((r) => r.tenant_id === b.tenantId)).toBe(true);
    });
  });
});
