// Publicação no inspetor ao vivo (F2-12): leva um evento recém-nascido ao DO do projeto dele,
// que repassa para os painéis conectados. Melhor esforço: o inspetor é só uma janela; falhar
// aqui nunca derruba quem gerou o evento (a entrega por webhook segue pelo seu caminho).
//
// Nada é logado: o evento pode trazer conteúdo de mensagem (D-40, D-73).
import type { WebhookEvent } from '@zapet/contracts';
import { fromPublicId } from '../ids.js';
import { LIVE_ORIGIN, type LiveNamespace, liveStub } from './protocol.js';

/** Publica o evento para os painéis do projeto. Nunca lança. */
export async function publishLiveEvent(
  namespace: LiveNamespace | undefined,
  tenantId: string,
  event: WebhookEvent,
): Promise<void> {
  if (!namespace) return;
  const projectId = fromPublicId('proj', event.project_id);
  if (!projectId) return;
  try {
    const response = await liveStub(namespace, tenantId, projectId).fetch(
      new Request(`${LIVE_ORIGIN}/publish`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(event),
      }),
    );
    await response.body?.cancel();
  } catch {
    // Sem painel para avisar não é erro de ninguém.
  }
}

/**
 * Publica uma leva de eventos do mesmo tenant, em ordem (o painel vê na ordem em que nasceram).
 * Nunca lança. Usado pelo consumidor dos eventos de produção (F3-03), depois do commit.
 */
export async function publishLiveEvents(
  namespace: LiveNamespace | undefined,
  tenantId: string,
  events: readonly WebhookEvent[],
): Promise<void> {
  if (!namespace) return;
  for (const event of events) await publishLiveEvent(namespace, tenantId, event);
}
