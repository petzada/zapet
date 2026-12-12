// Expurgo da mídia vencida (F3-07, ALINHAMENTO S6): upload depois de 24 h e mídia recebida depois
// do prazo de retenção da instância (D-140). O lifecycle do R2 é só por prefixo e pode levar até
// ~48 h; aqui o Cron apaga no prazo. A API já recusa a mídia vencida antes disso (`expires_at`).
//
// Ordem: lista os vencidos (função do banco, para todos os tenants) → apaga os objetos no R2 →
// apaga as linhas na transação de cada tenant. Se o R2 falhar, as linhas ficam e a próxima rodada
// tenta de novo; apagar um objeto que já não existe não é erro.
import type { Db } from '@zapet/db';
import type { MediaBucket } from './config.js';
import { deleteExpiredRows } from './store.js';

/** Linhas por rodada (o `delete` do R2 aceita até 1.000 chaves). */
export const PURGE_BATCH_SIZE = 500;
/** Rodadas por execução do Cron, para caber no tempo dele. */
export const PURGE_MAX_BATCHES = 20;

export interface MediaPurgeResult {
  /** Objetos apagados do R2 (e linhas, que saem junto). */
  readonly purged: number;
  /** `true` se sobrou vencido para a próxima execução. */
  readonly more: boolean;
}

export async function purgeExpiredMedia(
  db: Db,
  bucket: Pick<MediaBucket, 'delete'>,
  options: { batchSize?: number; maxBatches?: number } = {},
): Promise<MediaPurgeResult> {
  const batchSize = options.batchSize ?? PURGE_BATCH_SIZE;
  const maxBatches = options.maxBatches ?? PURGE_MAX_BATCHES;
  let purged = 0;
  for (let batch = 0; batch < maxBatches; batch++) {
    const expired = await db.expiredMedia(batchSize);
    if (expired.length === 0) return { purged, more: false };
    await bucket.delete(expired.map((m) => m.r2Key));
    const byTenant = new Map<string, string[]>();
    for (const m of expired) {
      const ids = byTenant.get(m.tenantId) ?? [];
      ids.push(m.mediaId);
      byTenant.set(m.tenantId, ids);
    }
    for (const [tenantId, ids] of byTenant) purged += await deleteExpiredRows(db, tenantId, ids);
    if (expired.length < batchSize) return { purged, more: false };
  }
  return { purged, more: true };
}
