// Entrada do Worker da API (D-55). O `withSentry` liga o Sentry por requisição a partir dos
// bindings; sem `SENTRY_DSN`, ele fica desligado e a API responde igual.
import * as Sentry from '@sentry/cloudflare';
import { connectionStringFromEnv, createDb, openSql } from '@zapet/db';
import { createApp } from './app.js';
import { runScheduled } from './cron/index.js';
import type { Env } from './env.js';
import { handleIngressBatch } from './events/consumer.js';
import { consoleEventsLogger } from './events/log.js';
import { countingSink } from './events/sink.js';
import { consoleLogger } from './log.js';
import { sentryOptions } from './sentry.js';
import { handleWebhookQueue } from './webhooks/consumer.js';

// Durable Objects do wrangler.jsonc: a classe precisa sair do módulo principal.
export { IdempotencyStore } from './messages/idempotency-object.js';
export { SandboxInstance } from './sandbox/durable-object.js';

const app = createApp();

export default Sentry.withSentry<Env, unknown>((env) => sentryOptions(env), {
  fetch: (request, env, ctx) => app.fetch(request, env, ctx),
  async queue(batch, env) {
    if (batch.queue === 'zapet-ingress-events') {
      // Fila `zapet-ingress-events` (F3-03): webhooks do fornecedor → eventos Zapet. Até ligar a
      // F2-10, os eventos traduzidos só são contados no log (`countingSink`).
      const db = createDb({ sql: openSql(connectionStringFromEnv(env), 1) });
      try {
        await handleIngressBatch(batch, {
          db,
          bucket: env.MEDIA_BUCKET ?? null,
          sink: countingSink(consoleEventsLogger),
          logger: consoleEventsLogger,
        });
      } finally {
        await db.end();
      }
      return;
    }
    // Entrega dos webhooks (F2-10): consumidor da fila `zapet-webhook-deliveries`.
    await handleWebhookQueue(batch, env, consoleLogger);
  },
  // Cron Triggers (F3-10): health check das instâncias e aviso de número desconectado.
  scheduled: async (controller, env) => runScheduled(controller.cron, env),
} satisfies ExportedHandler<Env, unknown>);
