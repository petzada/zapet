// ARQUIVO GERADO por scripts/generate.ts a partir de packages/contracts/openapi.yaml.
// Não edite à mão: mude a OpenAPI e rode `pnpm --filter zapet generate`.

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
  | 'connect_link_revoked'
  | (string & {});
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
  | 'group.participants_changed'
  | (string & {});
/**
 * De onde partiu a ação que gerou o evento.
 */
export type WebhookEventSource = 'api' | 'phone' | 'playground' | 'mcp' | (string & {});
/**
 * `test` para o sandbox (`zp_test_`), `live` para produção (`zp_live_`).
 */
export type InstanceMode = 'test' | 'live' | (string & {});
/**
 * Estado da conexão. Instância de teste já nasce `connected` (D-26). Novos
 * valores podem surgir dentro da v1: trate os desconhecidos (D-48).
 */
export type InstanceStatus =
  | 'created'
  | 'connecting'
  | 'connected'
  | 'disconnected'
  | (string & {});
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
  | 'reaction'
  | (string & {});
/**
 * Estado público da mensagem (D-78): `queued → sent → delivered → read | failed`.
 * O envio responde `sent` ou `queued`; os demais chegam por webhook.
 */
export type MessageStatus = 'queued' | 'sent' | 'delivered' | 'read' | 'failed' | (string & {});
/**
 * Mídia de saída (D-23), por **exatamente uma** destas origens: `url` (https pública),
 * `base64` (o arquivo no corpo) ou `media_id` (de `POST /v1/media`). Nenhuma ou mais
 * de uma gera `422 validation_failed`. `base64` e `media_id` viram uma URL assinada
 * do Zapet, que o WhatsApp baixa.
 *
 * **Tamanho (D-129):** até 16 MB para `image`, `video`, `audio` e `sticker`; até
 * 100 MB para `document`.
 */
export type MediaInput = MediaInput1 & MediaInput2;
export type MediaInput1 =
  | {
      url: unknown;
    }
  | {
      base64: unknown;
    }
  | {
      media_id: unknown;
    };
/**
 * Tipo de mídia, o mesmo nome da chave no corpo do envio (D-22).
 */
