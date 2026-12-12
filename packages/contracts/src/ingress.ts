// Mensagens que o Worker de entrada (apps/ingress, D-93.8) grava nas filas. Contrato interno
// entre o ingress e quem consome (a API, na F3-03): não é evento público e não está na OpenAPI.
// Mora aqui pela regra 1 do PLANO §1.2: o formato nasce no pacote de contratos, e o produtor e
// o consumidor importam daqui. O `payload` segue opaco, como o fornecedor mandou; traduzir para
// os eventos Zapet (D-24) é da F3-03.

/** Fila dos eventos recebidos do fornecedor (produtor: ingress; consumidor: API). */
export const INGRESS_EVENTS_QUEUE = 'zapet-ingress-events';

/** Evento recebido do fornecedor, já aceito e guardado. */
export interface IngressEvent {
  /** Versão do formato desta mensagem. */
  readonly v: 1;
  /** `ing_` + ULID: único por entrega recebida; chave de idempotência do consumidor. */
  readonly id: string;
  /** Quando o ingress recebeu (ISO 8601, UTC). */
  readonly received_at: string;
  readonly source: 'whatsmiau';
  /** Referência opaca da instância no fornecedor (`zp_<ulid>`), a mesma guardada no banco. */
  readonly instance_ref: string;
  /** Nome do evento no fornecedor (ex.: `messages.upsert`). Opaco para o ingress. */
  readonly provider_event: string;
  /** Corpo do fornecedor, quando cabe na fila. Exclusivo com `payload_key`. */
  readonly payload?: unknown;
  /** Chave no R2 do corpo grande demais para a fila (`MEDIA_BUCKET`). */
  readonly payload_key?: string;
  /** Mídias que o ingress está copiando para o R2, na ordem em que aparecem no corpo. */
  readonly media: readonly IngressMedia[];
}

export interface IngressMedia {
  /** Posição da mídia no evento (0, 1, ...). */
  readonly index: number;
  /** Chave no R2 onde a cópia fica (pode ainda não existir: a cópia é assíncrona). */
  readonly key: string;
  readonly mime_type?: string;
}

/** Pedido de cópia de uma mídia para o R2, consumido pelo próprio ingress. */
export interface MediaJob {
  readonly v: 1;
  readonly event_id: string;
  readonly instance_ref: string;
  readonly index: number;
  readonly key: string;
  /** URL da mídia no storage do fornecedor. Nunca vai para log. */
  readonly url: string;
  readonly mime_type?: string;
}

/**
 * Prefixo das cópias de mídia recebida no R2. Ficam pelo prazo de retenção da instância (D-140,
 * 7 dias de base) e são apagadas pelo Cron da API (F3-07).
 */
export const INGRESS_MEDIA_PREFIX = 'inbound-media/';
/** Prefixo dos corpos grandes demais para a fila no R2 (retenção curta: só até o consumo). */
export const INGRESS_PAYLOAD_PREFIX = 'ingress-payloads/';
