// Convites do beta fechado (F2-14, D-97): quem pode criar conta.
//
// - Cadastro aberto (flag global `signup.open` ligada, no lançamento: F7-06): todos.
// - Cadastro fechado (padrão do beta): só quem tem convite em aberto para o próprio e-mail.
//   O link do convite (`?convite=<token>`) vale só para o e-mail convidado.
//
// A trava de verdade fica na criação da identidade de login (hook `user.create.before` do Better
// Auth, em `auth/better-auth.ts`): vale para o link mágico e para o Google, e também para o login
// (`/auth/sign-in/magic-link`), que criaria a conta de quem não tem. As rotas de cadastro conferem
// antes, para recusar com uma resposta clara e não mandar link mágico a quem não pode entrar.
//
// A flag usa o mecanismo de `@zapet/flags` (D-109): a definição fica no código e muda por PR
// (D-110). Ela é global, não de tenant: quem se cadastra ainda não tem tenant. Por isso só os
// alcances `off` e `on` fazem sentido aqui; `internal` e `tenants` contam como fechado.
import {
  acceptBetaInvite,
  checkBetaInvite,
  type Db,
  hasAcceptedBetaInvite,
  hasOpenBetaInvite,
  type InviteSql,
  loadAccount,
  type ProvisionInput,
  type ProvisionResult,
  provisionAccount,
} from '@zapet/db';
import { createFlags, type FlagDefinitions } from '@zapet/flags';
import { ApiError } from '../errors.js';
import { hasOpenTeamInvite } from '../team/store.js';

/** Flag global que abre o cadastro para todos (F7-06). */
export const SIGNUP_OPEN_FLAG = 'signup.open';

export type SignupFlagDefinitions = FlagDefinitions & {
  readonly [SIGNUP_OPEN_FLAG]: FlagDefinitions[string];
};

/** Catálogo da fatia. Abrir o cadastro no lançamento é trocar `off` por `on` num PR. */
export const SIGNUP_FLAGS = {
  [SIGNUP_OPEN_FLAG]: {
    description:
      'F2-14 (D-97): cadastro aberto para todos. Desligada no beta fechado, em que só entra quem tem convite por e-mail; liga no lançamento aberto (F7-06).',
    rollout: { mode: 'off' },
  },
} as const satisfies SignupFlagDefinitions;

/** Escopo fixo da consulta: a flag é global, não depende de tenant. */
const GLOBAL_SCOPE = 'global';

/** O cadastro está aberto para todos? Na dúvida (flag ausente ou parcial), fechado. */
export function isSignupOpen(definitions: SignupFlagDefinitions = SIGNUP_FLAGS): boolean {
  if (definitions[SIGNUP_OPEN_FLAG]?.rollout.mode !== 'on') return false;
  return createFlags({ internalTenantIds: [], definitions }).isEnabled(
    SIGNUP_OPEN_FLAG,
    GLOBAL_SCOPE,
  );
}

/** Por que o cadastro foi recusado. */
export type SignupRefusal =
  /** Cadastro fechado e o e-mail não tem convite. */
  | 'invite_required'
  /** O link é de convite para outro e-mail. */
  | 'invite_email_mismatch'
  /** O link não vale mais (vencido, já usado, reemitido) ou não existe. */
  | 'invite_invalid';

export type SignupCheck = { readonly ok: true } | { readonly ok: false; reason: SignupRefusal };

/**
 * Confere se o cadastro pode seguir. `email` `null` é o Google antes do OAuth: aí só o link é
 * conferido, e o e-mail é travado depois, na criação da conta.
 */
export async function checkSignup(
  sql: InviteSql,
  input: { open: boolean; email: string | null; inviteToken: string | null | undefined },
): Promise<SignupCheck> {
  if (input.open) return { ok: true };
  const token = input.inviteToken?.trim();
  if (token) {
    const status = await checkBetaInvite(sql, { token, email: input.email });
    if (status === 'valid') return { ok: true };
    if (status === 'email_mismatch') return { ok: false, reason: 'invite_email_mismatch' };
    return { ok: false, reason: 'invite_invalid' };
  }
  if (input.email && (await hasOpenBetaInvite(sql, input.email))) return { ok: true };
  return { ok: false, reason: 'invite_required' };
}