export type MediaType = 'image' | 'video' | 'audio' | 'document' | 'sticker' | (string & {});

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
export interface MediaInput2 {
  /**
   * URL `https` do arquivo.
   */
  url?: string;
  /**
   * O arquivo em Base64, puro ou como data URL (`data:image/png;base64,...`). Fica
   * hospedado por 24 h, como um upload. Sem data URL, mande `mime_type`.
   */
  base64?: string;
  /**
   * Id de uma mídia ainda guardada (`POST /v1/media` ou recebida).
   */
  media_id?: string;
  /**
   * Tipo do arquivo em `base64` (ex.: `image/png`). Ignorado com `url`.
   */
  mime_type?: string;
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
 * Corpo `multipart/form-data` de `POST /v1/media`.
 */
export interface MediaUploadRequest {
  /**
   * O arquivo. O `Content-Type` da parte vira o `mime_type`.
   */
  file: string;
  type?: MediaType;
}
/**
 * Mídia hospedada pelo Zapet (D-23). `url` é uma URL assinada para baixar o arquivo,
 * válida até `url_expires_at` (no máximo 24 h). Depois de `expires_at` o arquivo é
 * apagado e o `id` responde `404 not_found`.
 */
export interface Media {
  /**
   * Id da mídia (`med_...`), para `media_id` no envio.
   */
  id: string;
  type: MediaType;
  /**
   * `upload` (subida pela API, 24 h) ou `received` (recebida numa instância).
   */
  source: 'upload' | 'received' | (string & {});
  /**
   * Instância que recebeu a mídia (só em `received`).
   */
  instance_id?: string;
  /**
   * Tipo do arquivo, quando conhecido.
   */
  mime_type: string | null;
  /**
   * Tamanho em bytes. Na mídia recebida, `null` enquanto a cópia do WhatsApp ainda
   * não terminou (a URL responde `404` até lá).
   */
  size_bytes: number | null;
  /**
   * Nome do arquivo, quando veio.
   */
  filename: string | null;
  /**
   * URL assinada para baixar o arquivo, sem key.
   */
  url: string;
  /**
   * Até quando `url` vale (ISO 8601, UTC).
   */
  url_expires_at: string;
  /**
   * Até quando a mídia fica guardada (ISO 8601, UTC).
   */
  expires_at: string;
  created_at: string;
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
  type: 'user' | 'group' | (string & {});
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
  type: 'user' | 'group' | (string & {});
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
export interface MessageEditRequest {
  /**
   * Texto novo, de 1 a 4096 caracteres.
   */
  text: string;
}
/**
 * Mensagem editada (D-120). O texto novo não volta na resposta.
 */
export interface MessageEdit {
  id: string;
  instance_id: string;
  /**
   * Quando o WhatsApp aceitou a edição (ISO 8601, UTC).
   */
  edited_at: string;
}
export interface ChatPresenceRequest {
  /**
   * `typing` mostra "digitando…"; `recording`, "gravando áudio…".
   */
  type: 'typing' | 'recording' | (string & {});
  /**
   * Quanto tempo o aviso fica, em milissegundos (de 500 a 60000).
   */
  duration_ms?: number;
}
export interface ChatPicture {
  chat_id: string;
  /**
   * URL https da foto no WhatsApp, que expira em pouco tempo; `null` sem foto.
   */
  url: string | null;
}
export interface NumberCheckRequest {
  /**
   * De 1 a 50 telefones, em qualquer formato aceito no `to` do envio (D-19).
   *
   * @minItems 1
   * @maxItems 50
   */
  phones: [string, ...string[]];
}
export interface NumberCheck {
  /**
   * O número como foi enviado.
   */
  input: string;
  /**
   * O número normalizado (E.164).
   */
  phone: string;
  /**
   * `true` se o número tem WhatsApp.
   */
  exists: boolean;
  /**
   * O número como o WhatsApp o registrou (E.164), que pode diferir de `phone` no 9º
   * dígito; `null` se não existe.
   */
  whatsapp_phone: string | null;
}
export interface NumberCheckList {
  data: NumberCheck[];
}
/**
 * Opções de comportamento do número (D-120).
 */
export interface InstanceSettings {
  /**
   * Recusa as ligações recebidas.
   */
  reject_calls: boolean;
  /**
   * Mensagem enviada a quem ligou, quando `reject_calls` está ligado; `null` sem mensagem.
   */
  reject_call_message: string | null;
  /**
   * Ignora grupos. Eventos de grupo não chegam no webhook.
   */
  ignore_groups: boolean;
  /**
   * Mantém o número sempre "online" para os contatos.
   */
  always_online: boolean;
  /**
   * Marca como lida toda mensagem recebida, assim que chega.
   */
  auto_read: boolean;
}
/**
 * Só os campos que mudam; pelo menos um.
 */
export interface InstanceSettingsPatch {
  reject_calls?: boolean;
  reject_call_message?: string | null;
  ignore_groups?: boolean;
  always_online?: boolean;
  auto_read?: boolean;
}
export interface HealthResponse {
  status: 'ok';
}

/** Valores de `ErrorCode` conhecidos nesta versão do SDK. Outros podem chegar (D-48). */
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
] as const;
/** Valores de `WebhookEventType` conhecidos nesta versão do SDK. Outros podem chegar (D-48). */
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
] as const;
/** Valores de `WebhookEventSource` conhecidos nesta versão do SDK. Outros podem chegar (D-48). */
export const WebhookEventSourceValues = ['api', 'phone', 'playground', 'mcp'] as const;
/** Valores de `InstanceMode` conhecidos nesta versão do SDK. Outros podem chegar (D-48). */
export const InstanceModeValues = ['test', 'live'] as const;
/** Valores de `InstanceStatus` conhecidos nesta versão do SDK. Outros podem chegar (D-48). */
export const InstanceStatusValues = ['created', 'connecting', 'connected', 'disconnected'] as const;
/** Valores de `MessageType` conhecidos nesta versão do SDK. Outros podem chegar (D-48). */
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
] as const;
/** Valores de `MessageStatus` conhecidos nesta versão do SDK. Outros podem chegar (D-48). */
export const MessageStatusValues = ['queued', 'sent', 'delivered', 'read', 'failed'] as const;
/** Valores de `MediaType` conhecidos nesta versão do SDK. Outros podem chegar (D-48). */
export const MediaTypeValues = ['image', 'video', 'audio', 'document', 'sticker'] as const;

