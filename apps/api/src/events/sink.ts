// Destino dos eventos Zapet já traduzidos. A entrega ao cliente (endpoint do projeto, HMAC,
// retries, log de entregas) é da F2-10 (`apps/api/webhooks`), que pluga aqui o próprio `EventSink`.
//
// Contrato: `deliver` roda dentro da transação do tenant que gravou o estado (dedupe, chats,
// conexão). Se ele lançar, a transação desfaz e a mensagem da fila volta (retry); na próxima
// tentativa os mesmos eventos saem com os mesmos `evt_...` (ids derivados), e o cliente
// deduplica pelo `id` (D-93.6). Por isso a entrega precisa ser rápida (enfileirar, não chamar o
// cliente) e aceitar repetição do mesmo `id`.
import type { WebhookEvent } from '@zapet/contracts';
import type { EventsLogger } from './log.js';

export interface EventSink {
  deliver(tenantId: string, events: readonly WebhookEvent[]): Promise<void>;
}

/**
 * Destino provisório até a F2-10: só conta os eventos no log, por tipo, sem conteúdo nem
 * telefone (D-40). Os eventos não chegam ao cliente enquanto isso.
 */
export function countingSink(logger: EventsLogger): EventSink {
  return {
    async deliver(_tenantId, events) {
      if (events.length === 0) return;
      const types: Record<string, number> = {};
      for (const event of events) types[event.type] = (types[event.type] ?? 0) + 1;
      logger({ level: 'info', event: 'events_undelivered', count: events.length, types });
    },
  };
}
