// App Hono da API pública (D-55). Toda requisição ganha um `request_id`; todo erro sai em
// problem+json completo (D-21) e os inesperados vão para o Sentry e para os Workers Logs
// só com metadados (D-73).
import { buildProblem, type ErrorCode, type HealthResponse, type Problem } from '@zapet/contracts';
import { createFlags, type FlagName, type Flags, parseTenantIds } from '@zapet/flags';
import { Hono, type MiddlewareHandler } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { routePath } from 'hono/route';
import {
  BENCH_WINDOW_BUCKET,
  BENCH_WINDOW_POLICY,
  parseBenchInput,
  runBench,
} from './agents/bancada/bench.js';
import { agentsRoutes } from './agents/routes.js';
import { type AgentModel, anthropicModelFromEnv } from './agents/runtime/model.js';
import { CALENDAR_CALLBACK_PATH } from './agents/tools/calendar.js';
import { type AgentToolsOptions, calendarCallbackRoutes } from './agents/tools/routes.js';
import { type AuthDeps, authRoutes } from './auth/routes.js';
import { cliLoginDashboardRoutes } from './cli-auth/dashboard.js';
import { cliAuthRoutes, type RateLimiter } from './cli-auth/routes.js';
import { connectCors } from './connect/cors.js';
import { connectLinksRoutes } from './connect/dashboard.js';
import { type ConnectRoutesOptions, connectRoutes } from './connect/routes.js';
import { type DashboardAgentsRoutesOptions, dashboardAgentsRoutes } from './dashboard/agents.js';
import { type DashboardInboxRoutesOptions, dashboardInboxRoutes } from './dashboard/inbox.js';
import { type InicioRoutesOptions, inicioRoutes } from './dashboard/inicio.js';
import {
  type DashboardInstancesRoutesOptions,
  dashboardInstancesRoutes,
} from './dashboard/instances.js';
import {
  PLAYGROUND_EXPOSED_HEADERS,
  type PlaygroundRoutesOptions,
  playgroundRoutes,
} from './dashboard/playground.js';
import type { Env } from './env.js';
import { ApiError, problemFromApiError, problemResponse } from './errors.js';
import { type GroupsRoutesOptions, groupsRoutes } from './groups/routes.js';
import { inboxRoutes } from './inbox/routes.js';
import { instancesRoutes } from './instances/routes.js';
import { savePilotPlan } from './internal/pilot-plan.js';
import { createDatabaseProbe, type DatabaseProbeOptions } from './internal/status.js';
import { SIGNUP_ERROR_HEADER, SignupError } from './invites/gate.js';
import { keysRoutes } from './keys/routes.js';
import { liveRoutes } from './live/routes.js';
import { consoleLogger, type Logger } from './log.js';
import { mcpDashboardRoutes } from './mcp/dashboard.js';
import { type McpRoutesOptions, mcpDiscoveryRoutes, mcpRoutes } from './mcp/routes.js';
import { type MediaDownloadOptions, mediaDownloadRoutes, mediaRoutes } from './media/routes.js';
import { messagesRoutes } from './messages/routes.js';
import { blockBrowserRequests } from './middleware/browser-block.js';
import { panelCors } from './middleware/panel-cors.js';
import { siteCors } from './middleware/site-cors.js';
import { projectsRoutes } from './projects/routes.js';
import { rateLimitFromEnv } from './ratelimit/client.js';
import { generateRequestId } from './request-id.js';
import { type ErrorReporter, sentryReporter } from './sentry.js';
import { brandRoutes } from './team/brand-routes.js';
import { type TeamInviteRoutesOptions, teamInviteRoutes } from './team/invite-routes.js';
import { type TeamRoutesOptions, teamRoutes } from './team/routes.js';
import { tunnelRoutes } from './tunnel/routes.js';
import {
  WAITLIST_ERROR_HEADER,
  WaitlistError,
  type WaitlistRoutesOptions,
  waitlistRoutes,
} from './waitlist/routes.js';
import { type WebhooksRoutesOptions, webhooksRoutes } from './webhooks/routes.js';

export interface AppVariables {
  requestId: string;
  flags: Flags<FlagName>;
}

export interface AppEnv {
  Bindings: Env;
  Variables: AppVariables;
}

