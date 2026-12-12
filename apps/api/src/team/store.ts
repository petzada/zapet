// Membros de time no banco (F7-02, D-135, D-57). Tudo dentro de `withTenant`, com a RLS valendo
// (D-56, D-121); o que roda antes de se saber o tenant (o link do convite, o portão do cadastro)
// passa pelas funções SECURITY DEFINER da migration 0027, sempre com o hash, nunca com o token.
//
// - Convite: link de uso único (só o SHA-256 fica no banco) que vale `TEAM_INVITE_TTL_SECONDS`.
//   Convidar o mesmo e-mail de novo cancela o convite anterior.
// - Aceite: só a identidade de login com o e-mail convidado, sem conta própria (uma identidade,
//   uma conta, como no cadastro), e só se a conta ainda estiver num plano com membros de time.
// - Remover: desliga o login da conta, cancela as ferramentas de IA autorizadas pela pessoa, revoga
//   as keys do CLI que ela aprovou e apaga as sessões e os tokens OAuth dela na hora. As keys
//   criadas no painel ficam (são da integração da conta). O e-mail e o histórico de aceite ficam.
//
// Nunca vai para log: e-mail, nome ou token (só ids e códigos).
import {
  TEAM_INVITE_TTL_SECONDS,
  type TeamInvite,
  type TeamInviteRole,
  type TeamMember,
  type TeamRole,
} from '@zapet/contracts';
import type { Db, InviteSql, TenantTx } from '@zapet/db';
import { isUuid, loadPlan } from '@zapet/db';
import { ApiError } from '../errors.js';
import { toPublicId } from '../ids.js';
import { hashApiKey, randomBase62 } from '../keys/token.js';
import { requireTeamPlan } from './roles.js';

/** Caracteres do token do convite, em base62 (~190 bits). */
export const TEAM_INVITE_TOKEN_LENGTH = 32;
const TOKEN_RE = /^[0-9A-Za-z]{32}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MAX_EMAIL_LENGTH = 320;
const UNIQUE_VIOLATION = '23505';

export function isTeamInviteToken(raw: string): boolean {
  return TOKEN_RE.test(raw);
}

export function hashTeamInviteToken(token: string): Promise<string> {
  return hashApiKey(token);
}

/** O e-mail tem convite de time em aberto em alguma conta? (portão do cadastro, F2-14). */
export async function hasOpenTeamInvite(sql: InviteSql, email: string): Promise<boolean> {
  const [row] = await sql.unsafe('SELECT app.has_open_team_invite($1) AS ok', [
    email.trim().toLowerCase(),
  ]);
  return row?.ok === true;
}

/** E-mail do convite, validado e em minúsculas. */
export function normalizeInviteEmail(raw: unknown): string {
  const email = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  if (!email || email.length > MAX_EMAIL_LENGTH || !EMAIL_RE.test(email)) {
    throw new ApiError('validation_failed', {
      detail: 'O e-mail do convite não é válido.',
      hint: 'Confira o e-mail da pessoa e tente de novo.',
    });
  }
  return email;
}

export function parseInviteRole(raw: unknown): TeamInviteRole {
  if (raw === 'admin' || raw === 'member') return raw;
  throw new ApiError('validation_failed', {
    detail: 'O papel precisa ser `admin` ou `member`.',
    hint: 'Dono só existe um: quem criou a conta.',
  });
}

// ---- Leitura ----

type MemberRow = {
  id: string;
  email: string;
  name: string | null;
  role: TeamRole;
  created_at: Date;
};

type InviteRow = {
  id: string;
  email: string;
  role: TeamInviteRole;
  expires_at: Date;
  created_at: Date;
};

export interface TeamSnapshot {
  readonly members: readonly TeamMember[];
  readonly invites: readonly TeamInvite[];
}

