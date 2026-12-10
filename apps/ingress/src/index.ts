// Entrada do Worker de entrada do fornecedor (D-93.8, D-108): HTTP para o webhook, consumidor
// da fila de mídia e o Durable Object do alerta de silêncio. O `withSentry` liga o Sentry a
// partir dos bindings; sem `SENTRY_DSN`, fica desligado e o Worker responde igual.
import * as Sentry from '@sentry/cloudflare';
import { InstanceActivityBase } from './activity-do.js';
import { createApp, defaultDeps } from './app.js';
import type { Env } from './env.js';
import type { MediaJob } from './ingress-event.js';
import { handleMediaBatch } from './media.js';
import { sentryOptions } from './sentry.js';

const app = createApp(defaultDeps);

export const InstanceActivity = Sentry.instrumentDurableObjectWithSentry(
  (env: Env) => sentryOptions(env),
  InstanceActivityBase,
);

export default Sentry.withSentry<Env, MediaJob>((env) => sentryOptions(env), {
  fetch: (request, env, ctx) => app.fetch(request, env, ctx),

  async queue(batch, env) {
    await handleMediaBatch(batch, env.MEDIA_BUCKET, {
      fetch: (input, init) => fetch(input, init),
      logger: defaultDeps.logger,
      reporter: defaultDeps.reporter,
    });
  },
} satisfies ExportedHandler<Env, MediaJob>);
