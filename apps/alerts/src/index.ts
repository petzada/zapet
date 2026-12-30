// Entrada do Worker de alertas (D-74, D-108): HTTP para o webhook do Sentry, cron diário para o
// resumo por e-mail e cron de minuto para o vigia da API e do banco.
import { createApp, defaultDeps } from './app.js';
import { DigestError, runDailyDigest } from './digest.js';
import type { Env } from './env.js';

export { HealthMonitor } from './monitor-do.js';

/** Igual ao cron de minuto do wrangler.jsonc. */
const MONITOR_CRON = '* * * * *';

const app = createApp(defaultDeps);

export default {
  fetch: (request, env, ctx) => app.fetch(request, env, ctx),

  async scheduled(controller, env, _ctx) {
    if (controller.cron === MONITOR_CRON) {
      const namespace = env.HEALTH_MONITOR;
      if (!namespace) throw new Error('alertas: binding HEALTH_MONITOR ausente');
      await namespace.getByName('zapet').check();
      return;
    }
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
