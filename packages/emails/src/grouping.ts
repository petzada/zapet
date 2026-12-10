// Agrupamento dos avisos de número desconectado (D-83): só avisa depois de 10 minutos fora (a
// maioria das quedas volta sozinha) e vários números de uma organização viram um e-mail só.
//
// Função pura, para o cron que varre as quedas pendentes:
//   1. lê as quedas ainda não avisadas;
//   2. `planDisconnectionNotices(quedas, agora)`;
//   3. para cada lote, manda `instance_disconnected` com `lote.idempotencyKey` e marca as quedas
//      do lote como avisadas.
//
// Regras:
// - número que já voltou não entra;
// - um lote sai quando a queda mais antiga da organização passa de 10 minutos;
// - entram no lote as quedas com 10+ minutos e as que caíram até 5 minutos depois da mais antiga
//   (quedas em cascata vão juntas, como no quadro 06: 14h30, 14h31, 14h31 → um e-mail às 14h41);
// - a mesma instância aparece uma vez só (vale a queda mais recente).

import type { FallenInstance } from './templates.js';

export const DISCONNECT_NOTICE_DELAY_MS = 10 * 60_000;
export const DISCONNECT_GROUP_WINDOW_MS = 5 * 60_000;

export interface DisconnectionEvent {
  readonly tenantId: string;
  readonly instanceId: string;
  readonly name: string;
  /** Número que caiu; `null` quando não se sabe (o e-mail omite). */
  readonly phone: string | null;
  readonly disconnectedAt: Date;
  /** Preenchido quando o número voltou: a queda não gera aviso. */
  readonly reconnectedAt?: Date | null;
}

export interface DisconnectionBatch {
  readonly tenantId: string;
  /** Instâncias do lote, da queda mais antiga para a mais nova. */
  readonly instanceIds: readonly string[];
  readonly instances: readonly FallenInstance[];
  /** Mesma entrada, mesma chave: repetir o cron não manda o e-mail duas vezes. */
  readonly idempotencyKey: string;
}

export function planDisconnectionNotices(
  events: readonly DisconnectionEvent[],
  now: Date,
): DisconnectionBatch[] {
  const latest = new Map<string, DisconnectionEvent>();
  for (const event of events) {
    const key = `${event.tenantId}\u0000${event.instanceId}`;
    const seen = latest.get(key);
    if (!seen || seen.disconnectedAt < event.disconnectedAt) latest.set(key, event);
  }

  const byTenant = new Map<string, DisconnectionEvent[]>();
  for (const event of latest.values()) {
    if (event.reconnectedAt && event.reconnectedAt >= event.disconnectedAt) continue;
    const list = byTenant.get(event.tenantId) ?? [];
    list.push(event);
    byTenant.set(event.tenantId, list);
  }

  const batches: DisconnectionBatch[] = [];
  for (const [tenantId, list] of byTenant) {
    list.sort((a, b) => a.disconnectedAt.getTime() - b.disconnectedAt.getTime());
    const oldest = list[0];
    if (!oldest) continue;
    if (now.getTime() - oldest.disconnectedAt.getTime() < DISCONNECT_NOTICE_DELAY_MS) continue;
    const limit = oldest.disconnectedAt.getTime() + DISCONNECT_GROUP_WINDOW_MS;
    const chosen = list.filter(
      (e) =>
        now.getTime() - e.disconnectedAt.getTime() >= DISCONNECT_NOTICE_DELAY_MS ||
        e.disconnectedAt.getTime() <= limit,
    );
    const ids = chosen.map((e) => `${e.instanceId}@${e.disconnectedAt.getTime()}`).sort();
    batches.push({
      tenantId,
      instanceIds: chosen.map((e) => e.instanceId),
      instances: chosen.map((e) => ({
        name: e.name,
        phone: e.phone,
        disconnectedAt: e.disconnectedAt,
      })),
      idempotencyKey: `zapet-disconnect-${tenantId}-${hash(ids.join(','))}`,
    });
  }
  return batches.sort((a, b) => a.tenantId.localeCompare(b.tenantId));
}

/** FNV-1a de 32 bits em hex: só para encurtar a chave, não é segurança. */
function hash(value: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < value.length; i++) {
    h ^= value.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}
