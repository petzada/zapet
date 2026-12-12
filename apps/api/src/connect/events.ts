// Ponte entre os eventos do fornecedor (F3-03) e o link de conexão (F3-05): quando o WhatsApp de
// uma instância conecta (`instance.connected`), o link que valia vira usado (uma conexão por link,
// D-14) e a página aberta dele recebe `connected` na hora pelo WebSocket.
//
// Roda depois do commit dos eventos, por melhor esforço: falha aqui nunca volta a mensagem para a
// fila (a página também lê o estado pelas rotas HTTP). Nada é logado (o número é dado pessoal).
import type { WebhookEvent } from '@zapet/contracts';
import type { Db } from '@zapet/db';
import type { LiveNamespace } from '../live/protocol.js';
import { broadcastConnectStatus, statusMessage } from './live.js';
import { markInstanceConnected } from './store.js';

/** Instância dona dos eventos (o mínimo do `InstanceContext` do consumidor). */
export interface ConnectEventsTarget {
  readonly tenantId: string;
  readonly instanceId: string;
}

/** Marca e avisa os links da instância se ela conectou nesta leva. Nunca lança. */
export async function notifyConnectLinks(
  db: Db,
  live: LiveNamespace | undefined,
  target: ConnectEventsTarget,
  events: readonly WebhookEvent[],
): Promise<void> {
  const connected = events.findLast((event) => event.type === 'instance.connected');
  if (!connected) return;
  try {
    const linkIds = await db.withTenant(target.tenantId, (tx) =>
      markInstanceConnected(tx, target.tenantId, target.instanceId),
    );
    const message = statusMessage('connected', connected.connected_phone);
    for (const linkId of linkIds) {
      await broadcastConnectStatus(live, target.tenantId, linkId, message);
    }
  } catch {
    // Melhor esforço: a página aberta descobre pelo `GET /connect/{token}`.
  }
}
