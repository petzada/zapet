// Entrada do Worker da API (D-55). O `withSentry` liga o Sentry por requisição a partir dos
// bindings; sem `SENTRY_DSN`, ele fica desligado e a API responde igual.
import * as Sentry from '@sentry/cloudflare';
import { handleAgentQueue } from './agents/runtime/consumer.js';
import { AGENT_QUEUE_NAME } from './agents/runtime/queue.js';
import { consoleAgentLogger } from './agents/runtime/run.js';
import { createApp } from './app.js';
import { runScheduled } from './cron/index.js';
import type { Env } from './env.js';
import { handleIngressQueue, INGRESS_QUEUE_NAME } from './events/consumer.js';
import { consoleEventsLogger } from './events/log.js';
import { consoleLogger } from './log.js';
import { sentryOptions } from './sentry.js';
import { handleWebhookQueue } from './webhooks/consumer.js';
import { WEBHOOK_QUEUE_NAME } from './webhooks/queue.js';

// Durable Objects do wrangler.jsonc: a classe precisa sair do módulo principal.
export { CliLogin } from './cli-auth/durable-object.js';
export { LiveInspector } from './live/durable-object.js';
export { IdempotencyStore } from './messages/idempotency-object.js';
export { RateLimiter } from './ratelimit/durable-object.js';
export { SandboxInstance } from './sandbox/durable-object.js';

const app = createApp();

export default Sentry.withSentry<Env, unknown>((env) => sentryOptions(env), {
  fetch: (request, env, ctx) => app.fetch(request, env, ctx),
  // Um Worker tem um só handler `queue`: despacha pelo nome da fila do lote.
  async queue(batch, env) {
    if (batch.queue === INGRESS_QUEUE_NAME) {
      // Eventos do fornecedor (F3-03): webhooks do WhatsMiau → eventos Zapet.
      await handleIngressQueue(batch, env, consoleEventsLogger);
    } else if (batch.queue === WEBHOOK_QUEUE_NAME) {
      // Entrega dos webhooks (F2-10).
      await handleWebhookQueue(batch, env, consoleLogger);
    } else if (batch.queue === AGENT_QUEUE_NAME) {
      // Execução do agente de IA (F8-04).
      await handleAgentQueue(batch, env, consoleAgentLogger);
    } else {
      // Fila sem consumidor aqui (configuração trocada): devolve, nada se perde.
      batch.retryAll({ delaySeconds: 60 });
    }
  },
  // Cron Triggers, despachados pela expressão: health check das instâncias (F3-10) e manutenção
  // diária do log de entregas dos webhooks (F2-11).
  scheduled: async (controller, env) => runScheduled(controller.cron, env),
} satisfies ExportedHandler<Env, unknown>);