/** Parâmetros de query de `listInstances`. */
export interface ListInstancesQuery {
  /** Quantos itens devolver, de 1 a 100. */
  limit?: number;
  /** Cursor para a próxima página: o `id` do último item recebido. A lista vem em ordem decrescente, então traz itens mais antigos que o cursor. Não combine com `ending_before`. */
  starting_after?: string;
  /** Cursor para a página anterior: o `id` do primeiro item recebido. Traz itens mais novos que o cursor. Não combine com `starting_after`. */
  ending_before?: string;
  /** Sincronização incremental: só itens criados a partir deste instante (ISO 8601, UTC). Combina com `starting_after` para paginar o resultado. */
  since?: string;
}
/** Parâmetros de query de `listMessages`. */
export interface ListMessagesQuery {
  /** Quantos itens devolver, de 1 a 100. */
  limit?: number;
  /** Cursor para a próxima página: o `id` do último item recebido. A lista vem em ordem decrescente, então traz itens mais antigos que o cursor. Não combine com `ending_before`. */
  starting_after?: string;
  /** Cursor para a página anterior: o `id` do primeiro item recebido. Traz itens mais novos que o cursor. Não combine com `starting_after`. */
  ending_before?: string;
  /** Sincronização incremental: só itens criados a partir deste instante (ISO 8601, UTC). Combina com `starting_after` para paginar o resultado. */
  since?: string;
  /** Só as mensagens desta conversa (`chat_...` dos eventos ou da lista de conversas). */
  chat_id?: string;
}
/** Parâmetros de query de `listChats`. */
export interface ListChatsQuery {
  /** Quantos itens devolver, de 1 a 100. */
  limit?: number;
  /** Cursor para a próxima página: o `id` do último item recebido. A lista vem em ordem decrescente, então traz itens mais antigos que o cursor. Não combine com `ending_before`. */
  starting_after?: string;
  /** Cursor para a página anterior: o `id` do primeiro item recebido. Traz itens mais novos que o cursor. Não combine com `starting_after`. */
  ending_before?: string;
  /** Sincronização incremental: só itens criados a partir deste instante (ISO 8601, UTC). Combina com `starting_after` para paginar o resultado. */
  since?: string;
}
/** Parâmetros de query de `listContacts`. */
export interface ListContactsQuery {
  /** Quantos itens devolver, de 1 a 100. */
  limit?: number;
  /** Cursor para a próxima página: o `id` do último item recebido. A lista vem em ordem decrescente, então traz itens mais antigos que o cursor. Não combine com `ending_before`. */
  starting_after?: string;
  /** Cursor para a página anterior: o `id` do primeiro item recebido. Traz itens mais novos que o cursor. Não combine com `starting_after`. */
  ending_before?: string;
  /** Sincronização incremental: só itens criados a partir deste instante (ISO 8601, UTC). Combina com `starting_after` para paginar o resultado. */
  since?: string;
}

/** Cada operação da API v1, como está na OpenAPI. */
export const OPERATIONS = {
  getHealth: { method: 'GET', path: '/v1/health', pathParams: [], query: [], headers: [] },
  listInstances: {
    method: 'GET',
    path: '/v1/instances',
    pathParams: [],
    query: ['limit', 'starting_after', 'ending_before', 'since'],
    headers: [],
  },
  createInstance: { method: 'POST', path: '/v1/instances', pathParams: [], query: [], headers: [] },
  getInstance: {
    method: 'GET',
    path: '/v1/instances/{instance_id}',
    pathParams: ['instance_id'],
    query: [],
    headers: [],
  },
  updateInstance: {
    method: 'PATCH',
    path: '/v1/instances/{instance_id}',
    pathParams: ['instance_id'],
    query: [],
    headers: [],
  },
  deleteInstance: {
    method: 'DELETE',
    path: '/v1/instances/{instance_id}',
    pathParams: ['instance_id'],
    query: [],
    headers: [],
  },
  connectInstance: {
    method: 'POST',
    path: '/v1/instances/{instance_id}/connect',
    pathParams: ['instance_id'],
    query: [],
    headers: [],
  },
  getInstanceQr: {
    method: 'GET',
    path: '/v1/instances/{instance_id}/qr',
    pathParams: ['instance_id'],
    query: [],
    headers: [],
  },
  getInstanceStatus: {
    method: 'GET',
    path: '/v1/instances/{instance_id}/status',
    pathParams: ['instance_id'],
    query: [],
    headers: [],
  },
  disconnectInstance: {
    method: 'POST',
    path: '/v1/instances/{instance_id}/disconnect',
    pathParams: ['instance_id'],
    query: [],
    headers: [],
  },
  listMessages: {
    method: 'GET',
    path: '/v1/instances/{instance_id}/messages',
    pathParams: ['instance_id'],
    query: ['limit', 'starting_after', 'ending_before', 'since', 'chat_id'],
    headers: [],
  },
  sendMessage: {
    method: 'POST',
    path: '/v1/instances/{instance_id}/messages',
    pathParams: ['instance_id'],
    query: [],
    headers: ['Idempotency-Key', 'Zapet-Dedupe'],
  },
  listChats: {
    method: 'GET',
    path: '/v1/instances/{instance_id}/chats',
    pathParams: ['instance_id'],
    query: ['limit', 'starting_after', 'ending_before', 'since'],
    headers: [],
  },
  listContacts: {
    method: 'GET',
    path: '/v1/instances/{instance_id}/contacts',
    pathParams: ['instance_id'],
    query: ['limit', 'starting_after', 'ending_before', 'since'],
    headers: [],
  },
  editMessage: {
    method: 'PATCH',
    path: '/v1/instances/{instance_id}/messages/{message_id}',
    pathParams: ['instance_id', 'message_id'],
    query: [],
    headers: [],
  },
  deleteMessage: {
    method: 'DELETE',
    path: '/v1/instances/{instance_id}/messages/{message_id}',
    pathParams: ['instance_id', 'message_id'],
    query: [],
    headers: [],
  },
  markChatRead: {
    method: 'POST',
    path: '/v1/instances/{instance_id}/chats/{chat_id}/read',
    pathParams: ['instance_id', 'chat_id'],
    query: [],
    headers: [],
  },
  sendChatPresence: {
    method: 'POST',
    path: '/v1/instances/{instance_id}/chats/{chat_id}/presence',
    pathParams: ['instance_id', 'chat_id'],
    query: [],
    headers: [],
  },
  getChatPicture: {
    method: 'GET',
    path: '/v1/instances/{instance_id}/chats/{chat_id}/picture',
    pathParams: ['instance_id', 'chat_id'],
    query: [],
    headers: [],
  },
  checkNumbers: {
    method: 'POST',
    path: '/v1/instances/{instance_id}/numbers/check',
    pathParams: ['instance_id'],
    query: [],
    headers: [],
  },
  getInstanceSettings: {
    method: 'GET',
    path: '/v1/instances/{instance_id}/settings',
    pathParams: ['instance_id'],
    query: [],
    headers: [],
  },
  updateInstanceSettings: {
    method: 'PATCH',
    path: '/v1/instances/{instance_id}/settings',
    pathParams: ['instance_id'],
    query: [],
    headers: [],
  },
  uploadMedia: { method: 'POST', path: '/v1/media', pathParams: [], query: [], headers: [] },
  getMedia: {
    method: 'GET',
    path: '/v1/media/{media_id}',
    pathParams: ['media_id'],
    query: [],
    headers: [],
  },
} as const;

