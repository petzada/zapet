// Formatos da tela: telefone legível, hora da bolha e os textos de status.
import type { MessageStatus } from '@zapet/contracts';

const two = (value: number): string => String(value).padStart(2, '0');

const digits = (value: string): string => value.replace(/\D/g, '');

/** "+5511999990000" → "+55 11 99999-0000". Fora do Brasil, "+44 7700900123" fica com o DDI. */
export function formatPhone(e164: string): string {
  const only = digits(e164);
  if (only.startsWith('55') && (only.length === 12 || only.length === 13)) {
    const ddd = only.slice(2, 4);
    const rest = only.slice(4);
    const cut = rest.length - 4;
    return `+55 ${ddd} ${rest.slice(0, cut)}-${rest.slice(cut)}`;
  }
  if (only.length > 4) return `+${only.slice(0, 2)} ${only.slice(2)}`;
  return e164;
}

/**
 * Se o que está em "Para" é o mesmo número (para o selo "você"). Compara os dígitos; sem DDI,
 * assume o Brasil, como a API (D-19).
 */
export function samePhone(typed: string, e164: string | null): boolean {
  if (!e164) return false;
  const a = digits(typed);
  const b = digits(e164);
  if (a.length < 10) return false;
  return a === b || `55${a}` === b;
}

/** "14:03": a hora na bolha, como no WhatsApp. */
export function clock(iso: string): string {
  const at = new Date(iso);
  return Number.isNaN(at.getTime()) ? '' : `${two(at.getHours())}:${two(at.getMinutes())}`;
}

/** "14h30": hora nos textos (DESIGN.md). */
export function hour(iso: string): string {
  const at = new Date(iso);
  return Number.isNaN(at.getTime()) ? '' : `${two(at.getHours())}h${two(at.getMinutes())}`;
}

/** "184 ms", "8,0 s". */
export function duration(ms: number): string {
  if (ms < 1000) return `${Math.max(0, Math.round(ms))} ms`;
  return `${(ms / 1000).toFixed(1).replace('.', ',')} s`;
}

/** "1 min 48 s", "45 s": do cadastro até a 1ª mensagem. */
export function elapsed(fromIso: string, toIso: string): string | null {
  const total = Math.round((new Date(toIso).getTime() - new Date(fromIso).getTime()) / 1000);
  if (!Number.isFinite(total) || total < 0) return null;
  if (total < 60) return `${total} s`;
  if (total < 3600) return `${Math.floor(total / 60)} min ${two(total % 60)} s`;
  return `${Math.floor(total / 3600)} h ${two(Math.floor((total % 3600) / 60))} min`;
}

/** "4.096": milhar com ponto. */
export const thousands = (value: number): string =>
  String(value).replace(/\B(?=(\d{3})+(?!\d))/g, '.');

/** Texto do status na bolha (folha S3). Enviada só leva o ✓. */
export const STATUS_TEXT: Record<MessageStatus, string> = {
  queued: 'na fila',
  sent: '',
  delivered: 'entregue',
  read: 'lida',
  failed: 'Não enviada',
};

/** Nome por extenso para leitor de tela. */
export const STATUS_LABEL: Record<MessageStatus, string> = {
  queued: 'Na fila',
  sent: 'Enviada',
  delivered: 'Entregue',
  read: 'Lida',
  failed: 'Não enviada',
};

/** Texto do status HTTP no selo da resposta. */
export function httpText(status: number): string {
  const names: Record<number, string> = {
    200: 'OK',
    201: 'Created',
    202: 'Accepted',
    400: 'Bad Request',
    401: 'Unauthorized',
    402: 'Payment Required',
    403: 'Forbidden',
    404: 'Not Found',
    409: 'Conflict',
    422: 'Unprocessable',
    429: 'Too Many Requests',
    500: 'Internal Server Error',
    503: 'Service Unavailable',
  };
  return `${status} ${names[status] ?? ''}`.trim();
}
