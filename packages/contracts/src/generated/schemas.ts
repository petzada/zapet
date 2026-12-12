// ARQUIVO GERADO por scripts/generate.ts a partir de openapi.yaml. Não edite à mão.
// Para mudar um tipo, edite a OpenAPI e rode `pnpm --filter @zapet/contracts generate`.

/**
 * Catálogo fechado de `code` de erro (D-93.3). Todo erro da API usa um destes
 * valores; um `code` novo entra aqui antes de ser usado (PLANO.md §1.2, regra 4).
 * Cada um tem página em `https://docs.zapet.dev/errors/<code>`.
 */
export type ErrorCode =
  | 'invalid_request'
  | 'validation_failed'
  | 'invalid_phone'
  | 'idempotency_key_reused'
  | 'invalid_api_key'
  | 'payment_required'
  | 'quota_exceeded'
  | 'account_suspended'
  | 'browser_requests_blocked'
  | 'not_found'
  | 'instance_disconnected'
  | 'instance_mode_mismatch'
  | 'rate_limited'
  | 'internal_error'
  | 'provider_unavailable'
  | 'connect_link_expired'
  | 'connect_link_revoked';
/**
 * Tipos de evento (D-24, D-93.6, D-119). Novos tipos podem surgir dentro da
 * v1: ignore os que você não conhece (D-48).
 */
export type WebhookEventType =
  | 'message.received'
  | 'message.sent'
  | 'message.status'
  | 'message.failed'
  | 'message.edited'
  | 'message.deleted'
  | 'instance.connected'
  | 'instance.disconnected'
  | 'instance.phone_changed'
  | 'group.participants_changed';
/**
 * De onde partiu a ação que gerou o evento.
 */
export type WebhookEventSource = 'api' | 'phone' | 'playground' | 'mcp';
/**
 * `test` para o sandbox (`zp_test_`), `live` para produção (`zp_live_`).
 */
export type InstanceMode = 'test' | 'live';
/**
 * Estado da conexão. Instância de teste já nasce `connected` (D-26). Novos
 * valores podem surgir dentro da v1: trate os desconhecidos (D-48).
 */
export type InstanceStatus = 'created' | 'connecting' | 'connected' | 'disconnected';
/**
 * Tipo da mensagem (D-22). Novos tipos podem surgir dentro da v1: trate os
 * desconhecidos (D-48).
 */
export type MessageType =
  | 'text'
  | 'image'
  | 'video'
  | 'audio'
  | 'document'
  | 'sticker'
  | 'location'
  | 'contact'
  | 'reaction';
/**
 * Estado público da mensagem (D-78): `queued → sent → delivered → read | failed`.
 * O envio responde `sent` ou `queued`; os demais chegam por webhook.
 */
export type MessageStatus = 'queued' | 'sent' | 'delivered' | 'read' | 'failed';

/**
 * Erro no formato RFC 9457 (`application/problem+json`) com os membros de
 * extensão do Zapet (D-21, D-93.3). `title`, `detail` e `hint` em português;
 * `code` em inglês (D-17). Não existe campo `message`: o texto vai em `detail`.
 */
export interface Problem {
  /**
   * Página da documentação deste erro, escrita para humanos e IA.
   */
  type: string;
  /**
   * Resumo curto do erro, em português. Igual para todo erro com o mesmo `code`.
   */
  title: string;
  /**
   * O mesmo status HTTP da resposta.
   */
  status: number;
  /**
   * O que aconteceu nesta requisição, em português.
   */
  detail: string;
  /**
   * Path da requisição que falhou.
   */
  instance: string;
  code: ErrorCode;
  /**
   * Próximo passo concreto para resolver, em português.
   */
  hint?: string;
  /**
   * Id da requisição, para buscar no suporte.
   */
  request_id: string;
  /**
   * Segundos até poder tentar de novo (429 e 503). Igual ao header `Retry-After`.
   */
  retry_after?: number;
}
/**
 * Formato de toda lista paginada (D-50). Cada rota de lista estende este
 * schema com o tipo dos itens de `data`. Ordem decrescente por padrão
 * (D-93.14); o cursor da próxima página é o `id` do último item.
 */
export interface ListEnvelope {
  data: unknown[];
  /**
   * `true` se existem mais itens depois desta página.
   */
  has_more: boolean;
}
/**
 * Envelope único de todo evento de webhook (D-93.6). O conteúdo específico do
 * tipo fica em `data`. Entrega at-least-once, sem ordem: deduplique pelo `id`.
 */