export interface AppDeps {
  readonly reporter: ErrorReporter;
  readonly logger: Logger;
  /** Login do painel (F2-01). Sem provedor de e-mail, o link mágico recusa o envio. */
  readonly auth?: AuthDeps;
  /** Início do painel (F2-15). Nos testes, sandbox e fila falsos. */
  readonly inicio?: InicioRoutesOptions;
  /** Instâncias do painel (F2-24, F3-20). Nos testes, o `FakeProvider` de produção. */
  readonly instances?: DashboardInstancesRoutesOptions;
  /** Agentes do painel (F8-08). Nos testes, o relógio do mês da franquia. */
  readonly agents?: DashboardAgentsRoutesOptions;
  /** Inbox do painel (F3-21). Nos testes, a mídia em memória e o relógio da URL assinada. */
  readonly inbox?: DashboardInboxRoutesOptions;
  /** Playground do painel (F2-23). Nos testes, sandbox, fila e receptor do webhook falsos. */
  readonly playground?: PlaygroundRoutesOptions;
  /** Lista de espera do site (F1-03). Nos testes, siteverify e banco falsos. */
  readonly waitlist?: WaitlistRoutesOptions;
  /** Webhooks (F2-11): nos testes, o `fetch` do receptor falso do teste e do reenvio. */
  readonly webhooks?: Pick<WebhooksRoutesOptions, 'fetch'>;
  /** Página do link de conexão (F3-05): nos testes, o `FakeProvider` e o rate limit falso. */
  readonly connect?: ConnectRoutesOptions;
  /** MCP remoto (F5-03): nos testes, o sandbox, o fornecedor e o receptor de webhook falsos. */
  readonly mcp?: Partial<McpRoutesOptions>;
  /** Mídia (F3-07): nos testes, o relógio da URL assinada. */
  readonly media?: MediaDownloadOptions;
  /** Login e túnel do CLI (F5-02): nos testes, o rate limit falso. */
  readonly cli?: { readonly rateLimit?: RateLimiter | null };
  /** Grupos e comunidades (F8-06): nos testes, o `FakeProvider` no lugar do fornecedor real. */
  readonly groups?: Pick<GroupsRoutesOptions, 'live'>;
  /** Ferramentas do agente (F8-05): nos testes, chave, OAuth do Google e flag falsos. */
  readonly agentTools?: AgentToolsOptions;
  /** Membros de time e marca do link (F7-02): envio do convite e Cloudflare, falsos nos testes. */
  readonly team?: TeamRoutesOptions & TeamInviteRoutesOptions;
  /** Sonda do banco da `/_internal/status`: nos testes, o ping e o relógio falsos. */
  readonly databaseProbe?: DatabaseProbeOptions;
  /** Bancada de custo do agente (F8-10): nos testes, o modelo falso no lugar da API real. */
  readonly agentBench?: {
    readonly model?: (env: Env) => AgentModel | null;
    /** Teto por janela. Padrão: o binding `RATE_LIMIT`; sem ele (testes de rota), não limita. */
    readonly rateLimit?: RateLimiter | null;
  };
}

/** Rota interna da lista de espera, chamada pelo site direto do navegador (F1-03). */
export const WAITLIST_PATH = '/v1/waitlist';

export const DEBUG_ERROR_MESSAGE = 'Erro forçado para conferir o Sentry (F0-06).';

const INTERNAL_ERROR_DETAIL = 'Erro inesperado do nosso lado. Não é o seu código.';
const INTERNAL_ERROR_HINT =
  'Tente de novo em instantes. Se repetir, mande o request_id ao suporte.';

