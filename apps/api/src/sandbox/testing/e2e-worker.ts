// Só para o E2E do sandbox no Worker local (`wrangler dev`, workerd): expõe o `SandboxClient`
// em `POST /__sandbox/<op>` para o teste chegar ao Durable Object de verdade (storage SQLite e
// alarme do runtime). Nunca é publicado: o `main` do wrangler.jsonc é o `src/index.ts`.
import { ApiError, problemFromApiError, problemResponse } from '../../errors.js';
import { SandboxClient } from '../client.js';
import type { SandboxTarget } from '../engine.js';

// O wrangler.jsonc declara também os DOs de idempotência (F2-08), de rate limit (F2-09) e do
// inspetor ao vivo (F2-12): as classes têm de sair daqui.
export { CliLogin } from '../../cli-auth/durable-object.js';
export { LiveInspector } from '../../live/durable-object.js';
export { IdempotencyStore } from '../../messages/idempotency-object.js';
export { RateLimiter } from '../../ratelimit/durable-object.js';
export { SandboxInstance } from '../durable-object.js';

interface E2eEnv {
  readonly SANDBOX: DurableObjectNamespace;
}

export default {
  async fetch(request: Request, env: E2eEnv): Promise<Response> {
    const path = new URL(request.url).pathname;
    const body = (await request.json().catch(() => ({}))) as {
      target: SandboxTarget;
      [key: string]: unknown;
    };
    const sandbox = new SandboxClient(env.SANDBOX);
    try {
      switch (path) {
        case '/__sandbox/connect':
          return Response.json(await sandbox.connect(body.target));
        case '/__sandbox/send':
          return Response.json(await sandbox.send(body.target, body.send as never));
        case '/__sandbox/inbound':
          return Response.json(await sandbox.simulateInbound(body.target, body.inbound as never));
        case '/__sandbox/events':
          return Response.json(await sandbox.events(body.target));
        default:
          return new Response('not found', { status: 404 });
      }
    } catch (error) {
      if (error instanceof ApiError) {
        return problemResponse(problemFromApiError(error, { requestId: 'req_e2e', path }));
      }
      throw error;
    }
  },
} satisfies ExportedHandler<E2eEnv>;
