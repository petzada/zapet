// Só para o E2E do rate limit no Worker local (`wrangler dev`, workerd). Nunca é publicado: o
// `main` do wrangler.jsonc é o `src/index.ts`.
//
// - `POST /__ratelimit/burst` gasta `count` fichas do balde `name` no DO `RateLimiter` de
//   verdade, todas disparadas juntas de dentro do runtime, para a rajada não depender da
//   latência do HTTP do teste.
// - `POST /__ratelimit/send-burst` dispara `count` envios juntos pela rota de envio de verdade
//   (`messagesRoutes` no `createApp`), com os DOs `RateLimiter` e `SandboxInstance` do runtime.
//   Só a key e o banco são fixados (como em `http.test.ts`): aqui importa o limite. A
//   idempotência (F2-08) roda antes, com o DO `IdempotencyStore`; os textos diferem, então
//   nenhum envio é duplicata do outro.
import type { Db } from '@zapet/db';
import { Hono } from 'hono';
import { createApp } from '../../app.js';
import type { Env } from '../../env.js';
import { toPublicId } from '../../ids.js';
import { sandboxPhone } from '../../instances/store.js';
import type { ApiKeyAuth, ApiKeyEnv } from '../../keys/middleware.js';
import { messagesRoutes } from '../../messages/routes.js';
import { SandboxClient } from '../../sandbox/client.js';
import { type RateLimitDecision, READ_POLICY, SEND_POLICY } from '../bucket.js';
import { RateLimitClient } from '../client.js';

export { CliLogin } from '../../cli-auth/durable-object.js';
export { LiveInspector } from '../../live/durable-object.js';
export { IdempotencyStore } from '../../messages/idempotency-object.js';
export { SandboxInstance } from '../../sandbox/durable-object.js';
export { RateLimiter } from '../durable-object.js';

interface E2eEnv {
  readonly RATE_LIMIT: DurableObjectNamespace;
  readonly SANDBOX: DurableObjectNamespace;
  readonly IDEMPOTENCY: DurableObjectNamespace;
}

/** Resultado de um envio da rajada, só com o que o teste confere. */
export interface SendOutcome {
  readonly status: number;
  readonly code: string | null;
  readonly retryAfter: string | null;
  readonly limit: string | null;
  readonly remaining: string | null;
}

/** Banco falso: só a consulta da instância do envio (`findInstanceForSend`). */
function fakeDb(auth: ApiKeyAuth): Db {
  return {
    withTenant: async (_tenantId: string, fn: (tx: unknown) => Promise<unknown>) =>
      fn({
        query: async (_sql: string, params: unknown[]) => [
          {
            id: String(params[1]),
            project_id: auth.projectId,
            mode: 'test',
            status: 'connected',
            provider_instance_name: null,
          },
        ],
      }),
  } as unknown as Db;
}

async function sendBurst(env: E2eEnv, count: number): Promise<SendOutcome[]> {
  const auth: ApiKeyAuth = {
    keyId: crypto.randomUUID(),
    tenantId: crypto.randomUUID(),
    projectId: crypto.randomUUID(),
    mode: 'test',
    tenantStatus: 'active',
  };
  const instanceId = crypto.randomUUID();
  const sandbox = new SandboxClient(env.SANDBOX);
  await sandbox.connect({
    tenantId: auth.tenantId,
    projectId: auth.projectId,
    instanceId,
    phone: sandboxPhone(instanceId),
  });

  const app = createApp({
    reporter: { bindRequest: () => {}, capture: () => {} },
    logger: () => {},
  });
  const routes = new Hono<ApiKeyEnv>();
  routes.use(async (c, next) => {
    c.set('apiKey', auth);
    c.set('db', fakeDb(auth));
    await next();
  });
  routes.route('/', messagesRoutes({ sandbox, webhookQueue: null }));
  app.route('/e2e/instances', routes);

  const url = `https://e2e.internal/e2e/instances/${toPublicId('inst', instanceId)}/messages`;
  const responses = await Promise.all(
    Array.from({ length: count }, (_, i) =>
      app.request(
        new Request(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          // Texto diferente a cada envio: nenhum é duplicata do outro.
          body: JSON.stringify({ to: '11 98888-7777', text: `oi ${i}` }),
        }),
        undefined,
        env as unknown as Env,
      ),
    ),
  );
  return Promise.all(
    responses.map(async (response) => {
      const body = (await response.json()) as { code?: string };
      return {
        status: response.status,
        code: response.status >= 400 ? (body.code ?? null) : null,
        retryAfter: response.headers.get('Retry-After'),
        limit: response.headers.get('RateLimit-Limit'),
        remaining: response.headers.get('RateLimit-Remaining'),
      };
    }),
  );
}

export default {
  async fetch(request: Request, env: E2eEnv): Promise<Response> {
    const path = new URL(request.url).pathname;
    if (path === '/__ratelimit/send-burst') {
      const body = (await request.json()) as { count: number };
      return Response.json(await sendBurst(env, body.count));
    }
    if (path !== '/__ratelimit/burst') {
      return new Response('not found', { status: 404 });
    }
    const body = (await request.json()) as { name: string; count: number; kind?: 'read' };
    const client = new RateLimitClient(env.RATE_LIMIT);
    const policy = body.kind === 'read' ? READ_POLICY : SEND_POLICY;
    // Todas de uma vez: o DO atende uma por vez, sem a latência entre elas reabastecer o balde.
    const decisions: RateLimitDecision[] = await Promise.all(
      Array.from({ length: body.count }, () => client.consume(body.name, policy)),
    );
    return Response.json(decisions);
  },
} satisfies ExportedHandler<E2eEnv>;