export function createApp(
  deps: AppDeps = { reporter: sentryReporter, logger: consoleLogger },
): Hono<AppEnv> {
  const app = new Hono<AppEnv>();

  app.use(async (c, next) => {
    const requestId = generateRequestId();
    c.set('requestId', requestId);
    c.set(
      'flags',
      createFlags({
        internalTenantIds: parseTenantIds(c.env?.INTERNAL_TENANT_IDS),
        pilotTenantIds: parseTenantIds(c.env?.PILOT_TENANT_IDS),
      }),
    );
    // Padrão da rota que vai responder (`/connect/:token`), não o path com o token.
    deps.reporter.bindRequest(requestId, c.req.method, routePath(c, -1));
    await next();
  });

  // API pública fechada para o navegador (D-79): 403 antes de qualquer rota `/v1`. A exceção é a
  // lista de espera, que não usa key e só abre o CORS para as origens do site.
  app.use('/v1/*', blockBrowserRequests({ except: [WAITLIST_PATH] }));
  app.use(WAITLIST_PATH, siteCors({ exposeHeaders: [WAITLIST_ERROR_HEADER] }));
  // Única exceção: o painel, de outra origem e com cookie, só nas origens de AUTH_TRUSTED_ORIGINS.
  // O painel lê o motivo da recusa do cadastro e do "Pedir convite" (F2-14) pelos headers.
  app.use('/auth/*', panelCors({ exposeHeaders: [SIGNUP_ERROR_HEADER, WAITLIST_ERROR_HEADER] }));
  // O Playground (F2-23) lê o `Retry-After` e o `Zapet-Duplicate-Of` do envio; o resto não.
  // Os middlewares só leem `Bindings`: o contexto do app (com `Variables`) serve.
  const dashboardCors = panelCors() as unknown as MiddlewareHandler<AppEnv>;
  const playgroundCors = panelCors({
    exposeHeaders: PLAYGROUND_EXPOSED_HEADERS,
  }) as unknown as MiddlewareHandler<AppEnv>;
  app.use('/dashboard/*', (c, next) =>
    c.req.path.startsWith('/dashboard/playground/')
      ? playgroundCors(c, next)
      : dashboardCors(c, next),
  );
  // Página pública do link de conexão (F3-05): sem cookie, só as origens de CONNECT_ORIGINS.
  app.use('/connect/*', connectCors());

  // Login do painel, fora da API pública. Sem secrets configurados, responde 404.
  app.route(
    '/auth',
    authRoutes(
      deps.auth ?? {
        onProvisionError: (error) =>
          deps.logger({
            level: 'error',
            event: 'auth_provision_failed',
            request_id: 'none',
            method: 'POST',
            route: '/auth/*',
            status: 0,
            error_name: error instanceof Error ? error.name : typeof error,
          }),
      },
    ),
  );

  // Projetos do painel (F2-02), pela sessão do painel. Sem login configurado, responde 404.
  app.route('/dashboard/projects', projectsRoutes());
  // API keys do painel (F2-03): criar, listar com prefixo e revogar, pela sessão do painel.
  app.route('/dashboard/keys', keysRoutes());
  // Webhooks de saída do painel (F2-10): um endpoint por projeto e modo, segredo mostrado uma vez.
  // Log de entregas, reenvio, evento de teste e backlog de pausados (F2-11).
  app.route('/dashboard/webhooks', webhooksRoutes({ ...deps.webhooks, logger: deps.logger }));
  // Inspetor ao vivo (F2-12): WebSocket com os eventos do projeto em tempo real.
  app.route('/dashboard/live', liveRoutes());
  // Início do painel (F2-15): checklist, instância e webhook de teste, simular mensagem recebida.
  app.route('/dashboard/inicio', inicioRoutes({ logger: deps.logger, ...deps.inicio }));
  // Playground (F2-23): envio pela mesma rota da API pública, conversa e simular recebida.
  app.route('/dashboard/playground', playgroundRoutes({ logger: deps.logger, ...deps.playground }));
  // Instâncias do painel (F2-24, F3-20): as mesmas regras da API pública, pela sessão do painel.
  app.route('/dashboard/instances', dashboardInstancesRoutes(deps.instances));
  // Agentes do painel (F8-08): as mesmas regras da `/v1/agents`, pela sessão do painel.
  app.route('/dashboard/agents', dashboardAgentsRoutes(deps.agents));
  // Inbox do painel (F3-21): os stores da Inbox pública (retenção, busca, LGPD), pela sessão.
  app.route('/dashboard/inbox', dashboardInboxRoutes(deps.inbox));
  // Link de conexão (F3-05): gerar, listar e cancelar, pela sessão do painel.
  app.route('/dashboard/connect-links', connectLinksRoutes());
  // Extras de agência (F7-02): membros de time (Agentes 10+), o link do convite e a marca do link
  // de conexão (Agentes 3+), com o papel conferido no servidor.
  app.route(
    '/dashboard/team',
    teamRoutes({
      onEmailError: (errorName) =>
        deps.logger({
          level: 'warn',
          event: 'team_invite_email_failed',
          request_id: 'none',
          method: 'POST',
          route: '/dashboard/team/invites',
          status: 0,
          error_name: errorName,
        }),
      ...deps.team,
    }),
  );
  app.route('/dashboard/team-invites', teamInviteRoutes(deps.team));
  app.route('/dashboard/brand', brandRoutes());
  // CLI (F5-02, D-27, D-94): página "Autorizar o terminal" pela sessão; login por código e túnel
  // do `zapet listen`, fora de `/v1` e fora do navegador.
  app.route('/dashboard/cli-login', cliLoginDashboardRoutes({ ...deps.cli }));
  app.route('/cli', cliAuthRoutes({ ...deps.cli }));
  app.route('/cli/listen', tunnelRoutes({ ...deps.cli }));
  // Ferramentas de IA (F5-03): autorizar projeto e modo, listar e desconectar, pela sessão.
  app.route('/dashboard/mcp', mcpDashboardRoutes());
  // MCP remoto (F5-03, D-94): OAuth ou key no Authorization; ferramentas, não navegador.
  app.route(
    '/mcp',
    mcpRoutes({
      logger: deps.logger,
      onUnexpectedError: (error, info) =>
        deps.reporter.capture(error, {
          requestId: info.requestId,
          method: 'POST',
          route: `/mcp#${info.tool}`,
          status: 500,
        }),
      onProviderAlert: (alert) =>
        deps.logger({
          level: 'error',
          event: `provider_${alert.kind}`,
          request_id: 'none',
          method: 'POST',
          route: '/mcp',
          status: 0,
        }),
      ...deps.mcp,
    }),
  );
  // Descoberta OAuth do MCP na raiz (RFC 9728 e RFC 8414), respondida pelo plugin `mcp()`.
  app.route('/.well-known', mcpDiscoveryRoutes());
  // Página pública do link (`conectar.zapet.dev/<token>`), fora de `/v1`: o token é a credencial.
  app.route(
    '/connect',
    connectRoutes({
      onProviderAlert: (alert) =>
        deps.logger({
          level: 'error',
          event: `provider_${alert.kind}`,
          request_id: 'none',
          method: 'ANY',
          route: '/connect',
          status: 0,
        }),
      ...deps.connect,
    }),
  );

  // Instâncias (F2-05), pela key do projeto: a primeira rota `/v1` atrás do middleware Bearer.
  app.route(
    '/v1/instances',
    instancesRoutes({
      onTouchError: (error) =>
        deps.logger({
          level: 'warn',
          event: 'api_key_touch_failed',
          request_id: 'none',
          method: 'ANY',
          route: '/v1/instances',
          status: 0,
          error_name: error instanceof Error ? error.name : typeof error,
        }),
      // Produção (F3-04): conta do fornecedor suspensa ou credencial recusada (D-122.5).
      onProviderAlert: (alert) =>
        deps.logger({
          level: 'error',
          event: `provider_${alert.kind}`,
          request_id: 'none',
          method: 'ANY',
          route: '/v1/instances',
          status: 0,
        }),
    }),
  );
  // Envio (F2-07), depois das instâncias: reaproveita a key já resolvida por elas.
  app.route(
    '/v1/instances',
    messagesRoutes({
      onLateFailure: (failure) =>
        deps.logger({
          level: 'warn',
          event: 'message_send_late_failure',
          request_id: failure.requestId,
          method: 'POST',
          route: '/v1/instances/:id/messages',
          status: 0,
          // Só o `code` do catálogo: nunca telefone ou conteúdo (D-40).
          error_name: `${failure.mode}:${failure.code}`,
        }),
    }),
  );

  // Inbox (F3-06): conversas, contatos e mensagens guardadas, depois do envio (a mesma key).
  app.route('/v1/instances', inboxRoutes());
  // Grupos e comunidades (F8-06, D-139): só produção, atrás da flag `groups.live` (D-109).
  app.route(
    '/v1/instances',
    groupsRoutes({
      onProviderAlert: (alert) =>
        deps.logger({
          level: 'error',
          event: `provider_${alert.kind}`,
          request_id: 'none',
          method: 'ANY',
          route: '/v1/instances/:id/groups',
          status: 0,
        }),
      ...deps.groups,
    }),
  );

  // Mídia (F3-07): upload de 24 h e consulta com URL assinada nova, pela key do projeto.
  app.route('/v1/media', mediaRoutes(deps.media?.now ? { now: deps.media.now } : {}));
  // O arquivo pela URL assinada, fora de `/v1` (sem key; quem baixa pode ser um navegador).
  app.route('/media', mediaDownloadRoutes(deps.media));

  // Agentes (F8-03): cadastro do agente de IA, com os limites do degrau no servidor (D-135).
  app.route('/v1/agents', agentsRoutes(deps.agentTools));
  // Volta do OAuth da Google Agenda do agente (F8-05), fora de `/v1`: quem chega é o navegador.
  app.route(CALENDAR_CALLBACK_PATH, calendarCallbackRoutes(deps.agentTools));

  app.route(
    WAITLIST_PATH,
    waitlistRoutes({ logger: deps.logger, reporter: deps.reporter, ...deps.waitlist }),
  );

  app.get('/v1/health', (c) => {
    c.header('Cache-Control', 'no-store');
    return c.json({ status: 'ok' } satisfies HealthResponse);
  });

  // Rota interna, fora do contrato público: diz se a API alcança o banco. Quem lê é o vigia do
  // Worker de alertas (`apps/alerts`), a cada minuto. Sem token de propósito: a resposta não traz
  // detalhe nenhum e a sonda reaproveita o resultado por alguns segundos.
  const probeDatabase = createDatabaseProbe(deps.databaseProbe);
  app.get('/_internal/status', async (c) => {
    const up = await probeDatabase(c.env ?? {});
    c.header('Cache-Control', 'no-store');
    return c.json({ status: up ? 'ok' : 'down', database: up ? 'ok' : 'down' }, up ? 200 : 503);
  });

  // Rota interna, fora do contrato público: grava o plano (limite de números) de uma conta do
  // piloto. Só existe enquanto `PILOT_ADMIN_TOKEN` está gravado.
  app.post('/_internal/pilot-plan', async (c) => {
    await requireToken(
      c.env?.PILOT_ADMIN_TOKEN,
      c.req.header('Authorization'),
      c.req.method,
      c.req.path,
    );
    const result = await savePilotPlan(c.env ?? {}, await c.req.text());
    c.header('Cache-Control', 'no-store');
    return c.json(result);
  });

  // Rota interna, fora do contrato público: força um erro para provar o Sentry em produção.
  // Sem `DEBUG_TOKEN` configurado, ou com o token errado, é indistinguível de uma rota que
  // não existe.
  app.get('/_debug/sentry', async (c) => {
    await requireToken(c.env?.DEBUG_TOKEN, c.req.header('Authorization'), c.req.method, c.req.path);
    throw new Error(DEBUG_ERROR_MESSAGE);
  });

  // Rota interna, fora do contrato público: bancada de custo do agente (F8-10, D-136). Roda
  // conversas sintéticas contra o modelo real (a chave só existe aqui, como secret do Worker),
  // com teto duro de chamadas por requisição. Mesmo portão da `/_debug/sentry`.
  app.post('/_debug/agent-bench', async (c) => {
    await requireToken(c.env?.DEBUG_TOKEN, c.req.header('Authorization'), c.req.method, c.req.path);
    const input = parseBenchInput(await c.req.text());
    const env = c.env ?? {};
    const limiter =
      deps.agentBench?.rateLimit !== undefined
        ? deps.agentBench.rateLimit
        : rateLimitFromEnv(c.env);
    await limitBenchWindow(limiter);
    const modelId =
      input.tier === 'premium' ? env.AGENT_PREMIUM_MODEL?.trim() : env.AGENT_MODEL?.trim();
    const model = deps.agentBench?.model ? deps.agentBench.model(env) : anthropicModelFromEnv(env);
    if (!modelId || !model) {
      throw new ApiError('invalid_request', {
        detail:
          input.tier === 'premium'
            ? 'O modelo de ponta não está configurado neste Worker.'
            : 'A chave da Anthropic ou o modelo da linha Agentes não está configurado neste Worker.',
      });
    }
    const result = await runBench(model, modelId, input);
    c.header('Cache-Control', 'no-store');
    return c.json(result);
  });

  app.notFound((c) => {
    const problem = problemFromApiError(routeNotFound(c.req.method, c.req.path), {
      requestId: requestIdOf(c.get('requestId')),
      path: c.req.path,
    });
    return problemResponse(problem);
  });

  app.onError((error, c) => {
    const requestId = requestIdOf(c.get('requestId'));
    const path = c.req.path;
    const problem = toProblem(error, requestId, path);

    if (problem.status >= 500) {
      const report = {
        requestId,
        method: c.req.method,
        route: c.req.routePath,
        status: problem.status,
      };
      deps.reporter.capture(error, report);
      deps.logger({
        level: 'error',
        event: 'request_failed',
        request_id: report.requestId,
        method: report.method,
        route: report.route,
        status: report.status,
        error_name: error instanceof Error ? error.name : typeof error,
      });
    }
    const response = problemResponse(problem);
    if (error instanceof WaitlistError) response.headers.set(WAITLIST_ERROR_HEADER, error.reason);
    if (error instanceof SignupError) response.headers.set(SIGNUP_ERROR_HEADER, error.reason);
    return response;
  });

  return app;
}