/**
 * A identidade de login com este e-mail pode ser criada agora? Também quem tem convite de time em
 * aberto (F7-02): a pessoa entra na conta de quem convidou, sem criar a própria.
 */
export async function canCreateUser(
  sql: InviteSql,
  input: { open: boolean; email: string },
): Promise<boolean> {
  if (input.open || (await hasOpenBetaInvite(sql, input.email))) return true;
  return hasOpenTeamInvite(sql, input.email);
}

/**
 * A identidade de login pode ganhar conta própria (tenant com ela de dona)? No beta fechado, só
 * quem usou um convite do beta. A identidade criada por convite de time (F7-02) serve para entrar
 * na conta de quem convidou: removida do time, ou sem nunca aceitar o convite, ela não vira conta
 * nova sozinha.
 *
 * Convite do beta em aberto para o e-mail (verificado) também vale, e é consumido aqui: é o caso
 * de quem já tinha a identidade (ex.: membro removido) e depois recebeu o convite do beta.
 */
export async function canOwnAccount(
  sql: InviteSql,
  input: { open: boolean; authUserId: string; email: string; emailVerified: boolean },
): Promise<boolean> {
  if (input.open) return true;
  if (await hasAcceptedBetaInvite(sql, input.authUserId)) return true;
  if (!input.emailVerified) return false;
  if (await acceptBetaInvite(sql, { email: input.email, authUserId: input.authUserId }))
    return true;
  // Corrida entre o 1º login e o `GET /auth/me`: o outro pode ter acabado de consumir o convite.
  return hasAcceptedBetaInvite(sql, input.authUserId);
}

/** Resultado do 1º login com a trava do beta: `not_invited` quando a conta própria não pode nascer. */
export type GatedProvisionResult = ProvisionResult | { status: 'not_invited' };

/**
 * `provisionAccount` com a trava do beta: quem já tem conta segue; conta nova só com
 * `canOwnAccount`. Todo caminho que cria conta no login passa por aqui.
 */
export async function provisionGatedAccount(
  sql: InviteSql,
  db: Db,
  open: boolean,
  input: ProvisionInput,
): Promise<GatedProvisionResult> {
  const existing = await loadAccount(db, input.authUserId);
  if (existing) return { status: 'existing', account: existing };
  const allowed = await canOwnAccount(sql, {
    open,
    authUserId: input.authUserId,
    email: input.email,
    emailVerified: input.emailVerified,
  });
  if (!allowed) return { status: 'not_invited' };
  return provisionAccount(db, input);
}

/**
 * Header com o motivo da recusa, para o painel escolher a tela sem ler o `detail` (mesmo padrão
 * do `Zapet-Waitlist-Error` da F1-03). As rotas são internas do painel, fora da API pública: o
 * `code` continua o `validation_failed` do catálogo fechado (D-21).
 */
export const SIGNUP_ERROR_HEADER = 'Zapet-Signup-Error';

/** Recusa do cadastro: `422 validation_failed` (D-21), com o motivo em `Zapet-Signup-Error`. */
export class SignupError extends ApiError {
  readonly reason: SignupRefusal;

  constructor(reason: SignupRefusal, init: { detail: string; hint: string }) {
    super('validation_failed', init);
    this.reason = reason;
  }
}

/** Recusa do cadastro em problem+json (`422 validation_failed`, D-21). */
export function signupRefused(reason: SignupRefusal): SignupError {
  switch (reason) {
    case 'invite_email_mismatch':
      return new SignupError(reason, {
        detail: 'Este convite é para outro e-mail.',
        hint: 'Use o e-mail que recebeu o convite, ou peça um convite para este e-mail.',
      });
    case 'invite_invalid':
      return new SignupError(reason, {
        detail: 'Este link de convite não vale mais.',
        hint: 'Abra o link do convite mais recente que você recebeu, ou peça um convite novo.',
      });
    case 'invite_required':
      return new SignupError(reason, {
        detail: 'O cadastro do Zapet está fechado no beta: só entra quem recebeu convite.',
        hint: 'Peça um convite: a gente avisa por e-mail quando abrir uma vaga.',
      });
  }
}
