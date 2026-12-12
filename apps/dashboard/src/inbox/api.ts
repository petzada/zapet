// O que a tela Inbox (F3-21) precisa do servidor: as instâncias do projeto e do modo, as conversas
// e as mensagens de cada uma (com a busca de texto, F8-02), os números do contato, exportar e
// apagar os dados dele (LGPD, F3-08), ligar a Inbox e devolver a conversa ao agente (D-138).
// É só o contrato da tela: quem fala com a API é `http.ts`; o servidor em memória dos testes e do
// `pnpm dev` é `testing/fakes.ts`.
//
// Conteúdo de mensagem é dado de terceiro: chega aqui como texto puro e a tela só o mostra como
// texto (React escapa), nunca como HTML.
import type { InboxMessage, InstanceStatus } from '@zapet/contracts';

export type InboxMode = 'test' | 'live';

/** Instância como a Inbox usa: nome para a etiqueta e estado para a faixa de desconectada. */
export interface InboxInstance {
  readonly id: string;
  readonly projectId: string;
  readonly name: string;
  /** Número conectado, já formatado; `null` sem número. */
  readonly phone: string | null;
  readonly status: InstanceStatus;
}

/** Prévia da última mensagem, na lista. */
export interface ChatPreview {
  readonly type: string;
  readonly text: string | null;
  readonly fromMe: boolean;
  readonly deleted: boolean;
  readonly seconds: number | null;
}

export interface PanelChat {
  /** `chat_...`, o mesmo dos eventos e do envio. */
  readonly id: string;
  readonly instanceId: string;
  readonly type: 'user' | 'group';
  /** Telefone já formatado (`+55 11 98123-4567`), ou `null` em grupo e enquanto não se sabe. */
  readonly phone: string | null;
  readonly name: string | null;
  readonly lastMessageAt: string;
  readonly createdAt: string;
  readonly preview: ChatPreview | null;
}

export interface ChatPage {
  readonly chats: readonly PanelChat[];
  readonly hasMore: boolean;
  /** `false` é "só relay" (F3-08): nada fica guardado. */
  readonly inboxEnabled: boolean;
  /** Dias guardados (D-140: 7, 30 ou 90). */
  readonly retentionDays: number;
}

export interface PanelMessage {
  readonly id: string;
  readonly chatId: string;
  readonly instanceId: string;
  readonly fromMe: boolean;
  readonly source: InboxMessage['source'];
  readonly status: InboxMessage['status'];
  readonly type: string;
  /** Texto (`text`) ou legenda da mídia. */
  readonly text: string | null;
  readonly filename: string | null;
  readonly seconds: number | null;
  /** URL assinada curta da mídia (10 min), ou `null`. */
  readonly mediaUrl: string | null;
  readonly createdAt: string;
  readonly editedAt: string | null;
  readonly deletedAt: string | null;
  /** Nome do agente que respondeu (D-138), ou `null`. */
  readonly agentName: string | null;
  /** O item como a `/v1` devolve, para "Ver na API". */
  readonly raw: InboxMessage;
}

export interface MessagePage {
  /** Da mais nova para a mais antiga, como a API. */
  readonly messages: readonly PanelMessage[];
  readonly hasMore: boolean;
  /** Conversas citadas na página (nome dos resultados da busca). */
  readonly chats: readonly PanelChat[];
  readonly retentionDays: number;
}

export interface MessageQuery {
  readonly chatId?: string;
  /** Trecho buscado (3 a 100 caracteres). */
  readonly q?: string;
  readonly startingAfter?: string;
}

export type AgentPause = 'phone' | 'handoff';

export interface ChatDetail {
  readonly chat: PanelChat;
  readonly messages: number;
  readonly received: number;
  readonly agentPausedUntil: string | null;
  readonly agentPauseReason: AgentPause | null;
  readonly retentionDays: number;
}

export type ExportFormat = 'json' | 'csv';

export interface InboxApi {
  /** Instâncias do projeto no modo pedido. */
  instances(projectId: string, mode: InboxMode): Promise<readonly InboxInstance[]>;
  /** Conversas da instância, da última mensagem para a mais antiga. */
  chats(instanceId: string, startingAfter?: string): Promise<ChatPage>;
  /** Mensagens: de uma conversa (`chatId`) ou as que têm o trecho buscado (`q`). */
  messages(instanceId: string, query: MessageQuery): Promise<MessagePage>;
  /** Números do contato e a pausa do agente. */
  chat(instanceId: string, chatId: string): Promise<ChatDetail>;
  /** Devolve a conversa ao agente (tira a pausa). */
  resumeAgent(instanceId: string, chatId: string): Promise<ChatDetail>;
  /** Exportação dos dados do contato (LGPD), pronta para baixar. */
  exportChat(instanceId: string, chatId: string, format: ExportFormat): Promise<Blob>;
  /** Apaga de vez os dados do contato no Zapet. */
  deleteChat(instanceId: string, chatId: string): Promise<{ readonly deletedMessages: number }>;
  /** Liga ou desliga a Inbox da instância; devolve o estado novo. */
  setInbox(instanceId: string, enabled: boolean): Promise<boolean>;
}

/** Tamanho do trecho que a busca aceita (o mesmo da API, F8-02). */
export const SEARCH_MIN = 3;
export const SEARCH_MAX = 100;
