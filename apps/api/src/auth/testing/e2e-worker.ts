// Só para o E2E contra o Worker local (`wrangler dev`): o mesmo app do `src/index.ts`, com
// e-mail em memória e siteverify falso do Turnstile. Nunca é publicado: o `main` do
// wrangler.jsonc é o `src/index.ts`. `GET /__e2e/outbox` devolve os e-mails "enviados".
import { createApp } from '../../app.js';
import { OPEN_SIGNUP_FLAGS } from '../../invites/testing.js';
import { consoleLogger } from '../../log.js';
import { createMemoryMailer } from '../mailer.js';
import { fakeSiteverify } from './siteverify.js';

// Mesmo wrangler.jsonc do Worker publicado: os DOs declarados lá (sandbox, idempotência da
// F2-08, rate limit da F2-09 e inspetor ao vivo da F2-12) precisam sair daqui também.
export { CliLogin } from '../../cli-auth/durable-object.js';
export { LiveInspector } from '../../live/durable-object.js';
export { IdempotencyStore } from '../../messages/idempotency-object.js';
export { RateLimiter } from '../../ratelimit/durable-object.js';
export { SandboxInstance } from '../../sandbox/durable-object.js';

const mailer = createMemoryMailer();
const app = createApp({
  reporter: { bindRequest: () => {}, capture: () => {} },
  logger: consoleLogger,
  auth: { mailer, fetch: fakeSiteverify(), signupFlags: OPEN_SIGNUP_FLAGS, validateSchema: true },
});

app.get('/__e2e/outbox', (c) => c.json(mailer.outbox));

export default app;
