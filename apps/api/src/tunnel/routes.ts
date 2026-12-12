// Túnel do `npx zapet listen --forward` (F5-02, D-27), em `GET /cli/listen` com
// `Upgrade: websocket` e a key do CLI no `Authorization`. Contrato em `@zapet/contracts`
// (`cli.ts`, `CliListenMessage`).
//
// O túnel é o mesmo Durable Object do inspetor ao vivo (`LiveInspector`, F2-12), um por projeto:
// todo evento do projeto já passa por ele. A conexão do CLI entra presa ao modo da key
// (`X-Zapet-Mode`), então uma key de teste só recebe eventos do sandbox (`livemode: false`) e uma
// de produção, só os de produção. O CLI é quem entrega no `localhost`, assinando com o segredo
// local dele: o servidor não fala com a máquina de ninguém.
//
// Barreiras, nesta ordem: sem o binding `LIVE_INSPECTOR`, `404`; navegador, `403`; key inválida,
// `401`; sem `Upgrade: websocket`, `400`; rate limit de conexões por key, `429`. Nada é logado: o
// evento pode trazer conteúdo de mensagem (D-40).
import { CLI_LISTEN_PATH } from '@zapet/contracts';
import { Hono } from 'hono';
import { cliOnly, limitBucket, type RateLimiter } from '../cli-auth/routes.js';
import type { Env } from '../env.js';
import { ApiError } from '../errors.js';
import { toPublicId } from '../ids.js';
import { type ApiKeyEnv, apiKeyAuth } from '../keys/middleware.js';
import {
  LIVE_MODE_HEADER,
  LIVE_ORIGIN,
  LIVE_PROJECT_HEADER,
  type LiveNamespace,
  liveStub,
} from '../live/protocol.js';
import type { RateLimitPolicy } from '../ratelimit/bucket.js';
import { rateLimitFromEnv } from '../ratelimit/client.js';

/** Conexões novas por key: 10 de rajada, depois 1 a cada 5 s (reconexão com espera no CLI). */
export const TUNNEL_CONNECT_POLICY: RateLimitPolicy = { rate: 0.2, burst: 10 };

export interface TunnelRoutesOptions {
  /** Rate limit. Padrão: o binding `RATE_LIMIT`; sem ele, não limita. */
  readonly rateLimit?: RateLimiter | null;
  /** Erro ao gravar `last_used_at` da key (só metadados). */
  readonly onTouchError?: (error: unknown) => void;
}

/** Montado em `CLI_LISTEN_PATH` (`/cli/listen`). */
export function tunnelRoutes(options: TunnelRoutesOptions = {}): Hono<ApiKeyEnv> {
  const app = new Hono<ApiKeyEnv>();

  app.use(async (c, next) => {
    if (!namespaceOf(c.env)) {
      throw new ApiError('not_found', {
        detail: `A rota ${c.req.method} ${CLI_LISTEN_PATH} não existe.`,
        hint: 'Confira o método e o caminho na referência da API: https://docs.zapet.dev',
      });
    }
    await next();
  });
  app.use(cliOnly());
  app.use(apiKeyAuth(options.onTouchError ? { onTouchError: options.onTouchError } : {}));

  app.get('/', async (c) => {
    if (c.req.header('Upgrade')?.toLowerCase() !== 'websocket') {
      throw new ApiError('invalid_request', {
        detail: 'Esta rota só aceita conexão WebSocket.',
        hint: 'Use o CLI: npx zapet listen --forward localhost:3000/api/webhook',
      });
    }
    const auth = c.get('apiKey');
    const client = options.rateLimit !== undefined ? options.rateLimit : rateLimitFromEnv(c.env);
    await limitBucket(
      client,
      `ratelimit:cli:listen:${auth.tenantId}:${auth.keyId}`,
      TUNNEL_CONNECT_POLICY,
    );

    const namespace = namespaceOf(c.env) as LiveNamespace;
    const upstream = await liveStub(namespace, auth.tenantId, auth.projectId).fetch(
      new Request(`${LIVE_ORIGIN}/connect`, {
        headers: {
          Upgrade: 'websocket',
          [LIVE_PROJECT_HEADER]: toPublicId('proj', auth.projectId),
          [LIVE_MODE_HEADER]: auth.mode,
        },
      }),
    );
    if (upstream.status !== 101 || !upstream.webSocket) {
      await upstream.body?.cancel();
      throw new Error(`LiveInspector recusou o túnel (${upstream.status})`);
    }
    return new Response(null, { status: 101, webSocket: upstream.webSocket });
  });

  return app;
}

function namespaceOf(env: Env | undefined): LiveNamespace | undefined {
  return env?.LIVE_INSPECTOR as LiveNamespace | undefined;
}
