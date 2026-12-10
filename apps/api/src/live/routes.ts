// Inspetor ao vivo do painel (F2-12, D-27): `GET /dashboard/live?project_id=proj_...` com
// `Upgrade: websocket`. Os eventos do projeto chegam em tempo real (formato em `protocol.ts`).
//
// Barreiras, nesta ordem:
// 1. Sem o binding `LIVE_INSPECTOR`, a rota não existe (`404`).
// 2. Origem do painel obrigatória (`AUTH_TRUSTED_ORIGINS`). O handshake do WebSocket é um GET
//    com cookie que qualquer site pode disparar; sem esta barreira, outra página leria os eventos
//    (CSWSH). Sem a variável, só a origem da própria API passa: o painel fica de fora, nunca
//    um site qualquer.
// 3. Sessão do painel pelo cookie (`dashboardSession`: `404` sem login configurado, `401` sem
//    sessão ou sem conta).
// 4. Só WebSocket (`400` sem `Upgrade: websocket`).
// 5. O projeto precisa ser do tenant da sessão: id malformado ou de outro tenant dá `404`.
// Depois disso, o DO do par tenant + projeto aceita a conexão.
import { Hono } from 'hono';
import { authConfigFromEnv } from '../auth/config.js';
import { type DashboardEnv, dashboardSession } from '../dashboard/session.js';
import { ApiError } from '../errors.js';
import { fromPublicId, toPublicId } from '../ids.js';
import { getProject } from '../projects/store.js';
import { LIVE_ORIGIN, LIVE_PROJECT_HEADER, type LiveNamespace, liveStub } from './protocol.js';

export function liveRoutes(): Hono<DashboardEnv> {
  const app = new Hono<DashboardEnv>();

  app.use(async (c, next) => {
    if (!namespaceOf(c.env)) {
      throw new ApiError('not_found', {
        detail: `A rota ${c.req.method} ${c.req.path} não existe.`,
        hint: 'Confira o método e o caminho na referência da API: https://docs.zapet.com.br',
      });
    }
    await next();
  });
  // Origem antes da sessão: um handshake de outro site é recusado sem abrir banco nem ler cookie.
  // As origens do painel vêm de `AUTH_TRUSTED_ORIGINS` (mais a da API, `BETTER_AUTH_URL`); sem
  // login configurado, segue para `dashboardSession`, que responde `404`.
  app.use(async (c, next) => {
    const config = authConfigFromEnv(c.env, c.req.url);
    const origin = c.req.header('Origin');
    if (config && (!origin || !config.trustedOrigins.includes(origin))) {
      throw new ApiError('invalid_request', {
        detail: 'A origem da requisição não é o painel do Zapet.',
        hint: 'Abra o inspetor ao vivo pelo painel.',
      });
    }
    await next();
  });
  app.use(dashboardSession({ originHint: 'Abra o inspetor ao vivo pelo painel.' }));

  app.get('/', async (c) => {
    if (c.req.header('Upgrade')?.toLowerCase() !== 'websocket') {
      throw new ApiError('invalid_request', {
        detail: 'Esta rota só aceita conexão WebSocket.',
        hint: 'Conecte com `new WebSocket(url)` a partir do painel.',
      });
    }

    const tenantId = c.get('tenantId');
    const projectId = fromPublicId('proj', c.req.query('project_id'));
    if (!projectId) {
      throw new ApiError('not_found', {
        detail: 'Projeto não encontrado.',
        hint: 'Use o id `proj_...` de um projeto da sua conta.',
      });
    }
    // Lança `404 not_found` se o projeto não for deste tenant.
    await getProject(c.get('db'), tenantId, projectId);

    const namespace = namespaceOf(c.env) as LiveNamespace;
    const upstream = await liveStub(namespace, tenantId, projectId).fetch(
      new Request(`${LIVE_ORIGIN}/connect`, {
        headers: { Upgrade: 'websocket', [LIVE_PROJECT_HEADER]: toPublicId('proj', projectId) },
      }),
    );
    // Resposta nova: a do DO tem cabeçalhos imutáveis, e o CORS do painel acrescenta os seus.
    if (upstream.status !== 101 || !upstream.webSocket) {
      await upstream.body?.cancel();
      throw new Error(`LiveInspector recusou a conexão (${upstream.status})`);
    }
    return new Response(null, { status: 101, webSocket: upstream.webSocket });
  });

  return app;
}

function namespaceOf(env: DashboardEnv['Bindings'] | undefined): LiveNamespace | undefined {
  return env?.LIVE_INSPECTOR;
}
