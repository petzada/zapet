// Portão comum das rotas do painel (`/dashboard/*`): sessão do Better Auth (F2-01) → conta.
// Usado por projetos (F2-02) e API keys (F2-03). Nenhuma key de API passa por aqui: quem mexe na
// conta pelo painel é sempre a sessão.
//
// - Sem login configurado, a rota não existe (`404 not_found`, como `/auth/*`).
// - Método que muda dado só vem da origem do painel (barreira contra CSRF com cookie).
// - Sem sessão, ou sessão sem conta: `401 invalid_api_key`.
// - Papel (F7-02): todo método que muda dado confere o papel de quem está na sessão no servidor
//   (`mutate`, padrão `operate`: dono e administrador). Membro só lê: `403 permission_denied`.
// - Quem não é dono só entra numa conta com membros de time no plano (Agentes 10+, D-135); se a
//   conta desceu de degrau, `402 plan_upgrade_required` em toda rota.
import type { TeamRole } from '@zapet/contracts';
import { createDb, type Db, loadAccount, loadPlan } from '@zapet/db';
import type { MiddlewareHandler } from 'hono';
import postgres from 'postgres';
import { createAuth } from '../auth/better-auth.js';
import { authConfigFromEnv } from '../auth/config.js';
import { unconfiguredMailer } from '../auth/mailer.js';
import type { Env } from '../env.js';
import { ApiError } from '../errors.js';
import { type Permission, requirePermission, requireTeamPlan } from '../team/roles.js';

export interface DashboardVariables {
  requestId: string;
  /** Banco da requisição, já aberto; fecha sozinho ao fim dela. */
  db: Db;
  tenantId: string;
  /** E-mail de quem está na sessão (o "Autorizado como ..." do login do CLI, F5-02). */
  userEmail: string;
  /** Membro da conta (`public.users.id`) e o papel dele no time (F7-02). */
  userId: string;
  role: TeamRole;
  /** Identidade de login (`auth.users.id`). */
  authUserId: string;
}

export type DashboardEnv = { Bindings: Env; Variables: DashboardVariables };

export interface DashboardSessionOptions {
  /** `hint` do erro de origem, ex.: "Gerencie os projetos pelo painel." */
  readonly originHint: string;
  /**
   * Papel exigido nos métodos que mudam dado (POST, PATCH, PUT, DELETE). Padrão `operate` (dono e
   * administrador). As rotas que conferem papel por conta própria passam `read`.
   */
  readonly mutate?: Permission;
}

/** Conexões por requisição: o pool de verdade é o Hyperdrive. */
const MAX_CONNECTIONS = 2;
const MUTATING = new Set(['POST', 'PATCH', 'PUT', 'DELETE']);

export function dashboardSession(
  options: DashboardSessionOptions,
): MiddlewareHandler<DashboardEnv> {
  return async (c, next) => {
    const config = authConfigFromEnv(c.env, c.req.url);
    if (!config) throw routeNotFound(c.req.method, c.req.path);

    if (MUTATING.has(c.req.method)) {
      const origin = c.req.header('Origin');
      if (!origin || !config.trustedOrigins.includes(origin)) {
        throw new ApiError('invalid_request', {
          detail: 'A origem da requisição não é o painel do Zapet.',
          hint: options.originHint,
        });
      }
    }

    const sql = postgres(config.connectionString, {
      max: MAX_CONNECTIONS,
      fetch_types: false,
      onnotice: false,
    }) as unknown as postgres.Sql;
    const db = createDb({ sql });
    try {
      const auth = createAuth({ config, sql, db, mailer: unconfiguredMailer });
      const session = await auth.api.getSession({ headers: c.req.raw.headers });
      if (!session) {
        throw new ApiError('invalid_api_key', {
          detail: 'Sessão ausente ou expirada.',
          hint: 'Entre de novo pelo painel.',
        });
      }
      const account = await loadAccount(db, session.user.id);
      if (!account) {
        throw new ApiError('invalid_api_key', {
          detail: 'Esta sessão ainda não tem conta no Zapet.',
          hint: 'Abra o painel e aceite os termos de uso para criar a conta.',
        });
      }
      if (account.role !== 'owner') {
        const plan = await loadPlan(db, account.tenantId);
        requireTeamPlan(plan?.state.plan ?? null, account.role);
      }
      if (MUTATING.has(c.req.method)) requirePermission(account.role, options.mutate ?? 'operate');
      c.set('db', db);
      c.set('tenantId', account.tenantId);
      c.set('userEmail', session.user.email);
      c.set('userId', account.userId);
      c.set('role', account.role);
      c.set('authUserId', session.user.id);
      await next();
    } finally {
      const closing = db.end();
      const ctx = executionContext(c);
      if (ctx) ctx.waitUntil(closing);
      else await closing;
    }
  };
}

interface WaitUntil {
  waitUntil(promise: Promise<unknown>): void;
}

/** `executionCtx` do Worker, ou `null` fora dele (testes com `app.request`). */
export function executionContext(c: { readonly executionCtx: WaitUntil }): WaitUntil | null {
  try {
    return c.executionCtx;
  } catch {
    return null;
  }
}

function routeNotFound(method: string, path: string): ApiError {
  return new ApiError('not_found', {
    detail: `A rota ${method} ${path} não existe.`,
    hint: 'Confira o método e o caminho na referência da API: https://docs.zapet.dev',
  });
}
