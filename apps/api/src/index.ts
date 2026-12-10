// Entrada do Worker da API (D-55). O `withSentry` liga o Sentry por requisição a partir dos
// bindings; sem `SENTRY_DSN`, ele fica desligado e a API responde igual.
import * as Sentry from '@sentry/cloudflare';
import { createApp } from './app.js';
import { runScheduled } from './cron/index.js';
import type { Env } from './env.js';
import { consoleLogger } from './log.js';
import { sentryOptions } from './sentry.js';
import { handleWebhookQueue } from './webhooks/consumer.js';
import type { WebhookQueueMessage } from './webhooks/queue.js';

// Durable Objects do wrangler.jsonc: a classe precisa sair do módulo principal.
export { IdempotencyStore } from './messages/idempotency-object.js';
export { RateLimiter } from './ratelimit/durable-object.js';
export { SandboxInstance } from './sandbox/durable-object.js';

const app = createApp();

export default Sentry.withSentry<Env, WebhookQueueMessage>((env) => sentryOptions(env), {
  fetch: (request, env, ctx) => app.fetch(request, env, ctx),
  // Entrega dos webhooks (F2-10): consumidor da fila `zapet-webhook-deliveries`.
  queue: (batch, env) => handleWebhookQueue(batch, env, consoleLogger),
  // Cron Triggers (F3-10): health check das instâncias e aviso de número desconectado.
  scheduled: async (controller, env) => runScheduled(controller.cron, env),
} satisfies ExportedHandler<Env, WebhookQueueMessage>);
