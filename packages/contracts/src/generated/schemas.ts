// ARQUIVO GERADO por scripts/generate.ts a partir de openapi.yaml. Não edite à mão.
// Para mudar um tipo, edite a OpenAPI e rode `pnpm --filter @zapet/contracts generate`.

/**
 * Catálogo fechado de `code` de erro (D-93.3). Todo erro da API usa um destes
 * valores; um `code` novo entra aqui antes de ser usado (PLANO.md §1.2, regra 4).
 * Cada um tem página em `https://docs.zapet.com.br/errors/<code>`.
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
  | 'provider_unavailable';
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
