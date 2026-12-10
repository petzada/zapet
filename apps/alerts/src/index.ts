// Entrada do Worker de alertas (D-74, D-108): HTTP para o webhook do Sentry e cron para o
// resumo diário por e-mail.
import { createApp, defaultDeps } from './app.js';
import { DigestError, runDailyDigest } from './digest.js';
import type { Env } from './env.js';

const app = createApp(defaultDeps);

export default {
  fetch: (request, env, ctx) => app.fetch(request, env, ctx),

  async scheduled(_controller, env, _ctx) {
    try {
      await runDailyDigest(env, { ...defaultDeps, now: () => new Date() });
    } catch (error) {
      defaultDeps.logger({
        level: 'error',
        event: 'digest_failed',
        error_name: error instanceof Error ? error.name : typeof error,
        ...(error instanceof DigestError ? { status: error.httpStatus } : {}),
      });
      // Relança para a Cloudflare marcar a execução do cron como falha.
      throw error;
    }
  },
} satisfies ExportedHandler<Env>;
