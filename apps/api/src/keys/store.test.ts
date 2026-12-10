// API keys na camada de dados, contra o Postgres local (PGlite) com as migrations do
// repositório e a sessão na role da aplicação (RLS valendo).
import { createDb, type Db } from '@zapet/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type LocalDatabase, startLocalDatabase } from '../auth/testing/harness.js';
import { ApiError } from '../errors.js';
import { toPublicId } from '../ids.js';
import { createProject, deleteProject } from '../projects/store.js';
import {
  createApiKey,
  getApiKey,
  listApiKeys,
  MAX_ACTIVE_KEYS_PER_PROJECT,
  revokeApiKey,
} from './store.js';
import { hashApiKey } from './token.js';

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

async function expectApiError(promise: Promise<unknown>, code: string): Promise<ApiError> {
  const error = await promise.then(
    () => null,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(ApiError);
  expect((error as ApiError).code).toBe(code);
  return error as ApiError;
}

describe('API keys: camada de dados (F2-03)', () => {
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

  it('cria no projeto padrão; o banco guarda só o hash e o prefixo', async () => {
    const { apiKey, secret } = await createApiKey(db, a.tenantId, {
      mode: 'test',
      name: '  Lovable   app ',
    });
    expect(apiKey).toMatchObject({
      projectId: a.defaultProjectId,
      mode: 'test',
      name: 'Lovable app',
      prefix: secret.slice(0, 12),
      lastUsedAt: null,
      revokedAt: null,
    });
    expect(secret).toMatch(/^zp_test_/);

    const [row] = await db.withTenant(a.tenantId, (tx) =>
      tx.query('SELECT * FROM api_keys WHERE tenant_id = $1 AND id = $2', [a.tenantId, apiKey.id]),
    );
    expect(row?.key_hash).toBe(await hashApiKey(secret));
    // Nenhuma coluna guarda a key em claro.
    for (const value of Object.values(row ?? {})) {
      expect(String(value)).not.toContain(secret);
    }

    const resolved = await db.resolveApiKey(await hashApiKey(secret));
    expect(resolved).toMatchObject({
      apiKeyId: apiKey.id,
      tenantId: a.tenantId,
      projectId: a.defaultProjectId,
      mode: 'test',
    });
  });

  it('cria em outro projeto da conta pelo id público, nos dois modos', async () => {
    const project = await createProject(db, a.tenantId, 'Clínica');
    const live = await createApiKey(db, a.tenantId, {
      mode: 'live',
      projectId: toPublicId('proj', project.id),
    });
    expect(live.apiKey).toMatchObject({ projectId: project.id, mode: 'live', name: null });
    expect(live.secret).toMatch(/^zp_live_/);

    const onlyProject = await listApiKeys(db, a.tenantId, {
      projectId: toPublicId('proj', project.id),
    });
    expect(onlyProject.map((k) => k.id)).toEqual([live.apiKey.id]);
    const onlyTest = await listApiKeys(db, a.tenantId, { mode: 'test' });
    expect(onlyTest.every((k) => k.mode === 'test')).toBe(true);
    expect(onlyTest.map((k) => k.id)).not.toContain(live.apiKey.id);
  });

  it('revoga na hora, de forma idempotente; a revogada some da resolução', async () => {
    const { apiKey, secret } = await createApiKey(db, a.tenantId, { mode: 'test' });
    const revoked = await revokeApiKey(db, a.tenantId, apiKey.id);
    expect(revoked.revokedAt).toBeInstanceOf(Date);
    expect(await db.resolveApiKey(await hashApiKey(secret))).toBeNull();

    const again = await revokeApiKey(db, a.tenantId, apiKey.id);
    expect(again.revokedAt?.toISOString()).toBe(revoked.revokedAt?.toISOString());

    // Continua na lista (em cinza) por 30 dias; depois sai.
    expect((await listApiKeys(db, a.tenantId)).map((k) => k.id)).toContain(apiKey.id);
    await db.withTenant(a.tenantId, (tx) =>
      tx.query(
        "UPDATE api_keys SET revoked_at = now() - interval '31 days' WHERE tenant_id = $1 AND id = $2",
        [a.tenantId, apiKey.id],
      ),
    );
    expect((await listApiKeys(db, a.tenantId)).map((k) => k.id)).not.toContain(apiKey.id);
    expect((await getApiKey(db, a.tenantId, apiKey.id)).id).toBe(apiKey.id);
  });

  it('validação: modo, nome, projeto e teto de keys ativas', async () => {
    await expectApiError(createApiKey(db, a.tenantId, { mode: 'prod' }), 'validation_failed');
    await expectApiError(createApiKey(db, a.tenantId, { mode: undefined }), 'validation_failed');
    await expectApiError(
      createApiKey(db, a.tenantId, { mode: 'test', name: 'x'.repeat(101) }),
      'validation_failed',
    );
    await expectApiError(
      createApiKey(db, a.tenantId, { mode: 'test', name: 42 }),
      'validation_failed',
    );
    await expectApiError(
      createApiKey(db, a.tenantId, { mode: 'test', projectId: 'proj_nao' }),
      'not_found',
    );
    await expectApiError(listApiKeys(db, a.tenantId, { mode: 'prod' }), 'validation_failed');
    await expectApiError(getApiKey(db, a.tenantId, 'nao-e-uuid'), 'not_found');

    const fresh = await seedTenant(db, 'Conta cheia');
    for (let i = 0; i < MAX_ACTIVE_KEYS_PER_PROJECT; i += 1) {
      await createApiKey(db, fresh.tenantId, { mode: i % 2 ? 'live' : 'test' });
    }
    await expectApiError(createApiKey(db, fresh.tenantId, { mode: 'test' }), 'validation_failed');
    // Revogar libera vaga.
    const [first] = await listApiKeys(db, fresh.tenantId);
    await revokeApiKey(db, fresh.tenantId, String(first?.id));
    await expect(createApiKey(db, fresh.tenantId, { mode: 'test' })).resolves.toBeTruthy();
  });

  it('o projeto com key ativa não pode ser excluído (regra da F2-02 continua valendo)', async () => {
    const project = await createProject(db, a.tenantId, 'Com key');
    const { apiKey } = await createApiKey(db, a.tenantId, {
      mode: 'test',
      projectId: toPublicId('proj', project.id),
    });
    await expectApiError(deleteProject(db, a.tenantId, project.id), 'validation_failed');
    await revokeApiKey(db, a.tenantId, apiKey.id);
    await expect(deleteProject(db, a.tenantId, project.id)).resolves.toBeUndefined();
  });

  describe('o tenant B não vê o tenant A', () => {
    it('não lista, não lê e não revoga key da outra conta', async () => {
      const { apiKey, secret } = await createApiKey(db, a.tenantId, { mode: 'live' });

      const listed = await listApiKeys(db, b.tenantId);
      expect(listed.map((k) => k.id)).not.toContain(apiKey.id);
      await expectApiError(getApiKey(db, b.tenantId, apiKey.id), 'not_found');
      await expectApiError(revokeApiKey(db, b.tenantId, apiKey.id), 'not_found');
      // A key da conta A continua valendo.
      expect(await db.resolveApiKey(await hashApiKey(secret))).not.toBeNull();
    });

    it('não cria key em projeto da outra conta', async () => {
      await expectApiError(
        createApiKey(db, b.tenantId, {
          mode: 'test',
          projectId: toPublicId('proj', a.defaultProjectId),
        }),
        'not_found',
      );
      await expectApiError(
        listApiKeys(db, b.tenantId, { projectId: toPublicId('proj', a.defaultProjectId) }),
        'not_found',
      );
    });

    it('a RLS esconde as keys de A mesmo sem o filtro por tenant na consulta', async () => {
      const rows = await db.withTenant(b.tenantId, (tx) =>
        tx.query<{ tenant_id: string }>('SELECT tenant_id FROM api_keys'),
      );
      expect(rows.every((r) => r.tenant_id === b.tenantId)).toBe(true);
    });
  });
});
