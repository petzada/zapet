// Papéis do time (F7-02, D-57, D-135), conferidos no SERVIDOR em toda rota de sessão que muda algo.
//
// - `owner` (dono): faz tudo, inclusive mudar o papel de quem é administrador.
// - `admin` (administrador): opera a conta (instâncias, keys, webhooks, agentes, links, marca) e
//   convida ou remove membros. Não convida nem remove outro administrador, nem mexe no dono.
// - `member` (membro): só consulta. Qualquer método que muda dado responde `403 permission_denied`.
//
// Membro de time só existe do Agentes 10 em diante (D-135): numa conta que desceu de degrau, quem
// não é dono recebe `402 plan_upgrade_required` em toda rota do painel até a conta subir de novo.
import { TEAM_ROLE_LABELS, type TeamInviteRole, type TeamRole } from '@zapet/contracts';
import {
  AGENCY_NAME,
  formatBRL,
  hasFeature,
  type PlanFeature,
  type PlanId,
  plansOf,
} from '@zapet/pricing';
import { ApiError } from '../errors.js';

/** O que uma rota pede de quem está na sessão. */
export type Permission =
  /** Ler: todo papel. */
  | 'read'
  /** Mudar dado da conta: dono e administrador. */
  | 'operate'
  /** Coisas que só o dono faz. */
  | 'owner';

const ALLOWED: Readonly<Record<Permission, readonly TeamRole[]>> = {
  read: ['owner', 'admin', 'member'],
  operate: ['owner', 'admin'],
  owner: ['owner'],
};

export function isTeamRole(value: unknown): value is TeamRole {
  return value === 'owner' || value === 'admin' || value === 'member';
}

export function can(role: TeamRole, permission: Permission): boolean {
  return ALLOWED[permission].includes(role);
}

/** `403 permission_denied` quando o papel não alcança a permissão pedida. */
export function requirePermission(role: TeamRole, permission: Permission): void {
  if (can(role, permission)) return;
  throw new ApiError('permission_denied', {
    detail:
      role === 'member'
        ? 'O seu papel no time (membro) só consulta: não muda nada na conta.'
        : `O seu papel no time (${TEAM_ROLE_LABELS[role]}) não permite esta ação: só quem é dono faz.`,
    hint: 'Peça a quem é dono ou administrador da conta para fazer esta mudança.',
  });
}

/** Papéis que `role` pode convidar, remover ou atribuir. */
export function manageableRoles(role: TeamRole): readonly TeamInviteRole[] {
  if (role === 'owner') return ['admin', 'member'];
  if (role === 'admin') return ['member'];
  return [];
}

/** `403` se `actor` não pode mexer em alguém com o papel `target`. */
export function requireManage(actor: TeamRole, target: TeamRole): void {
  if (target !== 'owner' && manageableRoles(actor).includes(target)) return;
  if (actor === 'member') requirePermission(actor, 'operate');
  throw new ApiError('permission_denied', {
    detail:
      target === 'owner'
        ? 'Ninguém muda nem remove quem é dono da conta.'
        : `O seu papel (${TEAM_ROLE_LABELS[actor]}) não convida, muda nem remove ${TEAM_ROLE_LABELS[target]}.`,
    hint:
      target === 'owner'
        ? 'O dono continua sendo quem criou a conta.'
        : 'Peça a quem é dono da conta para fazer esta mudança.',
  });
}

const PLAN_PATH = 'no painel, em Plano';

/** Membros de time: Agentes 10 e Agência (D-135). Abaixo, `402` com o plano que libera. */
export function requireTeamPlan(plan: PlanId | null, actor: TeamRole): void {
  if (plan !== null && hasFeature(plan, 'team_members')) return;
  const target = lowestPlanWith('team_members');
  throw new ApiError('plan_upgrade_required', {
    detail:
      actor === 'owner'
        ? 'O seu plano não tem membros de time.'
        : 'Esta conta não está mais num plano com membros de time.',
    hint:
      actor === 'owner'
        ? `Membros de time vêm a partir do ${target.name} (${target.price}/mês). Mude ${PLAN_PATH}.`
        : `Peça a quem é dono da conta para voltar ao ${target.name} ou maior.`,
  });
}

/** Marca própria no link de conexão: Agentes 3 em diante (D-135, D-14). */
export function requireBrandPlan(plan: PlanId | null): void {
  if (plan !== null && hasFeature(plan, 'branded_connect_link')) return;
  const target = lowestPlanWith('branded_connect_link');
  throw new ApiError('plan_upgrade_required', {
    detail: 'O seu plano não tem link de conexão com a sua marca.',
    hint: `Logo, cor e endereço próprio (sua-agencia.zapet.dev) no link de conexão vêm a partir do ${target.name} (${target.price}/mês). Mude ${PLAN_PATH}.`,
  });
}

/** Primeiro degrau com o recurso, com o preço para o texto. O Agência não tem preço (D-85). */
export function lowestPlanWith(feature: PlanFeature): { name: string; price: string } {
  const plan = plansOf('agents').find((p) => hasFeature(p.id, feature));
  if (plan) return { name: plan.name, price: formatBRL(plan.monthlyCents) };
  return { name: AGENCY_NAME, price: 'preço combinado' };
}
