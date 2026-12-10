// Destino dos eventos Zapet já traduzidos. Em produção é a entrega da F2-10 (`webhookSink`):
// grava as entregas em `webhook_deliveries` e enfileira em `zapet-webhook-deliveries`; o
// endpoint do cliente, a assinatura e as novas tentativas são de lá (`apps/api/src/webhooks`).
//
// Contrato: `deliver` roda dentro da transação do tenant que gravou o estado (dedupe, chats,
// conexão) e recebe essa transação. Se ele lançar, a transação desfaz e a mensagem da fila volta
// (retry); na próxima tentativa os mesmos eventos saem com os mesmos `evt_...` (ids derivados),
// e a entrega é única por (endpoint, evento), com o cliente deduplicando pelo `id` (D-93.6). Por
// isso a entrega precisa ser rápida (enfileirar, não chamar o cliente) e aceitar repetição.
import type { WebhookEvent } from '@zapet/contracts';
import type { TenantTx } from '@zapet/db';
import { dispatchEventsInTx, type WebhookQueue } from '../webhooks/queue.js';
import type { EventsLogger } from './log.js';

export interface EventSink {
  deliver(tx: TenantTx, tenantId: string, events: readonly WebhookEvent[]): Promise<void>;
}

/** Entrega da F2-10: cria as entregas na mesma transação e enfileira as dos endpoints ativos. */
export function webhookSink(queue: WebhookQueue): EventSink {
  return {
    async deliver(tx, tenantId, events) {
      if (events.length === 0) return;
      await dispatchEventsInTx(tx, queue, tenantId, events);
    },
  };
}

/**
 * Destino sem a entrega configurada (sem a fila ou sem `WEBHOOK_SECRETS_KEY`, como a F2-10 faz
 * com quem gera evento): o estado é gravado e os eventos só são contados no log, por tipo, sem
 * conteúdo nem telefone (D-40). Esses eventos não chegam ao cliente.
 */
export function countingSink(logger: EventsLogger): EventSink {
  return {
    async deliver(_tx, _tenantId, events) {
      if (events.length === 0) return;
      const types: Record<string, number> = {};
      for (const event of events) types[event.type] = (types[event.type] ?? 0) + 1;
      logger({ level: 'info', event: 'events_undelivered', count: events.length, types });
    },
  };
}
