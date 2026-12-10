// Manutenção diária da Inbox (F3-06, D-20). Roda no mesmo Cron diário da manutenção dos webhooks
// (`17 3 * * *`, despacho em `src/cron/index.ts`), sem handler nem expressão novos.
//
// O que ela faz (função `app.maintain_inbox()` do banco, migration 0011): cria as partições
// mensais de `inbox_messages` do mês corrente e dos 2 seguintes, derruba as que saíram inteiras
// dos 90 dias (`DROP TABLE` da partição, sem `DELETE` em massa) e apaga o resto que passou do
// corte, junto do dedupe por `key.id` dessas mensagens. Repetir no mesmo dia é inofensivo. Sem
// ela, nada quebra: as mensagens caem na partição padrão e as listas já mostram só 90 dias; só o
// espaço não é liberado.
import { createDbFromEnv, type Db, type InboxMaintenanceResult } from '@zapet/db';
import type { Env } from '../env.js';
import type { Logger } from '../log.js';

/** Roda a manutenção. Falha vira log só com o nome do erro e é relançada (o Cron registra). */
export async function runInboxMaintenance(
  env: Env,
  logger: Logger,
  openDb: (env: Env) => Db = (e) => createDbFromEnv(e, { max: 1 }),
  /** `false` quando quem chama é dono da conexão (o Cron com o banco dos testes). */
  closeDb = true,
): Promise<InboxMaintenanceResult> {
  const db = openDb(env);
  try {
    const result = await db.maintainInbox();
    logger({
      level: 'info',
      event: 'inbox_maintenance_done',
      request_id: 'none',
      method: 'CRON',
      route: 'inbox/maintenance',
      status: 0,
    });
    return result;
  } catch (error) {
    logger({
      level: 'error',
      event: 'inbox_maintenance_failed',
      request_id: 'none',
      method: 'CRON',
      route: 'inbox/maintenance',
      status: 0,
      error_name: error instanceof Error ? error.name : typeof error,
    });
    throw error;
  } finally {
    if (closeDb) await db.end();
  }
}