export async function loadTeam(
  db: Db,
  tenantId: string,
  viewerUserId: string,
  now: Date = new Date(),
): Promise<TeamSnapshot> {
  return db.withTenant(tenantId, async (tx) => {
    const members = await tx.query<MemberRow>(
      `SELECT id, email, name, role, created_at FROM users
        WHERE tenant_id = $1 AND removed_at IS NULL
        ORDER BY CASE role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 ELSE 2 END, created_at`,
      [tenantId],
    );
    const invites = await tx.query<InviteRow>(
      `SELECT id, email, role, expires_at, created_at FROM team_invites
        WHERE tenant_id = $1 AND accepted_at IS NULL AND revoked_at IS NULL
        ORDER BY created_at DESC LIMIT 100`,
      [tenantId],
    );
    return {
      members: members.map((row) => memberBody(row, viewerUserId)),
      invites: invites.map((row) => inviteBody(row, now)),
    };
  });
}

function memberBody(row: MemberRow, viewerUserId: string): TeamMember {
  return {
    id: toPublicId('usr', String(row.id)),
    email: String(row.email),
    name: row.name ? String(row.name) : null,
    role: row.role,
    you: String(row.id) === viewerUserId,
    joined_at: new Date(row.created_at).toISOString(),
  };
}

function inviteBody(row: InviteRow, now: Date): TeamInvite {
  const expiresAt = new Date(row.expires_at);
  return {
    id: toPublicId('tinv', String(row.id)),
    email: String(row.email),
    role: row.role,
    status: expiresAt.getTime() > now.getTime() ? 'pending' : 'expired',
    expires_at: expiresAt.toISOString(),
    created_at: new Date(row.created_at).toISOString(),
  };
}

// ---- Convite ----

export interface CreatedInvite {
  readonly invite: TeamInvite;
  /** Token em claro: vai no link e no e-mail, nunca para log. */
  readonly token: string;
  readonly organizationName: string;
  readonly inviterName: string;
}

export async function createInvite(
  db: Db,
  tenantId: string,
  input: { email: string; role: TeamInviteRole; invitedBy: string },
): Promise<CreatedInvite> {
  const token = randomBase62(TEAM_INVITE_TOKEN_LENGTH);
  const hash = await hashTeamInviteToken(token);
  return db.withTenant(tenantId, async (tx) => {
    const [member] = await tx.query<{ id: string }>(
      `SELECT id FROM users
        WHERE tenant_id = $1 AND lower(email) = $2 AND removed_at IS NULL LIMIT 1`,
      [tenantId, input.email],
    );
    if (member) {
      throw new ApiError('validation_failed', {
        detail: 'Esta pessoa já é do time.',
        hint: 'Para mudar o que ela pode fazer, troque o papel dela na lista de membros.',
      });
    }
    // Convite anterior para o mesmo e-mail deixa de valer na hora.
    await tx.query(
      `UPDATE team_invites SET revoked_at = now()
        WHERE tenant_id = $1 AND email = $2 AND accepted_at IS NULL AND revoked_at IS NULL`,
      [tenantId, input.email],
    );
    const [row] = await tx.query<InviteRow>(
      `INSERT INTO team_invites (tenant_id, email, role, token_hash, invited_by, expires_at)
       VALUES ($1, $2, $3, $4, $5, now() + make_interval(secs => $6))
       RETURNING id, email, role, expires_at, created_at`,
      [tenantId, input.email, input.role, hash, input.invitedBy, TEAM_INVITE_TTL_SECONDS],
    );
    if (!row) throw new Error('team: convite não criado');
    const names = await namesOf(tx, tenantId, input.invitedBy);
    return { invite: inviteBody(row, new Date()), token, ...names };
  });
}

/** Cancela um convite em aberto (idempotente). Outro tenant ou id que não existe: `404`. */
export async function revokeInvite(
  db: Db,
  tenantId: string,
  inviteId: string,
): Promise<TeamInvite> {
  if (!isUuid(inviteId)) throw inviteNotFound();
  return db.withTenant(tenantId, async (tx) => {
    const [row] = await tx.query<InviteRow & { accepted_at: Date | null }>(
      `UPDATE team_invites SET revoked_at = COALESCE(revoked_at, now())
        WHERE tenant_id = $1 AND id = $2 AND accepted_at IS NULL
        RETURNING id, email, role, expires_at, created_at, accepted_at`,
      [tenantId, inviteId],
    );
    if (!row) throw inviteNotFound();
    return inviteBody(row, new Date());
  });
}