function toProblem(error: unknown, requestId: string, path: string): Problem {
  if (error instanceof ApiError) {
    return problemFromApiError(error, { requestId, path });
  }
  if (error instanceof HTTPException && error.status < 500) {
    const code = codeForClientStatus(error.status);
    return buildProblem({
      code,
      detail:
        code === 'invalid_request'
          ? 'A requisição não pôde ser lida.'
          : 'A requisição foi recusada.',
      instance: path,
      request_id: requestId,
    });
  }
  return buildProblem({
    code: 'internal_error',
    detail: INTERNAL_ERROR_DETAIL,
    hint: INTERNAL_ERROR_HINT,
    instance: path,
    request_id: requestId,
  });
}

/** `code` do catálogo para um 4xx que não nasceu de um `ApiError` (ex.: corpo ilegível). */
function codeForClientStatus(status: number): ErrorCode {
  switch (status) {
    case 401:
      return 'invalid_api_key';
    case 404:
      return 'not_found';
    case 429:
      return 'rate_limited';
    default:
      return 'invalid_request';
  }
}

function routeNotFound(method: string, path: string): ApiError {
  return new ApiError('not_found', {
    detail: `A rota ${method} ${path} não existe.`,
    hint: 'Confira o método e o caminho na referência da API: https://docs.zapet.dev',
  });
}

