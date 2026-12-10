// Só para o E2E do rate limit no Worker local (`wrangler dev`, workerd): `POST
// /__ratelimit/burst` gasta `count` fichas do balde `name` no DO `RateLimiter` de verdade, todas
// disparadas juntas de dentro do runtime, para a rajada não depender da latência do HTTP do
// teste. Nunca é publicado: o `main` do wrangler.jsonc é o `src/index.ts`.
import { type RateLimitDecision, READ_POLICY, SEND_POLICY } from '../bucket.js';
import { RateLimitClient } from '../client.js';

export { SandboxInstance } from '../../sandbox/durable-object.js';
export { RateLimiter } from '../durable-object.js';

interface E2eEnv {
  readonly RATE_LIMIT: DurableObjectNamespace;
}

export default {
  async fetch(request: Request, env: E2eEnv): Promise<Response> {
    if (new URL(request.url).pathname !== '/__ratelimit/burst') {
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