export interface WebhookEvent {
  /**
   * Id único do evento. Use para deduplicar.
   */
  id: string;
  type: WebhookEventType;
  /**
   * Quando o evento aconteceu (ISO 8601, UTC).
   */
  created_at: string;
  /**
   * `true` para produção (`zp_live_`), `false` para o sandbox (`zp_test_`).
   */
  livemode: boolean;
  /**
   * Id do projeto dono da instância.
   */
  project_id: string;
  /**
   * Id imutável da instância (D-18).
   */
  instance_id: string;
  /**
   * Número conectado na instância (E.164), ou `null` se nenhum estiver conectado.
   */
  connected_phone: string | null;
  /**
   * Versão da API que montou o payload.
   */
  api_version: string;
  /**
   * Se a mensagem saiu da própria instância. `null` em eventos que não são de mensagem.
   */
  from_me: boolean | null;
  /**
   * Origem da ação. `null` quando não se aplica (ex.: eventos de conexão).
   */
  source: WebhookEventSource | null;
  /**
   * `true` quando o evento é um reenvio de backlog pausado (D-93.9).
   */
  redelivered: boolean;
  /**
   * Conteúdo do evento; o formato depende de `type`.
   */
  data: {
    [k: string]: unknown | undefined;
  };
}
/**
 * Uma instância (um número de WhatsApp) do projeto (D-18, D-80).
 */
export interface Instance {
  /**
   * Id imutável da instância (D-18).
   */
  id: string;
  /**
   * Id do projeto dono da instância. Nunca muda (D-105).
   */
  project_id: string;
  /**
   * Nome de exibição. Renomear não muda o id.
   */
  name: string;
  mode: InstanceMode;
  status: InstanceStatus;
  /**
   * Número conectado (E.164), ou `null` se nenhum estiver conectado. No sandbox é um número simulado.
   */
  connected_phone: string | null;
  /**
   * Quando a instância foi criada (ISO 8601, UTC).
   */
  created_at: string;
  /**
   * Última alteração (ISO 8601, UTC).
   */
  updated_at: string;
}
/**
 * Corpo opcional de `connect`.
 */
export interface InstanceConnectRequest {
  /**
   * Número que vai ser conectado (E.164). Com ele, a resposta traz também o
   * código de pareamento (D-107). Sem ele, só o QR.
   */
  phone?: string;
}
/**
 * Resposta de `connect`.
 */
export interface InstanceConnect {
  instance: Instance;
  /**
   * QR como data URI PNG, ou `null` se a instância já está conectada (e no sandbox).
   */
  qr_code: string | null;
  /**
   * Código de pareamento, quando pedido com `phone` e disponível (D-107).
   */
  pairing_code: string | null;
}
/**
 * Resposta de `GET /v1/instances/{instance_id}/qr`.
 */
export interface InstanceQr {
  instance: Instance;
  /**
   * QR atual como data URI PNG, ou `null` se conectada ou sem conexão aberta.
   */
  qr_code: string | null;
}
/**
 * Página de instâncias no formato do `ListEnvelope` (D-50).
 */
export interface InstanceList {
  data: Instance[];
  /**
   * `true` se existem mais itens depois desta página.
   */
  has_more: boolean;
}
/**
 * Corpo opcional da criação. Sem `name`, a instância se chama "Instância de teste".
 */
export interface InstanceCreateRequest {
  /**
   * Nome de exibição, de 1 a 100 caracteres.
   */
  name?: string;
}
export interface InstanceUpdateRequest {
  /**
   * Nome de exibição novo, de 1 a 100 caracteres.
   */
  name: string;
}
/**
 * Mídia de saída por URL pública `https` (D-23). `base64` e `media_id` chegam
 * com o upload de mídia.
 */
export interface MediaInput {
  /**
   * URL `https` do arquivo.
   */
  url: string;
  /**
   * Legenda (imagem, vídeo e documento).
   */
  caption?: string;
  /**
   * Nome do arquivo. Obrigatório em `document`.
   */
  filename?: string;
  /**
   * Em `audio`, `true` manda como mensagem de voz (gravada na hora).
   */
  voice?: boolean;
}
/**
 * Corpo do envio (D-22): `to` e **exatamente uma** chave de tipo (`text`, `image`,
 * `video`, `audio`, `document`, `sticker`, `location`, `contact` ou `reaction`).
 * Nenhuma ou mais de uma gera `422 validation_failed`. `type` é opcional e, se
 * vier, precisa ser igual à chave presente.
 */