async function namesOf(
  tx: TenantTx,
  tenantId: string,
  userId: string,
): Promise<{ organizationName: string; inviterName: string }> {
  const [row] = await tx.query<{ tenant_name: string; name: string | null; email: string }>(
    `SELECT t.name AS tenant_name, u.name, u.email
       FROM tenants t JOIN users u ON u.tenant_id = t.id
      WHERE t.id = $1 AND u.id = $2`,
    [tenantId, userId],
  );
  return {
    organizationName: String(row?.tenant_name ?? ''),
    inviterName: String(row?.name || row?.email || 'Alguém do time'),
  };
}

// ---- Link do convite (antes de se saber o tenant) ----

interface OpenInvite {
  readonly id: string;
  readonly tenantId: string;
  readonly email: string;
  readonly role: TeamInviteRole;
  readonly expiresAt: Date;
  readonly organizationName: string;
  readonly inviterName: string;
}

/**
 * Convite valendo pelo token. Token malformado, que não existe, vencido, usado ou cancelado:
 * `404 not_found` (a página não diz qual, para não confirmar link de ninguém).
 */
export async function findOpenInvite(sql: InviteSql, db: Db, token: string): Promise<OpenInvite> {
  if (!isTeamInviteToken(token)) throw inviteLinkInvalid();
  const hash = await hashTeamInviteToken(token);
  const [resolved] = await sql.unsafe(
    'SELECT invite_id, tenant_id, tenant_status FROM app.resolve_team_invite($1)',
    [hash],
  );
  // Conta suspensa ou encerrada: o convite não vale.
  const active = resolved?.tenant_status === 'active';
  if (!resolved || !active) throw inviteLinkInvalid();
  const tenantId = String(resolved.tenant_id);
  const inviteId = String(resolved.invite_id);
  return db.withTenant(tenantId, async (tx) => {
    const [row] = await tx.query<{
      email: string;
      role: TeamInviteRole;
      expires_at: Date;
      invited_by: string;
    }>(
      `SELECT email, role, expires_at, invited_by FROM team_invites
        WHERE tenant_id = $1 AND id = $2
          AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at > now()`,
      [tenantId, inviteId],
    );
    if (!row) throw inviteLinkInvalid();
    const names = await namesOf(tx, tenantId, String(row.invited_by));
    return {
      id: inviteId,
      tenantId,
      email: String(row.email),
      role: row.role,
      expiresAt: new Date(row.expires_at),
      ...names,
    };
  });
}

export interface AcceptInput {
  readonly token: string;
  readonly authUserId: string;
  readonly email: string;
  readonly name: string | null;
  readonly termsVersion: string;
}

export interface AcceptedInvite {
  readonly tenantId: string;
  readonly userId: string;
  readonly role: TeamInviteRole;
  readonly organizationName: string;
}

/**
 * Aceita o convite: cria (ou religa) o membro com o papel dado e grava o aceite dos termos, tudo
 * numa transação com o convite travado. Duas abas aceitando ao mesmo tempo: uma ganha, a outra vê
 * o convite já usado.
 */
