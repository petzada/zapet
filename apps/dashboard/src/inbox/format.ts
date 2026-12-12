// Textos da tela Inbox (inbox.html): hora da lista e da bolha, separador de dia, prévia da última
// mensagem e contagens. Tudo na hora local de quem vê. Conteúdo de mensagem sai daqui como
// texto puro: quem mostra é o React, que escapa.
import type { ChatPreview, PanelChat } from './api';

const DAY = 24 * 60 * 60 * 1000;
const WEEKDAYS = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb'];

const two = (value: number): string => String(value).padStart(2, '0');
const valid = (at: Date): boolean => !Number.isNaN(at.getTime());
const startOfDay = (at: Date): number =>
  new Date(at.getFullYear(), at.getMonth(), at.getDate()).getTime();

/** "14:22": hora na bolha e na lista, como no WhatsApp. */
export function clock(iso: string): string {
  const at = new Date(iso);
  return valid(at) ? `${two(at.getHours())}:${two(at.getMinutes())}` : '';
}

/** "16/12". */
export function shortDay(iso: string): string {
  const at = new Date(iso);
  return valid(at) ? `${two(at.getDate())}/${two(at.getMonth() + 1)}` : '';
}

/** Hora na lista: "14:22" hoje, "ontem", o dia da semana até 6 dias, depois "12/11". */
export function listTime(iso: string, now: Date): string {
  const at = new Date(iso);
  if (!valid(at)) return '';
  const days = Math.round((startOfDay(now) - startOfDay(at)) / DAY);
  if (days <= 0) return clock(iso);
  if (days === 1) return 'ontem';
  if (days < 7) return WEEKDAYS[at.getDay()] ?? shortDay(iso);
  return shortDay(iso);
}

/** Separador de dia na conversa: "Hoje", "Ontem" ou "09/12". */
export function dayLabel(iso: string, now: Date): string {
  const at = new Date(iso);
  if (!valid(at)) return '';
  const days = Math.round((startOfDay(now) - startOfDay(at)) / DAY);
  if (days <= 0) return 'Hoje';
  if (days === 1) return 'Ontem';
  return shortDay(iso);
}

/** Chave do dia, para agrupar as bolhas. */
export function dayKey(iso: string): string {
  const at = new Date(iso);
  return valid(at) ? `${at.getFullYear()}-${at.getMonth()}-${at.getDate()}` : '';
}

/** "0:42", "12:05": duração do áudio ou do vídeo. */
export function seconds(total: number): string {
  const s = Math.max(0, Math.round(total));
  return `${Math.floor(s / 60)}:${two(s % 60)}`;
}

/** Iniciais do avatar ("Mariana Figueiredo" → "MF"); sem letras (só número), "#". */
export function initials(label: string): string {
  const words = label
    .replace(/[^\p{L} ]/gu, '')
    .split(' ')
    .filter(Boolean)
    .slice(0, 2);
  const letters = words.map((word) => [...word][0] ?? '').join('');
  return letters.toUpperCase() || '#';
}

/** Nome que a tela mostra: o do contato, o telefone ou, sem nenhum dos dois, "Contato". */
export function chatLabel(chat: Pick<PanelChat, 'name' | 'phone' | 'type'>): string {
  return chat.name ?? chat.phone ?? (chat.type === 'group' ? 'Grupo' : 'Contato');
}

const MEDIA_LABEL: Record<string, string> = {
  image: 'Foto',
  video: 'Vídeo',
  audio: 'Áudio',
  document: 'Documento',
  sticker: 'Figurinha',
  location: 'Localização',
  contact: 'Contato',
  reaction: 'Reação',
  list_reply: 'Resposta de lista',
  button_reply: 'Resposta de botão',
};

/** Nome do tipo da mensagem ("Foto", "Áudio"...). Tipo novo vira "Mensagem" (D-48). */
export function typeLabel(type: string): string {
  return MEDIA_LABEL[type] ?? 'Mensagem';
}

/** Prévia na lista: "Você: Seu pedido saiu", "Áudio · 0:42", "Mensagem apagada". */
export function previewText(preview: ChatPreview | null): string {
  if (!preview) return '';
  if (preview.deleted) return 'Mensagem apagada';
  const body =
    preview.type === 'text'
      ? (preview.text ?? '')
      : preview.type === 'document'
        ? (preview.text ?? typeLabel(preview.type))
        : [
            preview.seconds !== null
              ? `${typeLabel(preview.type)} · ${seconds(preview.seconds)}`
              : typeLabel(preview.type),
            preview.text,
          ]
            .filter(Boolean)
            .join(' · ');
  return preview.fromMe ? `Você: ${body}` : body;
}

/** "1.234". */
export const thousands = (value: number): string =>
  value.toLocaleString('pt-BR', { maximumFractionDigits: 0 });

/** "2 conversas", "1 conversa". */
export const chatsCount = (n: number): string =>
  n === 1 ? '1 conversa' : `${thousands(n)} conversas`;

/** "14 mensagens em 9 conversas". */
export function hitsCount(messages: number, chats: number): string {
  const m = messages === 1 ? '1 mensagem' : `${thousands(messages)} mensagens`;
  return `${m} em ${chatsCount(chats)}`;
}

/** "nos últimos 30 dias". */
export const lastDays = (days: number): string => `nos últimos ${days} dias`;
