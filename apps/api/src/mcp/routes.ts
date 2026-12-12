// MCP remoto do Zapet (F5-03, D-28, D-94), em `POST /mcp` do Worker da API: HTTP streamable,
// stateless, com `createMcpHandler` (`agents/mcp/server`; o `McpAgent` está depreciado).
//
// Duas credenciais (D-94):
// - OAuth (o caminho das ferramentas): access token JWT do servidor OAuth do Better Auth
//   (`./oauth.ts`), preso ao recurso `<api>/mcp`, com o id da autorização no claim
//   `AUTHORIZATION_CLAIM`. A autorização é conferida no banco a cada chamada: desconectou em
//   Ferramentas de IA, a próxima chamada já recebe 401 e a ferramenta reautoriza.
// - API key (`Authorization: Bearer zp_test_...`), para automação. Só documentada; alcança o
//   projeto e o modo dela, como na API (D-76).
// Sem credencial: 401 com `WWW-Authenticate` apontando os metadados do recurso (RFC 9728), e a
// ferramenta abre o navegador para autorizar.
//
// Descoberta (fora de `/auth`, na raiz do domínio, como os clientes MCP procuram):
// - `GET /.well-known/oauth-protected-resource/mcp` (RFC 9728) e sem o sufixo;
// - `GET /.well-known/oauth-authorization-server/auth` (RFC 8414, emissor `<api>/auth`).
// As respostas são do próprio plugin `mcp()`; aqui só se encaminha.
import { requireMcpAuth } from '@better-auth/mcp';
import { buildProblem } from '@zapet/contracts';
import { connectionStringFromEnv, createDb, type Db, openSql } from '@zapet/db';
import { createMcpHandler } from 'agents/mcp/server';
import { type Context, Hono } from 'hono';
import { executionContext } from '../dashboard/session.js';
import type { Env } from '../env.js';
import { ApiError, problemResponse } from '../errors.js';
import { hashApiKey, parseApiKey } from '../keys/token.js';
import { type AuthInstance, openAuthInstance } from './auth-instance.js';
import {
  AUTHORIZATION_CLAIM,
  MCP_PATH,
  mcpResource,
  protectedResourceMetadataUrl,
} from './config.js';
import { createZapetMcpServer, type McpScope, type McpServerDeps } from './server.js';
import { activeAuthorization, touchAuthorization } from './store.js';

export type McpRoutesOptions = McpServerDeps;

type McpEnv = { Bindings: Env; Variables: { requestId: string } };

/** Conexões por requisição no caminho da key: o pool de verdade é o Hyperdrive. */
const MAX_CONNECTIONS = 2;
const BEARER_RE = /^Bearer[ \t]+(\S+)[ \t]*$/i;

/** `POST /mcp` (e GET/DELETE, que o modo stateless responde com 405). */
export function mcpRoutes(options: McpRoutesOptions): Hono<McpEnv> {
  const app = new Hono<McpEnv>();

  app.all('/', async (c) => {
    const token = bearer(c.req.header('Authorization'));
    if (token && parseApiKey(token)) return serveWithApiKey(c, token, options);

    const instance = openAuthInstance(c.env, c.req.url);
    if (!instance) {
      throw new ApiError('not_found', {
        detail: `A rota ${c.req.method} ${c.req.path} não existe.`,
        hint: 'Confira o método e o caminho na referência da API: https://docs.zapet.dev',
      });
    }
    return closeAfterResponse(c, instance.db, () => serveWithOAuth(c, instance, options));
  });

  return app;
}

/** Descoberta OAuth na raiz do domínio, respondida pelo plugin `mcp()` do Better Auth. */
export function mcpDiscoveryRoutes(): Hono<McpEnv> {
  const app = new Hono<McpEnv>();
  app.on(['GET', 'HEAD'], '/*', async (c) => {
    const instance = openAuthInstance(c.env, c.req.url);
    if (!instance) throw notFound(c);
    try {
      const response = await instance.auth.handler(c.req.raw);
      if (response.status === 404) throw notFound(c);
      return response;
    } finally {
      closeLater(c, instance.db);
    }
  });
  return app;
}

async function serveWithOAuth(
  c: Context<McpEnv>,
  instance: AuthInstance,
  options: McpRoutesOptions,
): Promise<Response> {
  const { auth, db, config } = instance;
  const resource = mcpResource(config.baseURL);
  // Só tipo: o `requireMcpAuth` declara `options.verification` como `{ storeInDatabase? }` (para o
  // guarda de replay do DPoP), e o nosso traz `modelName`/`fields`; o TypeScript recusa por não
  // haver propriedade em comum. Em tempo de execução ele lê só `$context` (baseURL, plugin `jwt`
  // e as chaves locais), que é o mesmo objeto. Uma cópia só de `better-auth` no lockfile.
  const protect = requireMcpAuth(
    auth as unknown as Parameters<typeof requireMcpAuth>[0],
    async (request, claims) => {
      const authorizationId = claims[AUTHORIZATION_CLAIM];
      const account = typeof claims.sub === 'string' ? await db.resolveAuthUser(claims.sub) : null;
      const authorization =
        account && typeof authorizationId === 'string'
          ? await activeAuthorization(db, account.tenantId, account.userId, authorizationId)
          : null;
      if (!account || !authorization) return revoked(c, config.baseURL);
      await touchAuthorization(db, account.tenantId, authorization.id);
      const scope: McpScope = {
        auth: {
          keyId: authorization.id,
          tenantId: account.tenantId,
          projectId: authorization.projectId,
          mode: authorization.mode,
          tenantStatus: account.tenantStatus,
        },
        via: 'oauth',
        projectName: authorization.projectName,
      };
      return serveMcp(c, request, scope, db, options);
    },
    { resource },
  );
  return protect(c.req.raw);
}

