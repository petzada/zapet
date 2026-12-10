// Rotas de projetos do painel (F2-02, D-80), em `/dashboard/projects`, fora da API pública `/v1`:
// a key de API vale para um projeto só (D-57), então quem lista e mexe nos projetos da conta é a
// sessão do painel (Better Auth, F2-01).
//
// - `GET    /dashboard/projects`      → lista do seletor global (padrão primeiro).
// - `POST   /dashboard/projects`      → cria `{ name }`.
// - `GET    /dashboard/projects/:id`  → um projeto (`:id` é o id público `proj_...`, D-18).
// - `PATCH  /dashboard/projects/:id`  → renomeia `{ name }`.
// - `DELETE /dashboard/projects/:id`  → exclui projeto vazio (nunca o padrão).
//
// Erros em problem+json pelo `onError` do app (D-21), com `code` do catálogo.
import { createDb, type Db, loadAccount } from '@zapet/db';
import { type Context, Hono } from 'hono';
import postgres from 'postgres';
import { createAuth } from '../auth/better-auth.js';
import { authConfigFromEnv } from '../auth/config.js';
import { unconfiguredMailer } from '../auth/mailer.js';
import type { Env } from '../env.js';
import { ApiError } from '../errors.js';
import { fromPublicId, toPublicId } from '../ids.js';
import {
  createProject,
  deleteProject,
  getProject,
  listProjects,
  type Project,
  renameProject,
} from './store.js';

interface ProjectsVariables {
  requestId: string;
  db: Db;
  tenantId: string;
}

type ProjectsEnv = { Bindings: Env; Variables: ProjectsVariables };

/** Conexões por requisição: o pool de verdade é o Hyperdrive. */
const MAX_CONNECTIONS = 2;
const MUTATING = new Set(['POST', 'PATCH', 'PUT', 'DELETE']);

export function projectsRoutes(): Hono<ProjectsEnv> {
  const app = new Hono<ProjectsEnv>();

  // Sessão do painel → conta. Sem login configurado, a rota não existe (como `/auth/*`).
  app.use(async (c, next) => {
    const config = authConfigFromEnv(c.env, c.req.url);
    if (!config) throw notFound(c.req.method, c.req.path);

    // Cookie de sessão + método que muda dado: só da origem do painel (barreira contra CSRF).
    if (MUTATING.has(c.req.method)) {
      const origin = c.req.header('Origin');
      if (!origin || !config.trustedOrigins.includes(origin)) {
        throw new ApiError('invalid_request', {
          detail: 'A origem da requisição não é o painel do Zapet.',
          hint: 'Gerencie os projetos pelo painel.',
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
      c.set('db', db);
      c.set('tenantId', account.tenantId);
      await next();
    } finally {
      const closing = db.end();
      const ctx = executionContext(c);
      if (ctx) ctx.waitUntil(closing);
      else await closing;
    }
  });

  app.get('/', async (c) => {
    const projects = await listProjects(c.get('db'), c.get('tenantId'));
    return send(c, { data: projects.map(projectBody), has_more: false });
  });

  app.post('/', async (c) => {
    const body = await readJson(c.req.raw);
    const project = await createProject(c.get('db'), c.get('tenantId'), body.name);
    return send(c, projectBody(project), 201);
  });

  app.get('/:id', async (c) => {
    const project = await getProject(c.get('db'), c.get('tenantId'), projectIdParam(c));
    return send(c, projectBody(project));
  });

  app.patch('/:id', async (c) => {
    const body = await readJson(c.req.raw);
    const project = await renameProject(
      c.get('db'),
      c.get('tenantId'),
      projectIdParam(c),
      body.name,
    );
    return send(c, projectBody(project));
  });

  app.delete('/:id', async (c) => {
    await deleteProject(c.get('db'), c.get('tenantId'), projectIdParam(c));
    c.header('Cache-Control', 'no-store');
    return c.body(null, 204);
  });

  return app;
}

/**
 * Id do path: só `proj_...` (D-18). Malformado ou de outro recurso vira um uuid impossível, e o
 * store responde `404 not_found` como para um projeto de outra conta.
 */
function projectIdParam(c: Context<ProjectsEnv>): string {
  return fromPublicId('proj', c.req.param('id')) ?? '';
}

/** Corpo de um projeto: campos em inglês e snake_case (D-17), datas em ISO 8601 UTC. */
export function projectBody(project: Project) {
  return {
    id: toPublicId('proj', project.id),
    name: project.name,
    is_default: project.isDefault,
    instance_count: project.instanceCount,
    created_at: project.createdAt.toISOString(),
    updated_at: project.updatedAt.toISOString(),
  };
}

function send(c: Context<ProjectsEnv>, body: unknown, status: 200 | 201 = 200): Response {
  c.header('Cache-Control', 'no-store');
  return c.json(body, status);
}

async function readJson(request: Request): Promise<Record<string, unknown>> {
  const body: unknown = await request.json().catch(() => undefined);
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw new ApiError('invalid_request', {
      detail: 'O corpo da requisição precisa ser um objeto JSON.',
      hint: 'Envie `Content-Type: application/json`.',
    });
  }
  return body as Record<string, unknown>;
}

interface WaitUntil {
  waitUntil(promise: Promise<unknown>): void;
}

function executionContext(c: { readonly executionCtx: WaitUntil }): WaitUntil | null {
  try {
    return c.executionCtx;
  } catch {
    return null;
  }
}

function notFound(method: string, path: string): ApiError {
  return new ApiError('not_found', {
    detail: `A rota ${method} ${path} não existe.`,
    hint: 'Confira o método e o caminho na referência da API: https://docs.zapet.com.br',
  });
}
