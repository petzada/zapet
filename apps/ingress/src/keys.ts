// Chaves no R2 e ids dos eventos recebidos. O formato das mensagens está em @zapet/contracts.
import { INGRESS_MEDIA_PREFIX, INGRESS_PAYLOAD_PREFIX } from '@zapet/contracts';

export function mediaKey(instanceRef: string, eventId: string, index: number): string {
  return `${INGRESS_MEDIA_PREFIX}${instanceRef}/${eventId}/${index}`;
}

export function payloadKey(instanceRef: string, eventId: string): string {
  return `${INGRESS_PAYLOAD_PREFIX}${instanceRef}/${eventId}.json`;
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
