// Convites do beta fechado (F2-14, D-97). A tabela `public.beta_invites` fica fechada para a
// aplicação; tudo passa pelas funções `SECURITY DEFINER` da migration 0012.
//
// O token do link só existe na resposta de `issueBetaInvite` (para ir no e-mail do convite);
// no banco fica o SHA-256 em hex. Nada aqui loga e-mail nem token.
import type postgres from 'postgres';

/** Validade padrão do link de convite: 30 dias. */
export const BETA_INVITE_TTL_SECONDS = 30 * 24 * 60 * 60;

/** Estado do convite de um link, visto por quem tenta se cadastrar com ele. */
export type BetaInviteStatus =
  | 'valid'
  | 'email_mismatch'
  | 'expired'
  | 'used'
  | 'revoked'
  | 'not_found';

const STATUSES: ReadonlySet<string> = new Set<BetaInviteStatus>([
  'valid',
  'email_mismatch',
  'expired',
  'used',
  'revoked',
  'not_found',
]);

/** Só o `unsafe` do postgres.js: serve a conexão da requisição do login e a do admin. */
export type InviteSql = Pick<postgres.Sql, 'unsafe'>;

export interface IssuedBetaInvite {
  inviteId: string;
  /** Token do link, mostrado só aqui. Vai no e-mail do convite, nunca em log. */
  token: string;
  expiresAt: Date;
}

/** Emite (ou reemite, revogando o anterior) o convite de um e-mail. Para o admin (F6-06). */
export async function issueBetaInvite(
  sql: InviteSql,
  input: { email: string; ttlSeconds?: number },
): Promise<IssuedBetaInvite> {
  const token = generateInviteToken();
  const [row] = await sql.unsafe(
    'SELECT invite_id, expires_at FROM app.issue_beta_invite($1, $2, $3)',
    [
      input.email.trim().toLowerCase(),
      await hashInviteToken(token),
      Math.trunc(input.ttlSeconds ?? BETA_INVITE_TTL_SECONDS),
    ],
  );
  if (!row) throw new Error('db: issue_beta_invite sem resultado');
  return {
    inviteId: String(row.invite_id),
    token,
    expiresAt: new Date(row.expires_at as string),
  };
}

/**
 * Estado do convite do link. Com `email`, confere se é o e-mail convidado; sem ele (Google,
 * antes do OAuth), só se o link vale.
 */
export async function checkBetaInvite(
  sql: InviteSql,
  input: { token: string; email: string | null },
): Promise<BetaInviteStatus> {
  if (!isPlausibleToken(input.token)) return 'not_found';
  const [row] = await sql.unsafe('SELECT app.check_beta_invite($1, $2) AS status', [
    await hashInviteToken(input.token),
    input.email?.trim().toLowerCase() ?? null,
  ]);
  const status = String(row?.status);
  return STATUSES.has(status) ? (status as BetaInviteStatus) : 'not_found';
}

/** O e-mail tem convite em aberto e dentro da validade? */
export async function hasOpenBetaInvite(sql: InviteSql, email: string): Promise<boolean> {
  const [row] = await sql.unsafe('SELECT app.has_open_beta_invite($1) AS ok', [
    email.trim().toLowerCase(),
  ]);
  return row?.ok === true;
}

/**
 * A identidade de login já usou um convite do beta? É a trava da conta própria (o 1º login cria
 * o tenant): quem entrou só por convite de time não ganha conta própria no beta fechado.
 */
export async function hasAcceptedBetaInvite(sql: InviteSql, authUserId: string): Promise<boolean> {
  const [row] = await sql.unsafe('SELECT app.has_accepted_beta_invite($1) AS ok', [authUserId]);
  return row?.ok === true;
}

/** Marca como usado o convite em aberto do e-mail. `false` se não havia convite. */
export async function acceptBetaInvite(
  sql: InviteSql,
  input: { email: string; authUserId: string },
): Promise<boolean> {
  const [row] = await sql.unsafe('SELECT app.accept_beta_invite($1, $2) AS ok', [
    input.email.trim().toLowerCase(),
    input.authUserId,
  ]);
  return row?.ok === true;
}

/** 32 bytes aleatórios em base64url (43 caracteres). */
export function generateInviteToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** SHA-256 do token em hex, como fica no banco. */
export async function hashInviteToken(token: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

const TOKEN = /^[A-Za-z0-9_-]{20,100}$/;

function isPlausibleToken(token: string): boolean {
  return TOKEN.test(token);
}