export async function acceptInvite(
  sql: InviteSql,
  db: Db,
  input: AcceptInput,
): Promise<AcceptedInvite> {
  const open = await findOpenInvite(sql, db, input.token);
  if (open.email !== input.email.trim().toLowerCase()) {
    throw new ApiError('validation_failed', {
      detail: 'Este convite é para outro e-mail.',
      hint: 'Saia e entre com o e-mail que recebeu o convite.',
    });
  }
  if (await db.resolveAuthUser(input.authUserId)) throw alreadyHasAccount();

  // Membro de time só no Agentes 10+ (D-135): a conta pode ter descido depois do convite.
  const plan = await loadPlan(db, open.tenantId);
  requireTeamPlan(plan?.state.plan ?? null, 'admin');

  try {
    return await db.withTenant(open.tenantId, async (tx) => {
      const [locked] = await tx.query<{ id: string }>(
        `SELECT id FROM team_invites
          WHERE tenant_id = $1 AND id = $2
            AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at > now()
          FOR UPDATE`,
        [open.tenantId, open.id],
      );
      if (!locked) throw inviteLinkInvalid();
      // Quem foi removido antes volta na mesma linha (o e-mail é único na conta).
      const [user] = await tx.query<{ id: string }>(
        `INSERT INTO users (tenant_id, email, name, role, auth_user_id)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (tenant_id, lower(email)) DO UPDATE
           SET role = EXCLUDED.role, auth_user_id = EXCLUDED.auth_user_id,
               name = COALESCE(EXCLUDED.name, users.name), removed_at = NULL, updated_at = now()
           WHERE users.removed_at IS NOT NULL
         RETURNING id`,
        [open.tenantId, open.email, cleanName(input.name), open.role, input.authUserId],
      );
      // Sem linha: o e-mail já é de um membro ativo (convite antigo de quem já entrou).
      if (!user) throw inviteLinkInvalid();
      const userId = String(user.id);
      await tx.query(
        `INSERT INTO terms_acceptances (tenant_id, user_id, terms_version, accepted_at, context)
         VALUES ($1, $2, $3, now(), 'signup')`,
        [open.tenantId, userId, input.termsVersion],
      );
      await tx.query(
        `UPDATE team_invites SET accepted_at = now(), accepted_user_id = $3
          WHERE tenant_id = $1 AND id = $2`,
        [open.tenantId, open.id, userId],
      );
      return {
        tenantId: open.tenantId,
        userId,
        role: open.role,
        organizationName: open.organizationName,
      };
    });
  } catch (error) {
    // Índice único em `users.auth_user_id`: a pessoa criou conta própria no meio do caminho.
    if (isUniqueViolation(error)) throw alreadyHasAccount();
    throw error;
  }
}

// ---- Membros ----

type TargetRow = {
  id: string;
  role: TeamRole;
  auth_user_id: string | null;
  email: string;
  name: string | null;
  created_at: Date;
};

/** Membro ativo da conta pelo id interno. Outro tenant, removido ou inexistente: `404`. */
export async function findMember(db: Db, tenantId: string, userId: string): Promise<TargetRow> {
  if (!isUuid(userId)) throw memberNotFound();
  const [row] = await db.withTenant(tenantId, (tx) =>
    tx.query<TargetRow>(
      `SELECT id, role, auth_user_id, email, name, created_at FROM users
        WHERE tenant_id = $1 AND id = $2 AND removed_at IS NULL`,
      [tenantId, userId],
    ),
  );
  if (!row) throw memberNotFound();
  return row;
}

export async function updateMemberRole(
  db: Db,
  tenantId: string,
  userId: string,
  role: TeamInviteRole,
  viewerUserId: string,
): Promise<TeamMember> {
  const row = await db.withTenant(tenantId, async (tx) => {
    const [updated] = await tx.query<MemberRow & { auth_user_id: string | null }>(
      `UPDATE users SET role = $3, updated_at = now()
        WHERE tenant_id = $1 AND id = $2 AND removed_at IS NULL AND role <> 'owner'
        RETURNING id, email, name, role, created_at, auth_user_id`,
      [tenantId, userId, role],
    );
    // Rebaixado a membro (só lê): o que dava escrita sem passar pelo painel cai junto, ou seja,
    // as ferramentas de IA que autorizou, os tokens OAuth delas e as keys do CLI que aprovou.
    if (updated && role === 'member') {
      const authUserId = updated.auth_user_id ? String(updated.auth_user_id) : null;
      await revokeIssuedAccess(tx, tenantId, String(updated.id), authUserId);
    }
    return updated;
  });
  if (!row) throw memberNotFound();
  return memberBody(row, viewerUserId);
}

