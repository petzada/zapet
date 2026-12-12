// Rotas do painel para a tela Inbox (F3-21): contrato interno entre a API
// (`apps/api/src/dashboard/inbox.ts`) e o painel (`apps/dashboard/src/inbox`). Como as outras rotas
// `/dashboard/*`, não é API pública e não está na OpenAPI: quem chama é o painel, com o cookie de
// sessão (nunca uma API key). As regras são as da Inbox pública (F3-06, F3-08, F8-02): o servidor
// usa os mesmos stores (retenção da instância, busca `q`, exportar e apagar o contato), com a
// instância conferida contra a conta da sessão.
//
// - `GET    /dashboard/inbox/instances/{instance_id}/chats?limit=&starting_after=`
//                                       → `DashboardInboxChatList`: conversas com a prévia da
//                                         última mensagem, mais a Inbox ligada e o prazo
// - `GET    /dashboard/inbox/instances/{instance_id}/messages?chat_id=&q=&limit=&starting_after=`
//                                       → `DashboardInboxMessageList`: mensagens com URL assinada
//                                         curta da mídia e quem respondeu (agente ou celular)
// - `GET    /dashboard/inbox/instances/{instance_id}/chats/{chat_id}`
//                                       → `DashboardInboxChatDetail`: números do contato e a pausa
//                                         do agente nesta conversa
// - `POST   /dashboard/inbox/instances/{instance_id}/chats/{chat_id}/agent/resume`
//                                       → `DashboardInboxChatDetail`: devolve a conversa ao agente
// - `GET    /dashboard/inbox/instances/{instance_id}/chats/{chat_id}/data?format=json|csv`
//                                       → `InboxChatExport` (ou CSV), como a `/v1` (LGPD, D-63)
// - `DELETE /dashboard/inbox/instances/{instance_id}/chats/{chat_id}/data`
//                                       → `InboxChatDeletion`, como a `/v1`
// - `PATCH  /dashboard/inbox/instances/{instance_id}/inbox`
//                                       → `InboxSettingsUpdateRequest` → `InboxSettings`
//
// Campos em inglês e snake_case (D-17). Erros em problem+json (D-21).
import type { InboxChat, InboxMessage } from './generated/schemas.js';

/** Prefixo das rotas da Inbox do painel. */
export const DASHBOARD_INBOX_PATH = '/dashboard/inbox';

/** Validade da URL assinada da mídia mostrada no painel (bem menor que as 24 h da `/v1`). */
export const DASHBOARD_MEDIA_URL_TTL_SECONDS = 10 * 60;

/** Prévia da última mensagem da conversa, para a lista. Conteúdo de terceiro: texto puro. */
export interface DashboardInboxPreview {
  /** Tipo da mensagem (D-22): `text`, `image`, `audio`... Desconhecido vira texto genérico. */
  readonly type: string;
  /** Texto, legenda ou nome do arquivo; `null` quando não há. */
  readonly text: string | null;
  readonly from_me: boolean;
  /** Apagada para todos: o conteúdo já saiu. */
  readonly deleted: boolean;
  /** Duração do áudio ou vídeo, em segundos, quando conhecida. */
  readonly seconds: number | null;
}

/** Conversa como o painel recebe: a pública mais a prévia da última mensagem. */
export type DashboardInboxChat = InboxChat & {
  readonly last_message: DashboardInboxPreview | null;
};

export interface DashboardInboxChatList {
  readonly data: readonly DashboardInboxChat[];
  readonly has_more: boolean;
  /** `false` é "só relay" (F3-08): nada desta instância fica guardado. */
  readonly inbox_enabled: boolean;
  /** Dias que a instância guarda (D-140: 7, 30 ou 90), texto e mídia. */
  readonly retention_days: number;
}

/** Mídia da mensagem por URL assinada curta, servida pela própria API (nunca o fornecedor). */
export interface DashboardInboxMedia {
  readonly url: string;
  /** ISO 8601. Depois disso, a tela pede a lista de novo. */
  readonly expires_at: string;
}

/** Mensagem como o painel recebe: a pública (igual à `/v1`) mais o que só a tela usa. */
export interface DashboardInboxMessage {
  /** Exatamente o item de `GET /v1/instances/{id}/messages` ("Ver na API"). */
  readonly message: InboxMessage;
  /** URL assinada curta da mídia, ou `null` (sem mídia, vencida ou sem cópia). */
  readonly media: DashboardInboxMedia | null;
  /** Nome do agente que mandou esta resposta (D-138), ou `null`. */
  readonly agent_name: string | null;
}

export interface DashboardInboxMessageList {
  readonly data: readonly DashboardInboxMessage[];
  readonly has_more: boolean;
  /** Conversas citadas nesta página (nome e telefone para os resultados da busca). */
  readonly chats: readonly InboxChat[];
  readonly retention_days: number;
}

export type DashboardInboxAgentPause = 'phone' | 'handoff';

export interface DashboardInboxChatDetail {
  readonly chat: InboxChat;
  /** Mensagens guardadas no prazo da instância. */
  readonly messages: number;
  /** Das guardadas, quantas o contato mandou. */
  readonly received: number;
  /** Até quando o agente está pausado nesta conversa (ISO 8601), ou `null`. */
  readonly agent_paused_until: string | null;
  /** Por quê: o dono respondeu pelo celular, ou o agente passou para uma pessoa. */
  readonly agent_pause_reason: DashboardInboxAgentPause | null;
  readonly retention_days: number;
}
