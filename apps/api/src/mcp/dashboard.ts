// Ferramentas de IA no painel (F5-03, D-94), em `/dashboard/mcp`, pela sessão do painel (nunca
// por API key). Contrato em `@zapet/contracts` (`dashboard-mcp.ts`).
//
// - `GET  /dashboard/mcp/authorize?<query do OAuth>`  → quem pede e os projetos para escolher.
// - `POST /dashboard/mcp/authorize`                   → grava projeto e modo e consente (ou cancela).
// - `GET  /dashboard/mcp/authorizations?project_id=`  → ferramentas conectadas.
// - `POST /dashboard/mcp/authorizations/:id/revoke`   → desconecta na hora.
//
// Dono e admin veem e desconectam as ferramentas de todos da conta; membro, só as próprias.
import type {
  McpAuthorizationBody,
  McpAuthorizationListBody,
  McpAuthorizeInfoBody,
  McpAuthorizeProjectBody,
  McpAuthorizeRequest,
  McpAuthorizeResultBody,
} from '@zapet/contracts';
import { type Db, loadPlan, type ResolvedAuthUser } from '@zapet/db';
import { type Context, Hono, type MiddlewareHandler } from 'hono';
import type { Auth } from '../auth/better-auth.js';
import { executionContext } from '../dashboard/session.js';
import type { Env } from '../env.js';
import { ApiError } from '../errors.js';
import { fromPublicId, toPublicId } from '../ids.js';
import { requirePermission, requireTeamPlan } from '../team/roles.js';
import { openAuthInstance } from './auth-instance.js';
import {
  createPendingAuthorization,
  discardPendingAuthorization,
  listAuthorizations,
  type McpAuthorization,
  type McpMode,
  revokeAuthorization,
} from './store.js';

interface McpDashboardVariables {
  requestId: string;
  db: Db;
  auth: Auth;
  account: ResolvedAuthUser;
  authSessionId: string;
  userEmail: string;
}

type McpDashboardEnv = { Bindings: Env; Variables: McpDashboardVariables };

const MUTATING = new Set(['POST', 'PATCH', 'PUT', 'DELETE']);
const MAX_OAUTH_QUERY_LENGTH = 8_192;

export function mcpDashboardRoutes(): Hono<McpDashboardEnv> {
  const app = new Hono<McpDashboardEnv>();
  app.use(session());

  app.get('/authorize', async (c) => {
    const query = new URL(c.req.url).searchParams;
    const clientId = query.get('client_id');
    if (!clientId) throw invalidOAuthQuery();
    const db = c.get('db');
    const account = c.get('account');
    const [client, projects] = await db.withTenant(account.tenantId, async (tx) => {
      const [row] = await tx.query<{ name: string | null }>(
        'SELECT name FROM auth.oauth_clients WHERE client_id = $1 AND disabled IS NOT TRUE',
        [clientId],
      );
      const rows = await tx.query<{ id: string; name: string; is_default: boolean }>(
        `SELECT id, name, is_default FROM projects WHERE tenant_id = $1
          ORDER BY is_default DESC, created_at, id`,
        [account.tenantId],
      );
      return [row, rows] as const;
    });
    if (!client) throw invalidOAuthQuery();
    const body: McpAuthorizeInfoBody = {
      client_id: clientId,
      client_name: client.name,
      user_email: c.get('userEmail'),
      projects: projects.map(
        (p): McpAuthorizeProjectBody => ({
          id: toPublicId('proj', String(p.id)),
          name: p.name,
          is_default: p.is_default,
        }),
      ),
      default_mode: 'test',
      account_status: account.tenantStatus === 'suspended' ? 'suspended' : 'active',
    };
    return send(c, body);
  });

  app.post('/authorize', async (c) => {
    const input = await readAuthorize(c.req.raw);
    const account = c.get('account');
    const db = c.get('db');
    let pendingId: string | null = null;
    if (input.accept) {
      const projectId = await requireProject(db, account.tenantId, input.projectId);
      const clientId = new URLSearchParams(input.oauthQuery).get('client_id');
      if (!clientId) throw invalidOAuthQuery();
      const [client] = await db.withTenant(account.tenantId, (tx) =>
        tx.query<{ name: string | null }>(
          'SELECT name FROM auth.oauth_clients WHERE client_id = $1 AND disabled IS NOT TRUE',
          [clientId],
        ),
      );
      if (!client) throw invalidOAuthQuery();
      const pending = await createPendingAuthorization(db, account.tenantId, {
        userId: account.userId,
        authSessionId: c.get('authSessionId'),
        projectId,
        mode: input.mode,
        clientId,
        clientName: client.name,
      });
      pendingId = pending.id;
    }
    let redirectUrl: string;
    try {
      redirectUrl = await consent(c, input.accept, input.oauthQuery);
    } catch (error) {
      // Pedido OAuth expirado ou adulterado: a escolha não fica esperando um código que não sai.
      if (pendingId) await discardPendingAuthorization(db, account.tenantId, pendingId);
      throw error;
    }
    return send(c, {
      redirect_url: redirectUrl,
      authorization_id: pendingId ? toPublicId('mcpa', pendingId) : null,
    } satisfies McpAuthorizeResultBody);
  });

  app.get('/authorizations', async (c) => {
    const account = c.get('account');
    const rawProject = c.req.query('project_id');
    const projectId =
      rawProject === undefined
        ? null
        : await requireProject(c.get('db'), account.tenantId, rawProject);
    const list = await listAuthorizations(c.get('db'), account.tenantId, {
      projectId,
      userId: seesAll(account) ? null : account.userId,
    });
    return send(c, {
      data: list.map(authorizationBody),
      has_more: false,
    } satisfies McpAuthorizationListBody);
  });

  app.post('/authorizations/:id/revoke', async (c) => {
    const account = c.get('account');
    const id = fromPublicId('mcpa', c.req.param('id')) ?? '';
    const revoked = await revokeAuthorization(
      c.get('db'),
      account.tenantId,
      id,
      seesAll(account) ? null : account.userId,
    );
    return send(c, authorizationBody(revoked));
  });

  return app;
}

