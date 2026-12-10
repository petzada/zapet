// Manutenção diária do log de entregas dos webhooks (F2-11, D-93.9, D-93.17). Ligada no handler
// `scheduled` do Worker pelo despacho por expressão de `src/cron/index.ts`, com o trigger
// `WEBHOOK_MAINTENANCE_CRON` em `triggers.crons` do wrangler.jsonc.
//
// O que ela faz (função `app.maintain_webhook_deliveries()` do banco, migration 0010): cria as
// partições mensais do mês corrente e dos 2 seguintes, derruba as que saíram inteiras dos 30 dias,
// apaga o resto que passou dos 30 dias e expira o backlog de endpoint pausado com mais de 72 h.
// Repetir no mesmo dia é inofensivo. Sem ela, nada quebra: as entregas caem na partição padrão, o
// log já mostra só 30 dias e o backlog já ignora o que passou das 72 h; só o espaço não é liberado.
import { createDbFromEnv, type Db, type WebhookMaintenanceResult } from '@zapet/db';
import type { Env } from '../env.js';
import type { Logger } from '../log.js';

/** Uma vez por dia, de madrugada (UTC), fora do pico. */
export const WEBHOOK_MAINTENANCE_CRON = '17 3 * * *';

/** Roda a manutenção. Falha vira log só com o nome do erro e é relançada (o Cron registra). */
export async function runWebhookMaintenance(
  env: Env,
  logger: Logger,
  openDb: (env: Env) => Db = (e) => createDbFromEnv(e, { max: 1 }),
  /** `false` quando quem chama é dono da conexão (o Cron com o banco dos testes). */
  closeDb = true,
): Promise<WebhookMaintenanceResult> {
  const db = openDb(env);
  try {
    const result = await db.maintainWebhookDeliveries();
    logger({
      level: 'info',
      event: 'webhook_maintenance_done',
      request_id: 'none',
      method: 'CRON',
      route: 'webhooks/maintenance',
      status: 0,
    });
    return result;
  } catch (error) {
    logger({
      level: 'error',
      event: 'webhook_maintenance_failed',
      request_id: 'none',
      method: 'CRON',
      route: 'webhooks/maintenance',
      status: 0,
      error_name: error instanceof Error ? error.name : typeof error,
    });
    throw error;
  } finally {
    if (closeDb) await db.end();
  }
}
