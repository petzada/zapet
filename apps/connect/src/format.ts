// Textos que saem de datas e códigos (DESIGN.md: horas `14h30`).

/** "Link válido por mais 23 h" / "40 min". `null` quando já passou. */
export function remaining(expiresAt: string, now: number): string | null {
  const ms = Date.parse(expiresAt) - now;
  if (!(ms > 0)) return null;
  const minutes = Math.ceil(ms / 60_000);
  if (minutes < 60) return `${minutes} min`;
  return `${Math.floor(minutes / 60)} h`;
}

const pad = (value: number) => String(value).padStart(2, '0');

/** `14h06`, na hora local de quem abriu. */
export function hour(iso: string): string {
  const date = new Date(iso);
  return `${pad(date.getHours())}h${pad(date.getMinutes())}`;
}

function sameDay(a: Date, b: Date): boolean {
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  );
}

/** "hoje às 14h02", "ontem às 14h02" ou "em 09/12 às 14h02". */
export function when(iso: string, now: number): string {
  const date = new Date(iso);
  const today = new Date(now);
  const yesterday = new Date(now);
  yesterday.setDate(yesterday.getDate() - 1);
  if (sameDay(date, today)) return `hoje às ${hour(iso)}`;
  if (sameDay(date, yesterday)) return `ontem às ${hour(iso)}`;
  return `em ${pad(date.getDate())}/${pad(date.getMonth() + 1)} às ${hour(iso)}`;
}

/** "9 de dez., 14h06". */
export function dayAndHour(iso: string): string {
  const day = new Intl.DateTimeFormat('pt-BR', { day: 'numeric', month: 'short' }).format(
    new Date(iso),
  );
  return `${day}, ${hour(iso)}`;
}

/** Só letras e números do código de pareamento, em maiúsculas (`K7QM2XPA`). */
export function pairingChars(code: string): string {
  return code.replace(/[^0-9a-z]/gi, '').toUpperCase();
}

/** Dígitos do número digitado. */
export function phoneDigits(value: string): string {
  return value.replace(/\D/g, '');
}
