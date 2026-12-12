// Fila das execuções do agente (`zapet-agent-runs`, F8-04): o agente nunca roda no caminho do
// webhook do fornecedor nem da requisição do gatilho. O próprio Worker da API produz e consome.
//
// - `reply`: cada `message.received` de uma conversa com agente vira uma mensagem com atraso
//   (`AGENT_DEBOUNCE_SECONDS`). Quando ela chega, só a da última mensagem recebida segue: as
//   anteriores da sequência saem sem nada a fazer, e a resposta cobre a sequência inteira.
// - `start`: o gatilho (`POST /v1/agents/{id}/start`) grava a execução e enfileira sem atraso.
//
// A mensagem da fila só leva ids opacos: nunca conteúdo nem telefone (D-40).

export const AGENT_QUEUE_NAME = 'zapet-agent-runs';

/**
 * Espera antes de responder, para juntar as mensagens em sequência (quem manda "oi", "tudo bem?"
 * e a pergunta em três mensagens recebe uma resposta só). Constante no código (D-110).
 */
export const AGENT_DEBOUNCE_SECONDS = 8;

export type AgentQueueMessage =
  | {
      readonly v: 1;
      readonly kind: 'reply';
      readonly tenant_id: string;
      readonly instance_id: string;
      readonly chat_id: string;
      /** `msg_...` da mensagem recebida que agendou esta execução. */
      readonly message_id: string;
    }
  | {
      readonly v: 1;
      readonly kind: 'start';
      readonly tenant_id: string;
      /** Uuid da linha em `agent_runs`. */
      readonly run_id: string;
    };

/** O mínimo da fila (binding `AGENT_RUNS`). */
export interface AgentQueue {
  send(message: AgentQueueMessage, options?: { delaySeconds?: number }): Promise<unknown>;
}

export function agentQueueFromEnv(env: {
  readonly AGENT_RUNS?: AgentQueue | undefined;
}): AgentQueue | null {
  return env.AGENT_RUNS ?? null;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isAgentQueueMessage(value: unknown): value is AgentQueueMessage {
  if (typeof value !== 'object' || value === null) return false;
  const m = value as Record<string, unknown>;
  if (m.v !== 1 || typeof m.tenant_id !== 'string' || !UUID_RE.test(m.tenant_id)) return false;
  if (m.kind === 'reply') {
    return (
      typeof m.instance_id === 'string' &&
      UUID_RE.test(m.instance_id) &&
      typeof m.chat_id === 'string' &&
      /^chat_[A-Za-z0-9]{22}$/.test(m.chat_id) &&
      typeof m.message_id === 'string' &&
      /^msg_[A-Za-z0-9]{22}$/.test(m.message_id)
    );
  }
  if (m.kind === 'start') return typeof m.run_id === 'string' && UUID_RE.test(m.run_id);
  return false;
}