/** Sessão do painel com o que o OAuth precisa: o id da sessão e o Better Auth da requisição. */
function session(): MiddlewareHandler<McpDashboardEnv> {
  return async (c, next) => {
    const instance = openAuthInstance(c.env, c.req.url);
    if (!instance) {
      throw new ApiError('not_found', {
        detail: `A rota ${c.req.method} ${c.req.path} não existe.`,
        hint: 'Confira o método e o caminho na referência da API: https://docs.zapet.dev',
      });
    }
    try {
      if (MUTATING.has(c.req.method)) {
        const origin = c.req.header('Origin');
        if (!origin || !instance.config.trustedOrigins.includes(origin)) {
          throw new ApiError('invalid_request', {
            detail: 'A origem da requisição não é o painel do Zapet.',
            hint: 'Autorize a ferramenta pela página do painel.',
          });
        }
      }
      const current = await instance.auth.api.getSession({ headers: c.req.raw.headers });
      if (!current) {
        throw new ApiError('invalid_api_key', {
          detail: 'Sessão ausente ou expirada.',
          hint: 'Entre de novo pelo painel; a autorização continua de onde parou.',
        });
      }
      const account = await instance.db.resolveAuthUser(current.user.id);
      if (!account) {
        throw new ApiError('invalid_api_key', {
          detail: 'Esta sessão ainda não tem conta no Zapet.',
          hint: 'Abra o painel e aceite os termos de uso para criar a conta.',
        });
      }
      // Papel no servidor (F7-02): autorizar ou desconectar ferramenta é mudar a conta.
      if (account.role !== 'owner') {
        const plan = await loadPlan(instance.db, account.tenantId);
        requireTeamPlan(plan?.state.plan ?? null, account.role);
      }
      if (MUTATING.has(c.req.method)) requirePermission(account.role, 'operate');
      c.set('db', instance.db);
      c.set('auth', instance.auth);
      c.set('account', account);
      c.set('authSessionId', current.session.id);
      c.set('userEmail', current.user.email);
      await next();
    } finally {
      const closing = instance.db.end();
      const ctx = executionContext(c);
      if (ctx) ctx.waitUntil(closing);
      else await closing;
    }
  };
}

/**
 * Consente (ou cancela) no servidor OAuth com a sessão desta requisição. Ele confere a assinatura
 * da query, guarda o consentimento com o `referenceId` da escolha pendente e devolve para onde ir.
 */
