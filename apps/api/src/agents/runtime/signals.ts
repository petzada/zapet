// Do consumidor dos eventos do fornecedor para o agente (F8-04, D-138). Roda dentro da transação
// do tenant que traduziu a entrega (`events/consumer.ts`), só com o que já está nos eventos Zapet:
//
// - `message.received` numa conversa individual de um número com agente ligado → execução
//   `reply` na fila, com atraso para juntar a sequência. Em grupo, o agente só responde quando é
//   mencionado (D-138): `mentions_me: true` no evento (F8-06).
// - `message.sent` com `source: phone` (o dono respondeu pelo celular) → transbordo: o agente
//   pausa naquela conversa por `AGENT_HANDOFF_PAUSE_HOURS`, renovado a cada resposta do celular.
//
// Nada aqui escreve log (os eventos têm conteúdo e telefone, D-40).
import type { WebhookEvent } from '@zapet/contracts';
import type { TenantTx } from '@zapet/db';
import type { InstanceContext } from '../../events/chats.js';
import type { AgentQueueMessage } from './queue.js';

/**
 * Quanto o agente fica pausado numa conversa depois da última resposta do dono pelo celular.
 * Constante no código (D-110).
 */
export const AGENT_HANDOFF_PAUSE_HOURS = 12;

const MESSAGE_ID_RE = /^msg_[A-Za-z0-9]{22}$/;
const CHAT_ID_RE = /^chat_[A-Za-z0-9]{22}$/;

/**
 * Lê os eventos de uma entrega: grava as pausas por transbordo e devolve as execuções a
 * enfileirar. Número sem agente ligado: nada (nem consulta além da primeira).
 */
export async function agentWorkFromEvents(
  tx: TenantTx,
  ctx: InstanceContext,
  events: readonly WebhookEvent[],
): Promise<AgentQueueMessage[]> {
  if (ctx.mode !== 'live') return [];
  const relevant = events.filter(
    (e) => e.type === 'message.received' || (e.type === 'message.sent' && e.source === 'phone'),
  );
  if (relevant.length === 0) return [];
  const [agent] = await tx.query(
    `SELECT 1 FROM agents
      WHERE tenant_id = $1 AND instance_id = $2 AND status = 'enabled'
      LIMIT 1`,
    [ctx.tenantId, ctx.instanceId],
  );
  if (!agent) return [];

  const jobs = new Map<string, AgentQueueMessage>();
  for (const event of relevant) {
    const data = event.data ?? {};
    const chat = objectOrNull(data.chat);
    const chatId = typeof chat?.chat_id === 'string' ? chat.chat_id : null;
    if (!chatId || !CHAT_ID_RE.test(chatId)) continue;

    if (event.type === 'message.received') {
      // Em grupo, só quando o número é mencionado (`mentions_me` da F8-06, que só vem com a flag
      // de grupos ligada para a conta). Sem o campo ou `false`, o agente fica quieto.
      const group = chat?.type === 'group';
      if (!group && chat?.type !== 'user') continue;
      if (group && data.mentions_me !== true) continue;
      const messageId = objectOrNull(data.message)?.id;
      if (typeof messageId !== 'string' || !MESSAGE_ID_RE.test(messageId)) continue;
      // Uma execução por conversa e entrega: a da última mensagem (a fila junta o resto).
      jobs.set(chatId, {
        v: 1,
        kind: 'reply',
        tenant_id: ctx.tenantId,
        instance_id: ctx.instanceId,
        chat_id: chatId,
        message_id: messageId,
      });
      continue;
    }

    // Transbordo pelo celular: pausa a conversa e descarta a execução desta entrega.
    jobs.delete(chatId);
    const messageId = typeof data.message_id === 'string' ? data.message_id : null;
    await tx.query(
      `INSERT INTO agent_conversations
         (tenant_id, instance_id, chat_id, paused_until, paused_reason, paused_message_id)
       VALUES ($1, $2, $3, now() + make_interval(hours => $4), 'phone', $5)
       ON CONFLICT (instance_id, chat_id) DO UPDATE
         SET paused_until = GREATEST(
               COALESCE(agent_conversations.paused_until, EXCLUDED.paused_until),
               EXCLUDED.paused_until),
             paused_reason = 'phone',
             paused_message_id = EXCLUDED.paused_message_id,
             updated_at = now()`,
      [
        ctx.tenantId,
        ctx.instanceId,
        chatId,
        AGENT_HANDOFF_PAUSE_HOURS,
        messageId && MESSAGE_ID_RE.test(messageId) ? messageId : null,
      ],
    );
  }
  return [...jobs.values()];
}

function objectOrNull(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}
