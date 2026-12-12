import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openSql } from './client.js';
import {
  acceptBetaInvite,
  checkBetaInvite,
  hashInviteToken,
  hasOpenBetaInvite,
  issueBetaInvite,
} from './invites.js';
import { runMigrations } from './migrate.js';
import { loadMigrations } from './migrations-fs.js';
import { startTestDatabase, type TestDatabase } from './testing/pglite.js';

describe('convites do beta (F2-14)', () => {
  let pg: TestDatabase;
  let sql: ReturnType<typeof openSql>;

  beforeAll(async () => {
    pg = await startTestDatabase();
    await runMigrations(pg.url, await loadMigrations());
    await pg.useAppRole();
    sql = openSql(pg.url, 1);
  });

  afterAll(async () => {
    await sql?.end();
    await pg?.stop();
  });

  async function newAuthUser(email: string): Promise<string> {
    await pg.pg.exec('RESET ROLE');
    const { rows } = await pg.pg.query<{ id: string }>(
      'INSERT INTO auth.users (email) VALUES ($1) RETURNING id',
      [email],
    );
    await pg.useAppRole();
    return String(rows[0]?.id);
  }

  it('o link vale só para o e-mail convidado', async () => {
    const invite = await issueBetaInvite(sql, { email: 'Ana@Exemplo.Test' });
    expect(invite.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(invite.expiresAt.getTime()).toBeGreaterThan(Date.now());

    expect(await checkBetaInvite(sql, { token: invite.token, email: 'ana@exemplo.test' })).toBe(
      'valid',
    );
    expect(await checkBetaInvite(sql, { token: invite.token, email: 'ANA@exemplo.test' })).toBe(
      'valid',
    );
    expect(await checkBetaInvite(sql, { token: invite.token, email: 'bia@exemplo.test' })).toBe(
      'email_mismatch',
    );
    // Sem e-mail (Google, antes do OAuth): só confere se o link vale.
    expect(await checkBetaInvite(sql, { token: invite.token, email: null })).toBe('valid');
    expect(await checkBetaInvite(sql, { token: 'x'.repeat(43), email: null })).toBe('not_found');
    expect(await checkBetaInvite(sql, { token: 'curto', email: null })).toBe('not_found');

    expect(await hasOpenBetaInvite(sql, 'ana@exemplo.test')).toBe(true);
    expect(await hasOpenBetaInvite(sql, 'bia@exemplo.test')).toBe(false);
  });

  it('guarda só o hash do token, e a aplicação não lê a tabela', async () => {
    const invite = await issueBetaInvite(sql, { email: 'caio@exemplo.test' });
    await expect(sql.unsafe('SELECT * FROM public.beta_invites')).rejects.toThrow();

    await pg.pg.exec('RESET ROLE');
    const { rows } = await pg.pg.query<{ token_hash: string }>(
      "SELECT token_hash FROM public.beta_invites WHERE email = 'caio@exemplo.test'",
    );
    await pg.useAppRole();
    expect(rows).toEqual([{ token_hash: await hashInviteToken(invite.token) }]);
  });

  it('reemitir revoga o link anterior', async () => {
    const first = await issueBetaInvite(sql, { email: 'dani@exemplo.test' });
    const second = await issueBetaInvite(sql, { email: 'dani@exemplo.test' });
    expect(await checkBetaInvite(sql, { token: first.token, email: 'dani@exemplo.test' })).toBe(
      'revoked',
    );
    expect(await checkBetaInvite(sql, { token: second.token, email: 'dani@exemplo.test' })).toBe(
      'valid',
    );
    expect(await hasOpenBetaInvite(sql, 'dani@exemplo.test')).toBe(true);
  });

  it('aceito uma vez, o convite não vale de novo', async () => {
    const invite = await issueBetaInvite(sql, { email: 'edu@exemplo.test' });
    const authUserId = await newAuthUser('edu@exemplo.test');
    expect(await acceptBetaInvite(sql, { email: 'EDU@exemplo.test', authUserId })).toBe(true);
    expect(await acceptBetaInvite(sql, { email: 'edu@exemplo.test', authUserId })).toBe(false);
    expect(await checkBetaInvite(sql, { token: invite.token, email: 'edu@exemplo.test' })).toBe(
      'used',
    );
    expect(await hasOpenBetaInvite(sql, 'edu@exemplo.test')).toBe(false);
  });

  it('convite vencido não abre o cadastro', async () => {
    const invite = await issueBetaInvite(sql, { email: 'fabi@exemplo.test', ttlSeconds: 60 });
    await pg.pg.exec('RESET ROLE');
    await pg.pg.query(
      `UPDATE public.beta_invites
          SET created_at = now() - interval '2 days', expires_at = now() - interval '1 day'
        WHERE email = 'fabi@exemplo.test'`,
    );
    await pg.useAppRole();
    expect(await checkBetaInvite(sql, { token: invite.token, email: 'fabi@exemplo.test' })).toBe(
      'expired',
    );
    expect(await hasOpenBetaInvite(sql, 'fabi@exemplo.test')).toBe(false);
  });

  it('recusa validade curta demais', async () => {
    await expect(
      issueBetaInvite(sql, { email: 'gabi@exemplo.test', ttlSeconds: 5 }),
    ).rejects.toThrow();
  });
});