export interface MessageSendRequest {
  /**
   * Destino (D-19): telefone em qualquer formato ou `chat_id` (`chat_...`)
   * recebido num evento.
   */
  to: string;
  type?: MessageType;
  /**
   * Texto da mensagem, até 4.096 caracteres.
   */
  text?: string;
  image?: MediaInput;
  video?: MediaInput;
  audio?: MediaInput;
  document?: MediaInput;
  sticker?: MediaInput;
  location?: {
    latitude: number;
    longitude: number;
    name?: string;
    address?: string;
  };
  contact?: {
    /**
     * Nome do contato compartilhado.
     */
    name: string;
    /**
     * Telefone do contato, nos mesmos formatos aceitos em `to`.
     */
    phone: string;
  };
  reaction?: {
    /**
     * Id da mensagem que recebe a reação.
     */
    message_id: string;
    /**
     * Emoji da reação. String vazia remove a reação.
     */
    emoji: string;
  };
}
/**
 * Conversa de destino (D-19). O `chat_id` é estável e opaco: o mesmo contato tem
 * sempre o mesmo `chat_id` no envio e nos eventos recebidos.
 */
export interface Chat {
  chat_id: string;
  type: 'user' | 'group';
  /**
   * Telefone do contato (E.164), ou `null` em grupos.
   */
  phone: string | null;
  /**
   * Nome do contato, quando conhecido.
   */
  name: string | null;
}
/**
 * Mensagem enviada (D-22, D-78).
 */
export interface Message {
  /**
   * Id da mensagem. É o `message_id` dos eventos `message.*`.
   */
  id: string;
  instance_id: string;
  status: MessageStatus;
  type: MessageType;
  chat: Chat;
  /**
   * Quando o Zapet recebeu o envio (ISO 8601, UTC).
   */
  created_at: string;
}
/**
 * Conversa da Inbox (D-15, D-19).
 */
export interface InboxChat {
  /**
   * `chat_id` estável da conversa, o mesmo dos eventos e do envio (`to`).
   */
  id: string;
  type: 'user' | 'group';
  /**
   * Telefone do contato (E.164); `null` em grupos ou enquanto não é conhecido.
   */
  phone: string | null;
  /**
   * Nome do contato ou do grupo, quando conhecido.
   */
  name: string | null;
  /**
   * Data da última mensagem da conversa (ISO 8601, UTC).
   */
  last_message_at: string;
  /**
   * Quando o Zapet conheceu a conversa (ISO 8601, UTC).
   */
  created_at: string;
}
/**
 * Página de conversas no formato do `ListEnvelope` (D-50).
 */
export interface InboxChatList {
  data: InboxChat[];
  /**
   * `true` se existem mais itens depois desta página.
   */
  has_more: boolean;
}
/**
 * Contato da Inbox (D-15, D-19).
 */
export interface InboxContact {
  /**
   * `chat_id` estável do contato, o mesmo dos eventos e do envio (`to`).
   */
  id: string;
  /**
   * Telefone (E.164), ou `null` enquanto o WhatsApp não informou.
   */
  phone: string | null;
  /**
   * Nome do contato, quando conhecido.
   */
  name: string | null;
  /**
   * Quando o Zapet conheceu o contato (ISO 8601, UTC).
   */
  created_at: string;
  /**
   * Última mudança de nome ou telefone (ISO 8601, UTC).
   */
  updated_at: string;
}
/**
 * Página de contatos no formato do `ListEnvelope` (D-50).
 */
export interface InboxContactList {
  data: InboxContact[];
  /**
   * `true` se existem mais itens depois desta página.
   */
  has_more: boolean;
}
/**
 * Mensagem da Inbox (D-15). O conteúdo segue o `message` dos eventos e o corpo do
 * envio (D-22): `type` e uma chave com o mesmo nome (`text`, `image`, `location`...),
 * mais `reply_to` quando é resposta. Tipos novos podem surgir dentro da v1: ignore as
 * chaves que você não conhece (D-48).
 */
export interface InboxMessage {
  /**
   * Id da mensagem, o mesmo `message_id` dos eventos `message.*`.
   */
  id: string;
  instance_id: string;
  /**
   * Conversa da mensagem.
   */
  chat_id: string;
  /**
   * Em grupo, o `chat_id` de quem mandou; `null` na conversa individual.
   */
  sender_chat_id: string | null;
  /**
   * `true` se a instância mandou (pela API ou pelo celular).
   */
  from_me: boolean;
  source: WebhookEventSource;
  /**
   * Estado da enviada (D-78); `null` nas recebidas.
   */
  status: MessageStatus | null;
  /**
   * Tipo da mensagem (D-22). Trate os desconhecidos (D-48).
   */
  type: string;
  /**
   * Texto, quando `type` é `text`.
   */
  text?: string;
  /**
   * Id da mensagem respondida.
   */
  reply_to?: string;
  /**
   * Data da mensagem (ISO 8601, UTC).
   */
  created_at: string;
  /**
   * Quando foi editada pela última vez, ou `null`.
   */
  edited_at: string | null;
  /**
   * Quando foi apagada para todos (o conteúdo sai junto), ou `null`.
   */
  deleted_at: string | null;
}
/**
 * Página de mensagens no formato do `ListEnvelope` (D-50).
 */
