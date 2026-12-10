// Só para o E2E contra o Worker local (`wrangler dev`): o mesmo app do `src/index.ts`, com
// e-mail em memória e siteverify falso do Turnstile. Nunca é publicado: o `main` do
// wrangler.jsonc é o `src/index.ts`. `GET /__e2e/outbox` devolve os e-mails "enviados".
import { createApp } from '../../app.js';
import { consoleLogger } from '../../log.js';
import { createMemoryMailer } from '../mailer.js';
import { fakeSiteverify } from './siteverify.js';

// Mesmo wrangler.jsonc do Worker publicado: o DO declarado lá precisa sair daqui também.
// O wrangler.jsonc declara também o DO de idempotência (F2-08): a classe tem de sair daqui.
export { IdempotencyStore } from '../../messages/idempotency-object.js';
export { SandboxInstance } from '../../sandbox/durable-object.js';

const mailer = createMemoryMailer();
const app = createApp({
  reporter: { bindRequest: () => {}, capture: () => {} },
  logger: consoleLogger,
  auth: { mailer, fetch: fakeSiteverify(), validateSchema: true },
});

app.get('/__e2e/outbox', (c) => c.json(mailer.outbox));

export default app;
