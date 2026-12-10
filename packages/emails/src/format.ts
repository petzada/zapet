// Formatação pt-BR dos e-mails: dinheiro, datas e escape de HTML.
// Datas sempre no fuso de São Paulo (o cliente é brasileiro; o servidor roda em UTC).

export const TIME_ZONE = 'America/Sao_Paulo';

/** Escapa texto para HTML (conteúdo e atributo). */
export function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

/** Centavos → `R$ 1.234,56`, com espaço comum (texto puro e assunto ficam iguais ao HTML). */
export function brl(cents: number): string {
  if (!Number.isSafeInteger(cents)) throw new RangeError('valor em centavos precisa ser inteiro');
  const sign = cents < 0 ? '-' : '';
  const abs = Math.abs(cents);
  const units = Math.floor(abs / 100)
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  const rest = (abs % 100).toString().padStart(2, '0');
  return `${sign}R$ ${units},${rest}`;
}

/** Número inteiro com ponto de milhar: `1.284`. */
export function count(value: number): string {
  return Math.trunc(value)
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, '.');
}

interface Parts {
  readonly day: string;
  readonly month: string;
  readonly year: string;
  readonly hour: string;
  readonly minute: string;
}

const partsFormat = new Intl.DateTimeFormat('en-US', {
  timeZone: TIME_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

function parts(date: Date): Parts {
  const out: Record<string, string> = {};
  for (const part of partsFormat.formatToParts(date)) out[part.type] = part.value;
  return {
    day: out.day ?? '00',
    month: out.month ?? '00',
    year: out.year ?? '0000',
    hour: out.hour ?? '00',
    minute: out.minute ?? '00',
  };
}

/** `12/12` */
export function dayMonth(date: Date): string {
  const p = parts(date);
  return `${p.day}/${p.month}`;
}

/** `14h32` (a voz do DESIGN.md escreve hora assim). */
export function hourMinute(date: Date): string {
  const p = parts(date);
  return `${p.hour}h${p.minute}`;
}

/** `09/12, 03h10` */
export function dayMonthTime(date: Date): string {
  return `${dayMonth(date)}, ${hourMinute(date)}`;
}

/** `2026-12-10`, no fuso de São Paulo. */
export function isoDay(date: Date): string {
  const p = parts(date);
  return `${p.year}-${p.month}-${p.day}`;
}

/** Tamanho de arquivo curto: `14 MB`, `820 KB`. */
export function fileSize(bytes: number): string {
  const kb = 1024;
  const mb = kb * 1024;
  const gb = mb * 1024;
  if (bytes >= gb) return `${Math.round((bytes / gb) * 10) / 10} GB`.replace('.', ',');
  if (bytes >= mb) return `${Math.round(bytes / mb)} MB`;
  return `${Math.max(1, Math.round(bytes / kb))} KB`;
}

/** Plural simples: `plural(1, 'número', 'números')`. */
export function plural(n: number, one: string, many: string): string {
  return n === 1 ? one : many;
}