export interface InboxMessageList {
  data: InboxMessage[];
  /**
   * `true` se existem mais itens depois desta página.
   */
  has_more: boolean;
}
/**
 * Exportação dos dados de uma conversa (LGPD, D-63).
 */
export interface InboxChatExport {
  chat: InboxChatExportChat;
  /**
   * `chat_id`s fundidos nesta conversa (LID + telefone do mesmo contato, D-19).
   */
  merged_chat_ids: string[];
  /**
   * As mensagens guardadas, da mais antiga para a mais nova.
   */
  messages: InboxMessage[];
  /**
   * `true` se a conversa tem mais de 10.000 mensagens e só as primeiras vieram.
   */
  truncated: boolean;
  /**
   * Quando a exportação foi gerada (ISO 8601, UTC).
   */
  exported_at: string;
}
/**
 * A conversa exportada, com o que a Inbox sabe do contato ou do grupo.
 */
export interface InboxChatExportChat {
  /**
   * `chat_id` estável da conversa.
   */
  id: string;
  type: 'user' | 'group';
  /**
   * Telefone do contato (E.164); `null` em grupos ou enquanto não é conhecido.
   */
  phone: string | null;
  /**
   * Nome do contato ou do grupo, quando conhecido.
   */
  name: string | null;
  /**
   * Data da última mensagem guardada (ISO 8601, UTC), ou `null`.
   */
  last_message_at: string | null;
  /**
   * Quando o Zapet conheceu a conversa (ISO 8601, UTC).
   */
  created_at: string;
  /**
   * Última mudança de nome ou telefone (ISO 8601, UTC).
   */
  updated_at: string;
}
/**
 * Resultado de apagar os dados de uma conversa (LGPD, D-63).
 */
export interface InboxChatDeletion {
  /**
   * O `chat_id` pedido.
   */
  chat_id: string;
  deleted: true;
  /**
   * A conversa e as fundidas nela (D-19), todas apagadas.
   */
  deleted_chat_ids: string[];
  /**
   * Quantas mensagens saíram da Inbox.
   */
  deleted_messages: number;
  /**
   * Quantas entregas de webhook já terminadas tiveram o `data` mascarado no log.
   */
  masked_deliveries: number;
}
/**
 * Configuração da Inbox da instância (D-63).
 */
export interface InboxSettings {
  instance_id: string;
  /**
   * `false` no modo só relay: nada é guardado e o log de entregas mascara o `data`.
   */
  enabled: boolean;
}
export interface InboxSettingsUpdateRequest {
  /**
   * `false` desliga a Inbox (modo só relay); `true` volta a guardar.
   */
  enabled: boolean;
  /**
   * Ao desligar, o que fazer com o que já está guardado: `expire` (padrão) deixa sair
   * na retenção normal; `delete` apaga agora as mensagens e mascara o log de entregas
   * já terminadas. Ignorado com `enabled: true`.
   */
  existing_data?: 'expire' | 'delete';
}
export interface HealthResponse {
  status: 'ok';
}

export const ErrorCodeValues = [
  'invalid_request',
  'validation_failed',
  'invalid_phone',
  'idempotency_key_reused',
  'invalid_api_key',
  'payment_required',
  'quota_exceeded',
  'account_suspended',
  'browser_requests_blocked',
  'not_found',
  'instance_disconnected',
  'instance_mode_mismatch',
  'rate_limited',
  'internal_error',
  'provider_unavailable',
  'connect_link_expired',
  'connect_link_revoked',
] as const satisfies readonly ErrorCode[];

export const WebhookEventTypeValues = [
  'message.received',
  'message.sent',
  'message.status',
  'message.failed',
  'message.edited',
  'message.deleted',
  'instance.connected',
  'instance.disconnected',
  'instance.phone_changed',
  'group.participants_changed',
] as const satisfies readonly WebhookEventType[];

export const WebhookEventSourceValues = [
  'api',
  'phone',
  'playground',
  'mcp',
] as const satisfies readonly WebhookEventSource[];

export const InstanceModeValues = ['test', 'live'] as const satisfies readonly InstanceMode[];

export const InstanceStatusValues = [
  'created',
  'connecting',
  'connected',
  'disconnected',
] as const satisfies readonly InstanceStatus[];

export const MessageTypeValues = [
  'text',
  'image',
  'video',
  'audio',
  'document',
  'sticker',
  'location',
  'contact',
  'reaction',
] as const satisfies readonly MessageType[];

export const MessageStatusValues = [
  'queued',
  'sent',
  'delivered',
  'read',
  'failed',
] as const satisfies readonly MessageStatus[];
