// Só para o E2E dos webhooks no Worker local (`wrangler dev`, workerd): o Durable Object do
// sandbox, a Queue `zapet-webhook-deliveries` e o Hyperdrive do wrangler.jsonc de verdade. Nunca
// é publicado: o `main` do wrangler.jsonc é o `src/index.ts`.
//
// - `POST /__e2e/inbound` `{ target }` → "simula mensagem recebida" no DO e pede a releitura.
// - `queue` → o consumidor de produção, com um `fetch` que leva a entrega para o receptor do
//   teste (`E2E_RECEIVER_ORIGIN`, um servidor HTTP em 127.0.0.1). A URL gravada no endpoint
//   continua https público e passa pela regra contra SSRF como em produção.
import type { Env } from '../../env.js';
import { ApiError, problemFromApiError, problemResponse } from '../../errors.js';
import { consoleLogger } from '../../log.js';
import { SandboxClient } from '../../sandbox/client.js';
import type { SandboxTarget } from '../../sandbox/engine.js';
import { handleWebhookQueue } from '../consumer.js';
import { requestSandboxPump, type WebhookQueueMessage } from '../queue.js';

export { CliLogin } from '../../cli-auth/durable-object.js';
export { LiveInspector } from '../../live/durable-object.js';
export { IdempotencyStore } from '../../messages/idempotency-object.js';
export { RateLimiter } from '../../ratelimit/durable-object.js';
export { SandboxInstance } from '../../sandbox/durable-object.js';

interface E2eEnv extends Env {
  readonly E2E_RECEIVER_ORIGIN?: string;
}

export default {
  async fetch(request: Request, env: E2eEnv): Promise<Response> {
    const path = new URL(request.url).pathname;
    if (path !== '/__e2e/inbound' || !env.SANDBOX || !env.WEBHOOK_DELIVERIES) {
      return new Response('not found', { status: 404 });
    }
    const body = (await request.json()) as { target: SandboxTarget; text: string };
    try {
      const result = await new SandboxClient(env.SANDBOX).simulateInbound(body.target, {
        from: '+5511988887777',
        text: body.text,
      });
      await requestSandboxPump(
        env.WEBHOOK_DELIVERIES,
        body.target.tenantId,
        body.target.instanceId,
      );
      return Response.json(result);
    } catch (error) {
      if (error instanceof ApiError) {
        return problemResponse(problemFromApiError(error, { requestId: 'req_e2e', path }));
      }
      throw error;
    }
  },

  async queue(batch, env) {
    const origin = env.E2E_RECEIVER_ORIGIN;
    await handleWebhookQueue(batch, env, consoleLogger, {
      fetch: (input, init) => {
        const url = new URL(String(input));
        return fetch(`${origin}${url.pathname}${url.search}`, init);
      },
    });
  },
} satisfies ExportedHandler<E2eEnv, WebhookQueueMessage>;