/** Se o middleware nem chegou a rodar, o erro ainda sai com um `request_id` válido. */
function requestIdOf(value: string | undefined): string {
  return value ?? generateRequestId();
}

/**
 * Teto por janela da bancada (um balde global). Ao contrário das rotas públicas, fecha se o DO
 * falhar: aqui cada requisição gasta dinheiro de verdade.
 */
async function limitBenchWindow(limiter: RateLimiter | null): Promise<void> {
  if (!limiter) return;
  let allowed = false;
  let retryAfter = 60;
  try {
    const decision = await limiter.consume(BENCH_WINDOW_BUCKET, BENCH_WINDOW_POLICY);
    allowed = decision.allowed;
    retryAfter = decision.retryAfter ?? retryAfter;
  } catch {
    allowed = false;
  }
  if (allowed) return;
  throw new ApiError('rate_limited', {
    detail: 'A bancada chegou ao teto de requisições por hora.',
    hint: 'Espere o tempo do header Retry-After e tente de novo.',
    retryAfter,
  });
}

/** Portão das rotas internas: sem o secret configurado ou com o token errado, é um 404 comum. */
async function requireToken(
  expected: string | undefined,
  authorization: string | undefined,
  method: string,
  path: string,
): Promise<void> {
  const token = expected?.trim();
  if (!token || !(await safeEqual(authorization ?? '', `Bearer ${token}`))) {
    throw routeNotFound(method, path);
  }
}

/** Compara dois segredos em tempo constante (compara os SHA-256, que têm o mesmo tamanho). */
async function safeEqual(a: string, b: string): Promise<boolean> {
  const encoder = new TextEncoder();
  const [ha, hb] = await Promise.all([
    crypto.subtle.digest('SHA-256', encoder.encode(a)),
    crypto.subtle.digest('SHA-256', encoder.encode(b)),
  ]);
  const va = new Uint8Array(ha);
  const vb = new Uint8Array(hb);
  let diff = 0;
  for (let i = 0; i < va.length; i++) diff |= (va[i] ?? 0) ^ (vb[i] ?? 0);
  return diff === 0;
}
