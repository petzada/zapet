// Pausa do agente numa conversa (D-138), num lugar só: quem pausa e quem devolve ao agente usam
// estas funções, dentro da transação do tenant (`withTenant`), sempre com `tenant_id` no filtro
// e a RLS de `agent_conversations` como segunda barreira.
//
// - transbordo pelo celular (`signals.ts`): `reason: 'phone'`, renova até o maior prazo;
// - transbordo pedido pelo próprio agente (`run.ts`): `reason: 'handoff'`, sobrescreve;
// - eco do envio do agente lido como resposta do celular (`run.ts`): retoma só aquela pausa;
// - "Devolver ao agente" na Inbox do painel (F3-21): retoma a conversa e as fundidas nela.
//
// Nada aqui escreve log (D-40).
import type { TenantTx } from '@zapet/db';

/**
 * Quanto o agente fica pausado numa conversa depois da última resposta do dono pelo celular ou
 * do transbordo pedido pelo agente. Constante no código (D-110).
 */
export const AGENT_HANDOFF_PAUSE_HOURS = 12;

export type AgentPauseReason = 'phone' | 'handoff';

export interface AgentConversationScope {
  readonly tenantId: string;
  readonly instanceId: string;
}

/**
 * Pausa o agente na conversa por `AGENT_HANDOFF_PAUSE_HOURS`. `phone` guarda a mensagem que
 * causou a pausa (para desfazer se for eco do próprio agente) e nunca encurta uma pausa maior.
 */
export async function pauseAgentConversation(
  tx: TenantTx,
  scope: AgentConversationScope,
  chatId: string,
  input: { readonly reason: AgentPauseReason; readonly messageId?: string | null },
): Promise<void> {
  if (input.reason === 'phone') {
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
        scope.tenantId,
        scope.instanceId,
        chatId,
        AGENT_HANDOFF_PAUSE_HOURS,
        input.messageId ?? null,
      ],
    );
    return;
  }
  await tx.query(
    `INSERT INTO agent_conversations
       (tenant_id, instance_id, chat_id, paused_until, paused_reason)
     VALUES ($1, $2, $3, now() + make_interval(hours => $4), 'handoff')
     ON CONFLICT (instance_id, chat_id) DO UPDATE
       SET paused_until = EXCLUDED.paused_until, paused_reason = 'handoff',
           paused_message_id = NULL, updated_at = now()`,
    [scope.tenantId, scope.instanceId, chatId, AGENT_HANDOFF_PAUSE_HOURS],
  );
}

/**
 * Devolve a conversa ao agente: limpa a pausa das conversas dadas (a conversa e as fundidas nela,
 * D-19). Com `onlyPhoneMessageId`, só desfaz a pausa de celular causada por aquela mensagem (eco
 * do envio do próprio agente). Devolve quantas linhas mudaram.
 */
export async function resumeAgentConversation(
  tx: TenantTx,
  scope: AgentConversationScope,
  chatIds: readonly string[],
  options: { readonly onlyPhoneMessageId?: string } = {},
): Promise<number> {
  if (chatIds.length === 0) return 0;
  const only = options.onlyPhoneMessageId;
  const rows = await tx.query<{ chat_id: string }>(
    `UPDATE agent_conversations
        SET paused_until = NULL, paused_reason = NULL, paused_message_id = NULL,
            updated_at = now()
      WHERE tenant_id = $1 AND instance_id = $2 AND chat_id = ANY(string_to_array($3, ','))
        AND ($4::text IS NULL OR (paused_reason = 'phone' AND paused_message_id = $4::text))
      RETURNING chat_id`,
    [scope.tenantId, scope.instanceId, chatIds.join(','), only ?? null],
  );
  return rows.length;
}
