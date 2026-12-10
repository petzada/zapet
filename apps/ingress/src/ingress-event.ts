// Mensagens que o ingress grava nas filas. Contrato interno entre o ingress e quem consome
// (a API, na F3-03): não é evento público. O `payload` segue opaco, como o fornecedor mandou;
// traduzir para os eventos Zapet (D-24) é da F3-03.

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

/** Prefixo das cópias de mídia recebida no R2 (retenção de 30 dias, D-20). */
export const MEDIA_PREFIX = 'inbound-media/';
/** Prefixo dos corpos grandes no R2. */
export const PAYLOAD_PREFIX = 'ingress-payloads/';

export function mediaKey(instanceRef: string, eventId: string, index: number): string {
  return `${MEDIA_PREFIX}${instanceRef}/${eventId}/${index}`;
}

export function payloadKey(instanceRef: string, eventId: string): string {
  return `${PAYLOAD_PREFIX}${instanceRef}/${eventId}.json`;
}

const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

/** `ing_` + ULID (48 bits de tempo + 80 aleatórios, base32 de Crockford): ordena por chegada. */
export function newIngressId(now: number = Date.now()): string {
  let time = '';
  let rest = now;
  for (let i = 0; i < 10; i++) {
    time = CROCKFORD.charAt(rest % 32) + time;
    rest = Math.floor(rest / 32);
  }
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  let entropy = '';
  for (const byte of bytes) entropy += CROCKFORD.charAt(byte & 31);
  return `ing_${time}${entropy}`;
}
