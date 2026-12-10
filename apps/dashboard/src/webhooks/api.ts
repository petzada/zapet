// O que a tela de Webhooks precisa do servidor: o endpoint do projeto no modo escolhido (um por
// projeto e modo, D-24), o log de entregas dos últimos 30 dias, reenviar, evento de teste, o
// backlog do endpoint pausado e o inspetor ao vivo (D-27). É só o contrato da tela: quem fala
// com a API é `http.ts`; o servidor em memória dos testes é `testing/fakes.ts`.
import type {
  WebhookBacklogAction,
  WebhookDeliveryError,
  WebhookDeliveryKind,
  WebhookDeliveryStatus,
  WebhookEndpointMode,
  WebhookEndpointStatus,
  WebhookEventType,
  WebhookPauseReason,
} from '@zapet/contracts';

// Os valores vêm do contrato (`@zapet/contracts`, `dashboard-webhooks.ts`).
export type WebhookMode = WebhookEndpointMode;
export type EndpointStatus = WebhookEndpointStatus;
/** `failing`: o Zapet pausou depois de 24 h só de falhas. `manual`: a pessoa pausou. */
export type PauseReason = WebhookPauseReason;

export interface Endpoint {
  /** Id público, `wh_...`. */
  readonly id: string;
  readonly projectId: string;
  readonly mode: WebhookMode;
  readonly url: string;
  readonly status: EndpointStatus;
  readonly pauseReason: PauseReason | null;
  /** Só o começo do segredo (`whsec_9fK2`): o segredo inteiro nunca volta depois de criado. */
  readonly secretPrefix: string;
  readonly pausedAt: string | null;
  readonly lastSuccessAt: string | null;
  readonly lastFailureAt: string | null;
  /**
   * Parte das entregas das últimas 24 h que chegou (0 a 1). A API ainda não manda este número:
   * sem ele, a tela mostra quando foi a última entrega.
   */
  readonly deliveryRate24h?: number;
}

/** O endpoint com o segredo em claro: só na resposta que cria ou que troca o segredo. */
export interface EndpointWithSecret {
  readonly endpoint: Endpoint;
  readonly secret: string;
}

export type DeliveryStatus = WebhookDeliveryStatus;
export type DeliveryKind = WebhookDeliveryKind;
export type DeliveryError = WebhookDeliveryError;

export interface Delivery {
  /** Id público, `dlv_...`. */
  readonly id: string;
  readonly eventId: string;
  readonly eventType: string;
  readonly kind: DeliveryKind;
  /** A entrega original, quando esta é um reenvio. */
  readonly redeliveryOf: string | null;
  readonly status: DeliveryStatus;
  readonly attempts: number;
  readonly maxAttempts: number;
  readonly nextAttemptAt: string | null;
  readonly lastAttemptAt: string | null;
  readonly lastStatusCode: number | null;
  readonly lastLatencyMs: number | null;
  readonly lastError: DeliveryError | null;
  readonly createdAt: string;
  /**
   * Resumo do evento para a linha da lista ("Rafael Cunha: \"Pode ser às 15h?\""). A lista da
   * API ainda não traz: sem ele, a linha mostra o id do evento.
   */
  readonly summary?: string;
}

export interface Attempt {
  readonly attempt: number;
  readonly at: string;
  readonly statusCode: number | null;
  readonly latencyMs: number | null;
  readonly error: DeliveryError | null;
}

export interface DeliveryDetail extends Delivery {
  /** O envelope enviado ao app. */
  readonly payload: unknown;
  /** Começo do corpo da última resposta do app; `null` sem resposta ou sem corpo. */
  readonly responseBody: string | null;
  readonly attemptLog: readonly Attempt[];
}

export interface DeliveryPage {
  readonly data: readonly Delivery[];
  readonly hasMore: boolean;
}

export interface DeliveryQuery {
  /** "Só falhas": entregas cuja última tentativa falhou. */
  readonly failuresOnly?: boolean;
  /** Cursor: o id da última entrega da página anterior. */
  readonly startingAfter?: string;
}

/** Eventos guardados enquanto o endpoint está pausado (até 72 h, D-93.9). */
export interface Backlog {
  readonly count: number;
  readonly expiresAt: string | null;
}

export type BacklogAction = WebhookBacklogAction;

export interface BacklogResult {
  readonly redelivered: number;
  readonly discarded: number;
  readonly expired: number;
}

/** Resultado de testar uma URL antes de salvar (folha S3). */
export interface UrlTest {
  readonly ok: boolean;
  readonly statusCode: number | null;
  readonly latencyMs: number | null;
  readonly error: DeliveryError | null;
}

/** Um evento do projeto que chegou pelo inspetor ao vivo: o mesmo envelope do webhook. */
export interface LiveEvent {
  readonly id: string;
  readonly type: string;
  readonly createdAt: string;
  readonly payload: unknown;
}

export interface WebhooksApi {
  /** O endpoint do projeto neste modo, ou `null` se ainda não existe. */
  find(projectId: string, mode: WebhookMode): Promise<Endpoint | null>;
  /** Cria o endpoint. O segredo vem só nesta resposta. */
  create(projectId: string, mode: WebhookMode, url: string): Promise<EndpointWithSecret>;
  updateUrl(endpointId: string, url: string): Promise<Endpoint>;
  /** `active` reativa um endpoint pausado; `paused` pausa as entregas. */
  setStatus(endpointId: string, status: EndpointStatus): Promise<Endpoint>;
  /** Segredo novo, mostrado uma vez. O antigo continua valendo por 24 h. */
  rotateSecret(endpointId: string): Promise<EndpointWithSecret>;
  remove(endpointId: string): Promise<void>;
  deliveries(endpointId: string, query?: DeliveryQuery): Promise<DeliveryPage>;
  delivery(endpointId: string, deliveryId: string): Promise<DeliveryDetail>;
  /** "Reenviar agora": cria uma entrega nova, ligada à original, e tenta na hora. */
  redeliver(endpointId: string, deliveryId: string): Promise<DeliveryDetail>;
  /** "Enviar evento de teste": o resultado volta como detalhe da entrega. */
  sendTest(endpointId: string, type: WebhookEventType): Promise<DeliveryDetail>;
  /** Manda um evento de teste para uma URL ainda não salva. */
  testUrl(projectId: string, mode: WebhookMode, url: string): Promise<UrlTest>;
  backlog(endpointId: string): Promise<Backlog>;
  resolveBacklog(endpointId: string, action: BacklogAction, limit?: number): Promise<BacklogResult>;
  /** "Simular mensagem recebida" (D-26): o sandbox gera um `message.received` no projeto. */
  simulateInbound(projectId: string): Promise<void>;
  /** Inspetor ao vivo (D-27): cada evento do projeto, em tempo real. Devolve como parar. */
  listen(projectId: string, onEvent: (event: LiveEvent) => void): () => void;
}
