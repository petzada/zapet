// Conta criada no 1º login (D-13, D-80, D-93.16): tenant, membro dono ligado à identidade de
// login, projeto padrão e o aceite dos termos com versão e data. Tudo numa transação de tenant,
// com a RLS valendo (D-56, D-121).
import type { Db, ResolvedAuthUser, TenantTx } from './client.js';

/** Nome do projeto que todo cadastro ganha (D-80). */
export const DEFAULT_PROJECT_NAME = 'Projeto padrão';

export type TermsContext = 'signup' | 'checkout' | 'reacceptance';

export interface ProvisionInput {
  /** Id da identidade de login (`auth.users.id`). */
  authUserId: string;
  /** E-mail da identidade de login. */
  email: string;
  /** Só com e-mail verificado o aceite pendente do cadastro é procurado pelo e-mail. */
  emailVerified: boolean;
  name?: string | null;
  /** Id do aceite pendente que veio no cookie do cadastro (fluxo do Google). */
  consentId?: string | null;
  /**
   * Aceite dado agora, já logado (quando não há aceite pendente do cadastro). Sem ele e sem
   * aceite pendente, a conta não é criada: o painel pede o aceite antes.
   */
  acceptNow?: { termsVersion: string } | null;
}

export interface AccountSummary {
  tenantId: string;
  userId: string;
  role: ResolvedAuthUser['role'];
  tenantStatus: ResolvedAuthUser['tenantStatus'];
  defaultProjectId: string | null;
  /** Versão do aceite mais recente, ou `null` se nunca aceitou. */
  termsVersion: string | null;
  termsAcceptedAt: Date | null;
}

export type ProvisionResult =
  | { status: 'existing'; account: AccountSummary }
  | { status: 'created'; account: AccountSummary }
  | { status: 'needs_terms' };

const UNIQUE_VIOLATION = '23505';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Garante a conta da identidade de login. Idempotente: se a conta já existe, só devolve.
 * Duas chamadas ao mesmo tempo para a mesma pessoa criam uma conta só (índice único em
 * `users.auth_user_id`); a perdedora desfaz tudo e devolve a da vencedora.
 */
export async function provisionAccount(db: Db, input: ProvisionInput): Promise<ProvisionResult> {
  const existing = await loadAccount(db, input.authUserId);
  if (existing) return { status: 'existing', account: existing };

  const tenantId = crypto.randomUUID();
  try {
    const created = await db.withTenant(tenantId, async (tx) => {
      const consent = await takeConsent(tx, input);
      if (!consent) return null;

      const tenantName = displayName(input);
      await tx.query('INSERT INTO tenants (id, name) VALUES ($1, $2)', [tenantId, tenantName]);
      const [user] = await tx.query<{ id: string }>(
        `INSERT INTO users (tenant_id, email, name, role, auth_user_id)
         VALUES ($1, $2, $3, 'owner', $4) RETURNING id`,
        [tenantId, input.email.toLowerCase(), cleanName(input.name), input.authUserId],
      );
      const userId = String(user?.id);
      const [project] = await tx.query<{ id: string }>(
        'INSERT INTO projects (tenant_id, name, is_default) VALUES ($1, $2, true) RETURNING id',
        [tenantId, DEFAULT_PROJECT_NAME],
      );
      await tx.query(
        `INSERT INTO terms_acceptances (tenant_id, user_id, terms_version, accepted_at, context)
         VALUES ($1, $2, $3, $4, 'signup')`,
        [tenantId, userId, consent.termsVersion, consent.acceptedAt],
      );
      return {
        tenantId,
        userId,
        role: 'owner',
        tenantStatus: 'active',
        defaultProjectId: String(project?.id),
        termsVersion: consent.termsVersion,
        termsAcceptedAt: consent.acceptedAt,
      } satisfies AccountSummary;
    });
    if (!created) return { status: 'needs_terms' };
    return { status: 'created', account: created };
  } catch (error) {
    if (!isUniqueViolation(error)) throw error;
    const winner = await loadAccount(db, input.authUserId);
    if (!winner) throw error;
    return { status: 'existing', account: winner };
  }
}

/** Conta da identidade de login, com projeto padrão e último aceite. `null` se não tem. */
export async function loadAccount(db: Db, authUserId: string): Promise<AccountSummary | null> {
  const resolved = await db.resolveAuthUser(authUserId);
  if (!resolved) return null;
  return db.withTenant(resolved.tenantId, async (tx) => {
    const [project] = await tx.query<{ id: string }>(
      'SELECT id FROM projects WHERE tenant_id = $1 AND is_default LIMIT 1',
      [resolved.tenantId],
    );
    const [terms] = await tx.query<{ terms_version: string; accepted_at: Date }>(
      `SELECT terms_version, accepted_at FROM terms_acceptances
        WHERE tenant_id = $1 AND user_id = $2
        ORDER BY accepted_at DESC, created_at DESC LIMIT 1`,
      [resolved.tenantId, resolved.userId],
    );
    return {
      tenantId: resolved.tenantId,
      userId: resolved.userId,
      role: resolved.role,
      tenantStatus: resolved.tenantStatus,
      defaultProjectId: project ? String(project.id) : null,
      termsVersion: terms ? terms.terms_version : null,
      termsAcceptedAt: terms ? new Date(terms.accepted_at) : null,
    };
  });
}

/** Grava um aceite novo de quem já tem conta (versão nova dos termos ou checkout). */
export async function recordTermsAcceptance(
  db: Db,
  account: Pick<AccountSummary, 'tenantId' | 'userId'>,
  termsVersion: string,
  context: TermsContext,
): Promise<void> {
  await db.withTenant(account.tenantId, (tx) =>
    tx.query(
      `INSERT INTO terms_acceptances (tenant_id, user_id, terms_version, accepted_at, context)
       VALUES ($1, $2, $3, now(), $4)`,
      [account.tenantId, account.userId, termsVersion, context],
    ),
  );
}

async function takeConsent(
  tx: TenantTx,
  input: ProvisionInput,
): Promise<{ termsVersion: string; acceptedAt: Date } | null> {
  if (input.acceptNow) {
    const [row] = await tx.query<{ now: Date }>('SELECT now() AS now');
    return {
      termsVersion: input.acceptNow.termsVersion,
      acceptedAt: new Date(row?.now ?? Date.now()),
    };
  }
  const email = input.emailVerified ? input.email : null;
  const consentId = input.consentId && UUID.test(input.consentId) ? input.consentId : null;
  if (!email && !consentId) return null;
  const [row] = await tx.query<{ terms_version: string; accepted_at: Date }>(
    'SELECT terms_version, accepted_at FROM app.claim_signup_consent($1, $2, $3)',
    [input.authUserId, email, consentId],
  );
  if (!row) return null;
  return { termsVersion: row.terms_version, acceptedAt: new Date(row.accepted_at) };
}

function cleanName(name: string | null | undefined): string | null {
  const trimmed = name?.trim();
  return trimmed ? trimmed.slice(0, 200) : null;
}

function displayName(input: ProvisionInput): string {
  return (cleanName(input.name) ?? input.email).slice(0, 200);
}

function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === UNIQUE_VIOLATION
  );
}