export type OperationId = keyof typeof OPERATIONS;

/** Tipos de entrada e saída de cada operação. `undefined` = sem corpo. */
export interface OperationTypes {
  getHealth: { query: never; body: never; bodyRequired: false; response: HealthResponse };
  listInstances: {
    query: ListInstancesQuery;
    body: never;
    bodyRequired: false;
    response: InstanceList;
  };
  createInstance: {
    query: never;
    body: InstanceCreateRequest;
    bodyRequired: false;
    response: Instance;
  };
  getInstance: { query: never; body: never; bodyRequired: false; response: Instance };
  updateInstance: {
    query: never;
    body: InstanceUpdateRequest;
    bodyRequired: true;
    response: Instance;
  };
  deleteInstance: { query: never; body: never; bodyRequired: false; response: undefined };
  connectInstance: {
    query: never;
    body: InstanceConnectRequest;
    bodyRequired: false;
    response: InstanceConnect;
  };
  getInstanceQr: { query: never; body: never; bodyRequired: false; response: InstanceQr };
  getInstanceStatus: { query: never; body: never; bodyRequired: false; response: Instance };
  disconnectInstance: { query: never; body: never; bodyRequired: false; response: Instance };
  listMessages: {
    query: ListMessagesQuery;
    body: never;
    bodyRequired: false;
    response: InboxMessageList;
  };
  sendMessage: { query: never; body: MessageSendRequest; bodyRequired: true; response: Message };
  listChats: { query: ListChatsQuery; body: never; bodyRequired: false; response: InboxChatList };
  listContacts: {
    query: ListContactsQuery;
    body: never;
    bodyRequired: false;
    response: InboxContactList;
  };
  editMessage: {
    query: never;
    body: MessageEditRequest;
    bodyRequired: true;
    response: MessageEdit;
  };
  deleteMessage: { query: never; body: never; bodyRequired: false; response: undefined };
  markChatRead: { query: never; body: never; bodyRequired: false; response: undefined };
  sendChatPresence: {
    query: never;
    body: ChatPresenceRequest;
    bodyRequired: true;
    response: undefined;
  };
  getChatPicture: { query: never; body: never; bodyRequired: false; response: ChatPicture };
  checkNumbers: {
    query: never;
    body: NumberCheckRequest;
    bodyRequired: true;
    response: NumberCheckList;
  };
  getInstanceSettings: {
    query: never;
    body: never;
    bodyRequired: false;
    response: InstanceSettings;
  };
  updateInstanceSettings: {
    query: never;
    body: InstanceSettingsPatch;
    bodyRequired: true;
    response: InstanceSettings;
  };
  uploadMedia: { query: never; body: never; bodyRequired: true; response: Media };
  getMedia: { query: never; body: never; bodyRequired: false; response: Media };
}
