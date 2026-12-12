// Só para os E2E do inspetor ao vivo (F2-12), do link de conexão (F3-05) e do túnel do CLI
// (F5-02) no Worker local (`wrangler dev`, workerd): o mesmo app do `src/index.ts` (login com
// e-mail em memória e siteverify falso do Turnstile) e todos os DOs do wrangler.jsonc de verdade.
// Nunca é publicado: o `main` do wrangler.jsonc é o `src/index.ts`.
//
// - `GET  /__e2e/outbox`  → os e-mails "enviados" (link mágico do cadastro).
// - `POST /__e2e/inbound` `{ target, text }` → "simula mensagem recebida" no DO do sandbox, que
//   publica o evento no inspetor pelo caminho de produção.
import { createApp } from '../../app.js';
import { createMemoryMailer } from '../../auth/mailer.js';
import { fakeSiteverify } from '../../auth/testing/siteverify.js';
import { OPEN_SIGNUP_FLAGS } from '../../invites/testing.js';
import { consoleLogger } from '../../log.js';
import { SandboxClient } from '../../sandbox/client.js';
import type { SandboxTarget } from '../../sandbox/engine.js';

export { CliLogin } from '../../cli-auth/durable-object.js';
export { IdempotencyStore } from '../../messages/idempotency-object.js';
export { RateLimiter } from '../../ratelimit/durable-object.js';
export { SandboxInstance } from '../../sandbox/durable-object.js';
export { LiveInspector } from '../durable-object.js';

const mailer = createMemoryMailer();
const app = createApp({
  reporter: { bindRequest: () => {}, capture: () => {} },
  logger: consoleLogger,
  auth: { mailer, fetch: fakeSiteverify(), signupFlags: OPEN_SIGNUP_FLAGS },
});

app.get('/__e2e/outbox', (c) => c.json(mailer.outbox));

app.post('/__e2e/inbound', async (c) => {
  const body = (await c.req.json()) as { target: SandboxTarget; text: string };
  const namespace = c.env.SANDBOX;
  if (!namespace) return c.text('sem SANDBOX', 500);
  const result = await new SandboxClient(namespace).simulateInbound(body.target, {
    from: '+5511988887777',
    text: body.text,
  });
  return c.json(result);
});

export default app;
