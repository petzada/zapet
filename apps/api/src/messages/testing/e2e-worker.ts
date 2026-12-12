// Só para o E2E da idempotência no Worker local (`wrangler dev`, workerd): expõe o
// `IdempotencyClient` em `POST /__idem/<op>` para o teste chegar ao Durable Object de verdade
// (storage SQLite). Nunca é publicado: o `main` do wrangler.jsonc é o `src/index.ts`.
import { IdempotencyClient } from '../idempotency-store.js';

// O wrangler.jsonc declara também o sandbox, o rate limit (F2-09) e o inspetor ao vivo (F2-12):
// as classes saem daqui.
export { CliLogin } from '../../cli-auth/durable-object.js';
export { LiveInspector } from '../../live/durable-object.js';
export { RateLimiter } from '../../ratelimit/durable-object.js';
export { SandboxInstance } from '../../sandbox/durable-object.js';
export { IdempotencyStore } from '../idempotency-object.js';

interface E2eEnv {
  readonly IDEMPOTENCY: DurableObjectNamespace;
}

export default {
  async fetch(request: Request, env: E2eEnv): Promise<Response> {
    const op = new URL(request.url).pathname.replace('/__idem/', '');
    const { tenantId, ...input } = (await request.json()) as { tenantId: string } & Record<
      string,
      unknown
    >;
    const client = new IdempotencyClient(env.IDEMPOTENCY);
    switch (op) {
      case 'begin':
        return Response.json(await client.begin(tenantId, input as never));
      case 'complete':
        await client.complete(tenantId, input as never);
        return Response.json({ ok: true });
      case 'release':
        await client.release(tenantId, input as never);
        return Response.json({ ok: true });
      default:
        return new Response('not found', { status: 404 });
    }
  },
};
