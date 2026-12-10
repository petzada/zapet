import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  DEFAULT_PROJECT_NAME,
  loadAccount,
  provisionAccount,
  recordTermsAcceptance,
} from './accounts.js';
import { createDb, type Db } from './client.js';
import { runMigrations } from './migrate.js';
import { loadMigrations } from './migrations-fs.js';
import { startTestDatabase, type TestDatabase } from './testing/pglite.js';

const VERSION = '2026-12-10';

describe('conta no 1º login (D-80, D-93.16)', () => {
  let pg: TestDatabase;
  let db: Db;
  let seq = 0;

  /** Identidade de login nova, como o Better Auth grava. */
  async function authUser(): Promise<{ id: string; email: string }> {
    seq += 1;
    const email = `pessoa${seq}@exemplo.test`;
    const { rows } = await pg.pg.query<{ id: string }>(
      'INSERT INTO auth.users (email, email_verified) VALUES ($1, true) RETURNING id',
      [email],
    );
    return { id: String(rows[0]?.id), email };
  }

  beforeAll(async () => {
    pg = await startTestDatabase();
    await runMigrations(pg.url, await loadMigrations());
    await pg.useAppRole();
    db = createDb({ connectionString: pg.url, max: 1 });
  });

  afterAll(async () => {
    await db?.end();
    await pg?.stop();
  });

  it('sem aceite dos termos, não cria conta', async () => {
    const user = await authUser();
    const result = await provisionAccount(db, {
      authUserId: user.id,
      email: user.email,
      emailVerified: true,
    });
    expect(result).toEqual({ status: 'needs_terms' });
    expect(await db.resolveAuthUser(user.id)).toBeNull();
  });

  it('aceite do cadastro pelo e-mail cria tenant, dono, projeto padrão e aceite com versão', async () => {
    const user = await authUser();
    await db.recordSignupConsent({
      email: user.email.toUpperCase(),
      termsVersion: VERSION,
      ttlSeconds: 3600,
    });

    const result = await provisionAccount(db, {
      authUserId: user.id,
      email: user.email,
      emailVerified: true,
      name: '  Ana  ',
    });
    expect(result.status).toBe('created');
    if (result.status === 'needs_terms') throw new Error('esperava conta');
    const { account } = result;
    expect(account).toMatchObject({
      role: 'owner',
      tenantStatus: 'active',
      termsVersion: VERSION,
    });
    expect(account.defaultProjectId).toEqual(expect.any(String));

    const rows = await db.withTenant(account.tenantId, async (tx) => ({
      tenant: await tx.query('SELECT name, status FROM tenants WHERE id = $1', [account.tenantId]),
      users: await tx.query(
        'SELECT email, name, role, auth_user_id FROM users WHERE tenant_id = $1',
        [account.tenantId],
      ),
      projects: await tx.query('SELECT name, is_default FROM projects WHERE tenant_id = $1', [
        account.tenantId,
      ]),
      terms: await tx.query(
        'SELECT terms_version, context FROM terms_acceptances WHERE tenant_id = $1',
        [account.tenantId],
      ),
    }));
    expect(rows.tenant).toEqual([{ name: 'Ana', status: 'active' }]);
    expect(rows.users).toEqual([
      { email: user.email, name: 'Ana', role: 'owner', auth_user_id: user.id },
    ]);
    expect(rows.projects).toEqual([{ name: DEFAULT_PROJECT_NAME, is_default: true }]);
    expect(rows.terms).toEqual([{ terms_version: VERSION, context: 'signup' }]);
  });

  it('é idempotente e o aceite do cadastro só vale uma vez', async () => {
    const user = await authUser();
    await db.recordSignupConsent({ email: user.email, termsVersion: VERSION, ttlSeconds: 3600 });
    const input = { authUserId: user.id, email: user.email, emailVerified: true };
    const first = await provisionAccount(db, input);
    const second = await provisionAccount(db, input);
    expect(first.status).toBe('created');
    expect(second.status).toBe('existing');
    if (first.status === 'needs_terms' || second.status === 'needs_terms') throw new Error();
    expect(second.account.tenantId).toBe(first.account.tenantId);
  });

  it('e-mail não verificado não consome aceite pelo e-mail; o id do cookie sim', async () => {
    const user = await authUser();
    await db.recordSignupConsent({ email: user.email, termsVersion: VERSION, ttlSeconds: 3600 });
    expect(
      await provisionAccount(db, { authUserId: user.id, email: user.email, emailVerified: false }),
    ).toEqual({ status: 'needs_terms' });

    const consentId = await db.recordSignupConsent({
      email: null,
      termsVersion: VERSION,
      ttlSeconds: 3600,
    });
    const result = await provisionAccount(db, {
      authUserId: user.id,
      email: user.email,
      emailVerified: false,
      consentId,
    });
    expect(result.status).toBe('created');
  });

  it('aceite vencido não vale', async () => {
    const user = await authUser();
    await db.recordSignupConsent({ email: user.email, termsVersion: VERSION, ttlSeconds: 1 });
    await new Promise((resolve) => setTimeout(resolve, 1100));
    expect(
      await provisionAccount(db, { authUserId: user.id, email: user.email, emailVerified: true }),
    ).toEqual({ status: 'needs_terms' });
  });

  it('aceite dado já logado cria a conta; aceite novo fica no histórico', async () => {
    const user = await authUser();
    const result = await provisionAccount(db, {
      authUserId: user.id,
      email: user.email,
      emailVerified: true,
      acceptNow: { termsVersion: VERSION },
    });
    if (result.status !== 'created') throw new Error('esperava conta nova');
    await recordTermsAcceptance(db, result.account, '2027-01-01', 'reacceptance');
    const account = await loadAccount(db, user.id);
    expect(account?.termsVersion).toBe('2027-01-01');
  });

  it('o tenant B não vê a conta nem o aceite do tenant A', async () => {
    const ua = await authUser();
    const ub = await authUser();
    const ra = await provisionAccount(db, {
      authUserId: ua.id,
      email: ua.email,
      emailVerified: true,
      acceptNow: { termsVersion: VERSION },
    });
    const rb = await provisionAccount(db, {
      authUserId: ub.id,
      email: ub.email,
      emailVerified: true,
      acceptNow: { termsVersion: VERSION },
    });
    if (ra.status === 'needs_terms' || rb.status === 'needs_terms') throw new Error();
    const seen = await db.withTenant(rb.account.tenantId, async (tx) => ({
      users: await tx.query('SELECT id FROM users WHERE auth_user_id = $1', [ua.id]),
      terms: await tx.query('SELECT id FROM terms_acceptances WHERE user_id = $1', [
        ra.account.userId,
      ]),
      projects: await tx.query('SELECT id FROM projects WHERE id = $1', [
        ra.account.defaultProjectId,
      ]),
    }));
    expect(seen).toEqual({ users: [], terms: [], projects: [] });
    await expect(
      db.withTenant(rb.account.tenantId, (tx) =>
        tx.query(
          `INSERT INTO terms_acceptances (tenant_id, user_id, terms_version, accepted_at, context)
           VALUES ($1, $2, $3, now(), 'signup')`,
          [ra.account.tenantId, ra.account.userId, VERSION],
        ),
      ),
    ).rejects.toThrow(/row-level security/);
  });

  it('a aplicação não lê nem apaga aceites pendentes, nem apaga aceites gravados', async () => {
    await expect(pg.pg.query('SELECT * FROM auth.signup_consents')).rejects.toThrow(/permission/);
    await expect(pg.pg.query('DELETE FROM public.terms_acceptances')).rejects.toThrow(/permission/);
    await expect(
      pg.pg.query('UPDATE public.terms_acceptances SET context = $1', ['x']),
    ).rejects.toThrow(/permission/);
  });
});