/** O membro ainda está no time (não foi removido)? */
export async function isActiveMember(db: Db, tenantId: string, userId: string): Promise<boolean> {
  if (!isUuid(userId)) return false;
  const [row] = await db.withTenant(tenantId, (tx) =>
    tx.query<{ id: string }>(
      'SELECT id FROM users WHERE tenant_id = $1 AND id = $2 AND removed_at IS NULL',
      [tenantId, userId],
    ),
  );
  return row !== undefined;
}

/**
 * Remove o membro: desliga o login da conta e derruba o acesso dele na hora (sessões do painel,
 * tokens OAuth das ferramentas de IA e as autorizações que ele deu).
 */
export async function removeMember(db: Db, tenantId: string, target: TargetRow): Promise<void> {
  const authUserId = target.auth_user_id ? String(target.auth_user_id) : null;
  await db.withTenant(tenantId, async (tx) => {
    const [row] = await tx.query<{ id: string }>(
      `UPDATE users SET removed_at = now(), auth_user_id = NULL, updated_at = now()
        WHERE tenant_id = $1 AND id = $2 AND removed_at IS NULL AND role <> 'owner'
        RETURNING id`,
      [tenantId, target.id],
    );
    if (!row) throw memberNotFound();
    await revokeIssuedAccess(tx, tenantId, String(target.id), authUserId);
    if (authUserId) {
      // Tabelas do Better Auth (schema `auth`, sem tenant): a identidade era só desta conta.
      await tx.query('DELETE FROM auth.sessions WHERE user_id = $1', [authUserId]);
    }
  });
}

/**
 * Derruba o acesso emitido para a pessoa fora do painel: autorizações e tokens OAuth do MCP e as
 * keys do `npx zapet login` que ela aprovou (credencial dela). As keys criadas no painel ficam:
 * são da integração da conta (o dono revoga em API keys, se quiser).
 */
async function revokeIssuedAccess(
  tx: TenantTx,
  tenantId: string,
  userId: string,
  authUserId: string | null,
): Promise<void> {
  await tx.query(
    `UPDATE mcp_authorizations SET revoked_at = now()
      WHERE tenant_id = $1 AND user_id = $2 AND revoked_at IS NULL`,
    [tenantId, userId],
  );
  await tx.query(
    `UPDATE api_keys SET revoked_at = now()
      WHERE tenant_id = $1 AND created_by = $2 AND source = 'cli' AND revoked_at IS NULL`,
    [tenantId, userId],
  );
  if (authUserId) {
    await tx.query('DELETE FROM auth.oauth_access_tokens WHERE user_id = $1', [authUserId]);
    await tx.query('DELETE FROM auth.oauth_refresh_tokens WHERE user_id = $1', [authUserId]);
  }
}

// ---- Erros ----

function inviteNotFound(): ApiError {
  return new ApiError('not_found', {
    detail: 'Convite não encontrado nesta conta.',
    hint: 'Confira o id na lista de convites do time.',
  });
}

function memberNotFound(): ApiError {
  return new ApiError('not_found', {
    detail: 'Membro não encontrado nesta conta.',
    hint: 'Confira o id na lista de membros do time.',
  });
}

export function inviteLinkInvalid(): ApiError {
  return new ApiError('not_found', {
    detail: 'Este link de convite não vale mais.',
    hint: 'Peça um convite novo para quem te convidou: o link vale uma vez e por pouco tempo.',
  });
}

function alreadyHasAccount(): ApiError {
  return new ApiError('validation_failed', {
    detail: 'Este e-mail já tem uma conta no Zapet.',
    hint: 'Por enquanto, cada e-mail entra em uma conta só. Peça o convite para outro e-mail.',
  });
}

function cleanName(name: string | null): string | null {
  const trimmed = name?.trim();
  return trimmed ? trimmed.slice(0, 200) : null;
}

function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === UNIQUE_VIOLATION
  );
}