async function serveWithApiKey(
  c: Context<McpEnv>,
  key: string,
  options: McpRoutesOptions,
): Promise<Response> {
  const db = createDb({ sql: openSql(connectionStringFromEnv(c.env ?? {}), MAX_CONNECTIONS) });
  return closeAfterResponse(c, db, async () => {
    const resolved = await db.resolveApiKey(await hashApiKey(key));
    if (!resolved || resolved.mode !== parseApiKey(key)) {
      throw new ApiError('invalid_api_key', {
        detail: 'A key não foi enviada, não existe ou foi revogada.',
        hint: 'No MCP, prefira autorizar pela ferramenta (OAuth). Para automação, envie uma key ativa do painel.',
      });
    }
    const scope: McpScope = {
      auth: {
        keyId: resolved.apiKeyId,
        tenantId: resolved.tenantId,
        projectId: resolved.projectId,
        mode: resolved.mode,
        tenantStatus: resolved.tenantStatus,
      },
      via: 'api_key',
      projectName: await projectName(db, resolved.tenantId, resolved.projectId),
    };
    return serveMcp(c, c.req.raw, scope, db, options);
  });
}

/** Monta o servidor da chamada e responde pelo handler stateless. */
function serveMcp(
  c: Context<McpEnv>,
  request: Request,
  scope: McpScope,
  db: Db,
  options: McpRoutesOptions,
): Promise<Response> {
  const requestId = c.get('requestId');
  const handler = createMcpHandler(
    () =>
      createZapetMcpServer(
        {
          scope,
          db,
          env: c.env ?? {},
          requestId,
          executionCtx: (executionContext(c) ?? null) as ExecutionContext | null,
        },
        options,
      ),
    {
      route: MCP_PATH,
      // Clientes MCP não são navegador: sem CORS (D-79).
      corsOptions: false,
      onerror: (error) =>
        options.logger({
          level: 'warn',
          event: 'mcp_request_rejected',
          request_id: requestId,
          method: request.method,
          route: MCP_PATH,
          status: 0,
          error_name: error.name,
        }),
    },
  );
  return handler.fetch(request);
}

/** 401 da autorização desconectada (ou que nunca valeu): a ferramenta reautoriza. */
function revoked(c: Context<McpEnv>, baseURL: string): Response {
  const problem = buildProblem({
    code: 'invalid_api_key',
    detail: 'Esta autorização foi desconectada ou não vale mais.',
    hint: 'Autorize de novo pela própria ferramenta (ela abre o navegador).',
    instance: MCP_PATH,
    request_id: c.get('requestId'),
  });
  const response = problemResponse(problem);
  response.headers.set(
    'WWW-Authenticate',
    `Bearer error="invalid_token", error_description="authorization revoked", resource_metadata="${protectedResourceMetadataUrl(baseURL)}"`,
  );
  return response;
}

async function projectName(db: Db, tenantId: string, projectId: string): Promise<string | null> {
  return db.withTenant(tenantId, async (tx) => {
    const [row] = await tx.query<{ name: string }>(
      'SELECT name FROM projects WHERE tenant_id = $1 AND id = $2',
      [tenantId, projectId],
    );
    return row?.name ?? null;
  });
}

function bearer(header: string | undefined): string | null {
  if (!header) return null;
  return BEARER_RE.exec(header)?.[1] ?? null;
}

function closeLater(c: Context<McpEnv>, db: Db): void {
  const closing = db.end();
  const ctx = executionContext(c);
  if (ctx) ctx.waitUntil(closing);
  else void closing;
}

function notFound(c: Context<McpEnv>): ApiError {
  return new ApiError('not_found', {
    detail: `A rota ${c.req.method} ${c.req.path} não existe.`,
    hint: 'Confira o método e o caminho na referência da API: https://docs.zapet.dev',
  });
}

/**
 * Fecha o banco só depois que a resposta terminou de sair: no HTTP streamable a tool roda
 * enquanto o corpo (SSE) é escrito, depois de a `Response` já ter voltado.
 */
async function closeAfterResponse(
  c: Context<McpEnv>,
  db: Db,
  serve: () => Promise<Response>,
): Promise<Response> {
  let response: Response;
  try {
    response = await serve();
  } catch (error) {
    closeLater(c, db);
    throw error;
  }
  if (!response.body) {
    closeLater(c, db);
    return response;
  }
  const { readable, writable } = new TransformStream();
  const done = () => closeLater(c, db);
  response.body.pipeTo(writable).then(done, done);
  return new Response(readable, response);
}
