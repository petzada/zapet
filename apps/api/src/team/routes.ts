// Membros de time no painel (F7-02, D-135, D-57), em `/dashboard/team`, pela sessão do painel.
// Contrato em `@zapet/contracts` (`dashboard-team.ts`).
//
// - `GET    /dashboard/team`                     → membros e convites em aberto
// - `POST   /dashboard/team/invites`             → convida por e-mail (link de uso único, 48 h)
// - `POST   /dashboard/team/invites/:id/revoke`  → cancela o convite
// - `PATCH  /dashboard/team/members/:id`         → troca o papel (só o dono)
// - `DELETE /dashboard/team/members/:id`         → remove e derruba as sessões da pessoa
//
// Só Agentes 10 e Agência (`402 plan_upgrade_required` abaixo, com o plano que libera). O papel é
// conferido aqui, no servidor: membro só lê; administrador convida e remove membros; dono faz tudo.
import {
  TEAM_ROLE_LABELS,
  type TeamBody,
  type TeamInviteCreatedBody,
  type TeamMemberUpdateRequest,
} from '@zapet/contracts';
import { type Db, loadPlan } from '@zapet/db';
import { mailerFromEnv } from '@zapet/emails';
import { type Context, Hono } from 'hono';
import { authConfigFromEnv } from '../auth/config.js';
import { type DashboardEnv, dashboardSession } from '../dashboard/session.js';
import type { Env } from '../env.js';
import { ApiError } from '../errors.js';
import { fromPublicId } from '../ids.js';
import { manageableRoles, requireManage, requirePermission, requireTeamPlan } from './roles.js';
import {
  createInvite,
  findMember,
  loadTeam,
  normalizeInviteEmail,
  parseInviteRole,
  removeMember,
  revokeInvite,
  updateMemberRole,
} from './store.js';

/** O que vai no e-mail do convite. O link é uma credencial: nunca vai para log. */
export interface TeamInviteMessage {
  readonly to: string;
  readonly url: string;
  readonly inviterName: string;
  readonly organization: string;
  readonly roleLabel: string;
  readonly expiresAt: Date;
}

/** Manda o e-mail do convite. Sem configuração de e-mail, recusa (o convite continua valendo). */
export type TeamInviteSender = (message: TeamInviteMessage, env: Env) => Promise<void>;

export interface TeamRoutesOptions {
  /** Envio do convite. Padrão: o mesmo envio do link mágico (MillionSend, `packages/emails`). */
  readonly sendInvite?: TeamInviteSender;
  /** Falha no envio do convite: só o nome do erro (nunca e-mail ou link). */
  readonly onEmailError?: (errorName: string) => void;
}

/** Envio de produção: o `Mailer` do link mágico, com o modelo `team_invite`. */
export const sendInviteFromEnv: TeamInviteSender = async (message, env) => {
  const mailer = mailerFromEnv(env);
  if (!mailer) throw new Error('team: e-mail não configurado');
  await mailer.send('team_invite', message.to, {
    email: message.to,
    url: message.url,
    inviterName: message.inviterName,
    organization: message.organization,
    roleLabel: message.roleLabel,
    expiresAt: message.expiresAt,
  });
};

