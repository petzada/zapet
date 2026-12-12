// Manutenção diária da Inbox (F3-06, D-20). Roda no mesmo Cron diário da manutenção dos webhooks
// (`17 3 * * *`, despacho em `src/cron/index.ts`), sem handler nem expressão novos.
//
// O que ela faz (função `app.maintain_inbox()` do banco, migration 0011): cria as partições
// mensais de `inbox_messages` do mês corrente e dos 2 seguintes, derruba as que saíram inteiras
// dos 90 dias (`DROP TABLE` da partição, sem `DELETE` em massa) e apaga o resto que passou do
// corte, junto do dedupe por `key.id` dessas mensagens. Repetir no mesmo dia é inofensivo. Sem
// ela, nada quebra: as mensagens caem na partição padrão e as listas já mostram só 90 dias; só o
// espaço não é liberado.
//
// Retenção por número (F8-02, D-140): depois das partições (teto de 90 dias), a limpeza apaga em
// lotes o que passou do corte de cada instância (7 ou 30 dias), uma transação curta por lote
// (`app.purge_inbox_retention`). O que sobrar acima de `INBOX_PURGE_MAX_BATCHES` lotes fica para o
// dia seguinte; a leitura já esconde o vencido (corte da instância em `store.ts`). A mídia vencida
// sai no expurgo da mídia (`media/purge.ts`), com o prazo que segue a retenção da instância.
import { createDbFromEnv, type Db, type InboxMaintenanceResult } from '@zapet/db';
import type { Env } from '../env.js';
import type { Logger } from '../log.js';

/** Mensagens por lote da limpeza por retenção. */
export const INBOX_PURGE_BATCH_SIZE = 5000;
/** Lotes por execução do Cron, para caber no tempo dele. */
export const INBOX_PURGE_MAX_BATCHES = 20;

export interface InboxCleanupResult extends InboxMaintenanceResult {
  /** Mensagens apagadas pelo corte da instância (abaixo do teto de 90 dias). */
  purgedRetentionMessages: number;
  /** `true` se sobrou vencido para a próxima execução. */
  retentionMore: boolean;
}

/** Roda a manutenção. Falha vira log só com o nome do erro e é relançada (o Cron registra). */
export async function runInboxMaintenance(
  env: Env,
  logger: Logger,
  openDb: (env: Env) => Db = (e) => createDbFromEnv(e, { max: 1 }),
  /** `false` quando quem chama é dono da conexão (o Cron com o banco dos testes). */
  closeDb = true,
  options: { batchSize?: number; maxBatches?: number } = {},
): Promise<InboxCleanupResult> {
  const db = openDb(env);
  try {
    const partitions = await db.maintainInbox();
    const retention = await purgeInboxRetention(db, options);
    const result = { ...partitions, ...retention };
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

/** A limpeza pela retenção de cada instância, em lotes até acabar ou bater o teto de lotes. */
export async function purgeInboxRetention(
  db: Pick<Db, 'purgeInboxRetention'>,
  options: { batchSize?: number; maxBatches?: number } = {},
): Promise<{ purgedRetentionMessages: number; retentionMore: boolean }> {
  const batchSize = options.batchSize ?? INBOX_PURGE_BATCH_SIZE;
  const maxBatches = options.maxBatches ?? INBOX_PURGE_MAX_BATCHES;
  let purged = 0;
  for (let batch = 0; batch < maxBatches; batch++) {
    const n = await db.purgeInboxRetention(batchSize);
    purged += n;
    if (n < batchSize) return { purgedRetentionMessages: purged, retentionMore: false };
  }
  return { purgedRetentionMessages: purged, retentionMore: true };
}