async function consent(
  c: Context<McpDashboardEnv>,
  accept: boolean,
  oauthQuery: string,
): Promise<string> {
  const headers = new Headers({ 'Content-Type': 'application/json', Accept: 'application/json' });
  for (const name of ['Cookie', 'Origin', 'User-Agent', 'CF-Connecting-IP']) {
    const value = c.req.header(name);
    if (value) headers.set(name, value);
  }
  const response = await c.get('auth').handler(
    new Request(new URL('/auth/oauth2/consent', c.req.url), {
      method: 'POST',
      headers,
      body: JSON.stringify({ accept, oauth_query: oauthQuery }),
    }),
  );
  const body = (await response.json().catch(() => null)) as { url?: unknown } | null;
  if (!response.ok || typeof body?.url !== 'string') {
    throw new ApiError('invalid_request', {
      detail: 'O pedido de autorização expirou ou não é válido.',
      hint: 'Volte para a ferramenta e conecte de novo; ela abre uma página nova.',
    });
  }
  return body.url;
}

interface AuthorizeInput {
  readonly accept: boolean;
  readonly oauthQuery: string;
  readonly projectId: string | undefined;
  readonly mode: McpMode;
}

async function readAuthorize(request: Request): Promise<AuthorizeInput> {
  let body: Partial<Record<keyof McpAuthorizeRequest, unknown>>;
  try {
    body = (await request.json()) as typeof body;
  } catch {
    body = {};
  }
  if (typeof body !== 'object' || body === null) body = {};
  const oauthQuery =
    typeof body.oauth_query === 'string' ? body.oauth_query.replace(/^\?/, '') : '';
  if (!oauthQuery || oauthQuery.length > MAX_OAUTH_QUERY_LENGTH) throw invalidOAuthQuery();
  if (typeof body.accept !== 'boolean') {
    throw new ApiError('validation_failed', {
      detail: '`accept` precisa ser true (autorizar) ou false (cancelar).',
    });
  }
  const mode = body.mode ?? 'test';
  if (body.accept && mode !== 'test' && mode !== 'live') {
    throw new ApiError('validation_failed', {
      detail: '`mode` precisa ser "test" ou "live".',
      hint: 'Comece pelo teste; produção depois, com instância de produção.',
    });
  }
  return {
    accept: body.accept,
    oauthQuery,
    projectId: typeof body.project_id === 'string' ? body.project_id : undefined,
    mode: mode as McpMode,
  };
}

/** Uuid interno do projeto da conta, a partir do `proj_...`. Outra conta ou inválido: 404. */
async function requireProject(db: Db, tenantId: string, raw: string | undefined): Promise<string> {
  const id = raw ? fromPublicId('proj', raw) : null;
  const [row] = id
    ? await db.withTenant(tenantId, (tx) =>
        tx.query<{ id: string }>('SELECT id FROM projects WHERE tenant_id = $1 AND id = $2', [
          tenantId,
          id,
        ]),
      )
    : [];
  if (!row) {
    throw new ApiError('not_found', {
      detail: 'Projeto não encontrado nesta conta.',
      hint: 'Escolha um dos projetos da lista (proj_...).',
    });
  }
  return String(row.id);
}

function seesAll(account: ResolvedAuthUser): boolean {
  return account.role === 'owner' || account.role === 'admin';
}

function authorizationBody(a: McpAuthorization): McpAuthorizationBody {
  return {
    id: toPublicId('mcpa', a.id),
    project_id: toPublicId('proj', a.projectId),
    project_name: a.projectName,
    mode: a.mode,
    client_name: a.clientName,
    client_id: a.clientId,
    user_email: a.userEmail,
    status: a.revokedAt ? 'revoked' : 'active',
    authorized_at: (a.authorizedAt ?? a.createdAt).toISOString(),
    last_used_at: a.lastUsedAt?.toISOString() ?? null,
    revoked_at: a.revokedAt?.toISOString() ?? null,
  };
}

function invalidOAuthQuery(): ApiError {
  return new ApiError('invalid_request', {
    detail: 'O pedido de autorização está incompleto ou é de uma ferramenta desconhecida.',
    hint: 'Volte para a ferramenta e conecte de novo; ela abre uma página nova.',
  });
}

function send<T extends object>(c: Context<McpDashboardEnv>, body: T, status: 200 | 201 = 200) {
  c.header('Cache-Control', 'no-store');
  return c.json(body, status);
}