export function teamRoutes(options: TeamRoutesOptions = {}): Hono<DashboardEnv> {
  const app = new Hono<DashboardEnv>();
  const send = options.sendInvite ?? sendInviteFromEnv;

  // Leitura para todo papel; cada escrita confere o papel abaixo (`mutate: 'read'` deixa passar).
  app.use(dashboardSession({ originHint: 'Gerencie o time pelo painel.', mutate: 'read' }));
  // Toda rota do time exige o degrau com membros (D-135), inclusive para o dono.
  app.use(async (c, next) => {
    await requireTeam(c.get('db'), c.get('tenantId'), c.get('role'));
    await next();
  });

  app.get('/', async (c) => {
    const team = await loadTeam(c.get('db'), c.get('tenantId'), c.get('userId'));
    const body: TeamBody = {
      role: c.get('role'),
      can_invite: manageableRoles(c.get('role')),
      ...team,
    };
    return noStore(c, body);
  });

  app.post('/invites', async (c) => {
    const role = c.get('role');
    requirePermission(role, 'operate');
    const body = await readJson(c.req.raw);
    const email = normalizeInviteEmail(body.email);
    const inviteRole = parseInviteRole(body.role);
    requireManage(role, inviteRole);
    const created = await createInvite(c.get('db'), c.get('tenantId'), {
      email,
      role: inviteRole,
      invitedBy: c.get('userId'),
    });
    const url = inviteUrl(c, created.token);
    let emailSent = true;
    try {
      await send(
        {
          to: email,
          url,
          inviterName: created.inviterName,
          organization: created.organizationName,
          roleLabel: TEAM_ROLE_LABELS[inviteRole],
          expiresAt: new Date(created.invite.expires_at),
        },
        c.env ?? ({} as Env),
      );
    } catch (error) {
      emailSent = false;
      options.onEmailError?.(error instanceof Error ? error.name : typeof error);
    }
    const response: TeamInviteCreatedBody = { ...created.invite, url, email_sent: emailSent };
    return noStore(c, response, 201);
  });

  app.post('/invites/:id/revoke', async (c) => {
    requirePermission(c.get('role'), 'operate');
    const id = fromPublicId('tinv', c.req.param('id')) ?? '';
    return noStore(c, await revokeInvite(c.get('db'), c.get('tenantId'), id));
  });

  app.patch('/members/:id', async (c) => {
    // Trocar papel é do dono: promover a administrador dá poder de convidar.
    requirePermission(c.get('role'), 'owner');
    const body = (await readJson(c.req.raw)) as Partial<TeamMemberUpdateRequest>;
    const role = parseInviteRole(body.role);
    const id = memberId(c);
    const target = await findMember(c.get('db'), c.get('tenantId'), id);
    requireManage(c.get('role'), target.role);
    const updated = await updateMemberRole(
      c.get('db'),
      c.get('tenantId'),
      id,
      role,
      c.get('userId'),
    );
    return noStore(c, updated);
  });

  app.delete('/members/:id', async (c) => {
    requirePermission(c.get('role'), 'operate');
    const id = memberId(c);
    if (id === c.get('userId')) {
      throw new ApiError('validation_failed', {
        detail: 'Você não pode remover a si mesmo do time.',
        hint: 'Peça a quem é dono da conta para remover você.',
      });
    }
    const target = await findMember(c.get('db'), c.get('tenantId'), id);
    requireManage(c.get('role'), target.role);
    await removeMember(c.get('db'), c.get('tenantId'), target);
    return c.body(null, 204);
  });

  return app;
}

async function requireTeam(db: Db, tenantId: string, role: DashboardEnv['Variables']['role']) {
  const plan = await loadPlan(db, tenantId);
  requireTeamPlan(plan?.state.plan ?? null, role);
}

function memberId(c: Context<DashboardEnv>): string {
  return fromPublicId('usr', c.req.param('id')) ?? '';
}

/**
 * Link do convite: a Entrada do painel com `?convite=` (`entrada.html`, quadro 07). Origem do
 * painel: `EMAIL_APP_URL`, ou a primeira origem confiável do login que não é a da API.
 */
function inviteUrl(c: Context<DashboardEnv>, token: string): string {
  const configured = c.env?.EMAIL_APP_URL?.trim();
  const auth = authConfigFromEnv(c.env, c.req.url);
  const panel =
    configured ||
    auth?.trustedOrigins.find((origin) => origin !== auth.baseURL) ||
    new URL(c.req.url).origin;
  const url = new URL('/entrar', panel.replace(/\/+$/, ''));
  url.searchParams.set('convite', token);
  return url.toString();
}

function noStore(c: Context<DashboardEnv>, body: unknown, status: 200 | 201 = 200): Response {
  c.header('Cache-Control', 'no-store');
  return c.json(body, status);
}

export async function readJson(request: Request): Promise<Record<string, unknown>> {
  const body: unknown = await request.json().catch(() => undefined);
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw new ApiError('invalid_request', {
      detail: 'O corpo da requisição precisa ser um objeto JSON.',
      hint: 'Envie `Content-Type: application/json`.',
    });
  }
  return body as Record<string, unknown>;
}
