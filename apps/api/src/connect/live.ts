// Status ao vivo da página do link de conexão (F3-05, D-14): reaproveita o Durable Object do
// inspetor ao vivo (F2-12, binding `LIVE_INSPECTOR`) com um objeto próprio por link
// (`connect:<tenant>:<link>`), então a página de um link nunca recebe nada de outro link nem do
// inspetor do projeto (PLANO §1.2 regra 3).
//
// Quem avisa: a rota pública quando lê `connected`, o consumidor dos eventos do fornecedor
// (`instance.connected`, F3-03) e o painel ao cancelar ou trocar o link. Melhor esforço: falha
// aqui nunca derruba quem avisou (a página também lê o estado pelas rotas HTTP).
//
// Nada é logado: a mensagem leva o número mascarado (D-40, D-73).
import type { ConnectLiveMessage, ConnectPageStatus } from '@zapet/contracts';
import { isE164 } from '@zapet/provider';
import {
  LIVE_CLOSE_HEADER,
  LIVE_ORIGIN,
  LIVE_READY_HEADER,
  type LiveNamespace,
} from '../live/protocol.js';

/** Nome do DO da página de um link (uuid interno) de um tenant. */
export function connectObjectName(tenantId: string, linkId: string): string {
  return `connect:${tenantId}:${linkId}`;
}

function stub(namespace: LiveNamespace, tenantId: string, linkId: string) {
  return namespace.get(namespace.idFromName(connectObjectName(tenantId, linkId)) as never);
}

/** Mensagem de status, com o número já mascarado. */
export function statusMessage(
  status: ConnectPageStatus,
  phone: string | null,
  now: Date = new Date(),
): ConnectLiveMessage {
  return {
    type: 'status',
    status,
    connected_phone_masked: status === 'connected' ? maskPhone(phone) : null,
    at: now.toISOString(),
  };
}

/** Avisa as páginas abertas do link. Estado final fecha as conexões depois. Nunca lança. */
export async function broadcastConnectStatus(
  namespace: LiveNamespace | undefined,
  tenantId: string,
  linkId: string,
  message: ConnectLiveMessage,
): Promise<void> {
  if (!namespace) return;
  try {
    const response = await stub(namespace, tenantId, linkId).fetch(
      new Request(`${LIVE_ORIGIN}/broadcast`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(message.status !== 'waiting' && { [LIVE_CLOSE_HEADER]: '1' }),
        },
        body: JSON.stringify(message),
      }),
    );
    await response.body?.cancel();
  } catch {
    // Sem página aberta para avisar não é erro de ninguém.
  }
}

/** Abre o WebSocket da página no DO do link, com o estado atual como 1ª mensagem. */
export function openConnectSocket(
  namespace: LiveNamespace,
  tenantId: string,
  linkId: string,
  first: ConnectLiveMessage,
): Promise<Response> {
  return stub(namespace, tenantId, linkId).fetch(
    new Request(`${LIVE_ORIGIN}/connect`, {
      headers: { Upgrade: 'websocket', [LIVE_READY_HEADER]: JSON.stringify(first) },
    }),
  );
}

/**
 * Número mascarado para a página pública: o link pode ser reaberto por quem o recebeu, então só
 * DDI, DDD e os 4 últimos dígitos aparecem. `+5511987654321` → `+55 11 •••••-4321`.
 */
export function maskPhone(phone: string | null): string | null {
  if (phone === null || !isE164(phone)) return null;
  const digits = phone.slice(1);
  const last = digits.slice(-4);
  if (digits.startsWith('55') && (digits.length === 12 || digits.length === 13)) {
    const hidden = '•'.repeat(digits.length - 8);
    return `+55 ${digits.slice(2, 4)} ${hidden}-${last}`;
  }
  return `+${'•'.repeat(Math.max(0, digits.length - 4))}${last}`;
}
