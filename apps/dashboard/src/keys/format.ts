// Datas e prazos das linhas, em linguagem de gente (keys.html, folha S1).

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;

const two = (value: number): string => String(value).padStart(2, '0');

/** "02/06". Em outro ano, "02/06/2025". */
export function dayMonth(iso: string, now: Date): string {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return '';
  const base = `${two(at.getDate())}/${two(at.getMonth() + 1)}`;
  return at.getFullYear() === now.getFullYear() ? base : `${base}/${at.getFullYear()}`;
}

/** "agora", "há 3 min", "há 1 h", "há 2 dias"; passado de 30 dias, `null` (vale a data). */
export function ago(iso: string, now: Date): string | null {
  const passed = now.getTime() - new Date(iso).getTime();
  if (Number.isNaN(passed)) return null;
  if (passed < MINUTE) return 'agora';
  if (passed < HOUR) return `há ${Math.floor(passed / MINUTE)} min`;
  if (passed < DAY) return `há ${Math.floor(passed / HOUR)} h`;
  const days = Math.floor(passed / DAY);
  if (days <= 30) return days === 1 ? 'há 1 dia' : `há ${days} dias`;
  return null;
}

/** "18 h", "40 min": quanto falta até a data. `null` se já passou. */
export function remaining(iso: string, now: Date): string | null {
  const left = new Date(iso).getTime() - now.getTime();
  if (Number.isNaN(left) || left <= 0) return null;
  if (left < HOUR) return `${Math.max(1, Math.ceil(left / MINUTE))} min`;
  return `${Math.ceil(left / HOUR)} h`;
}

/** A data mais `days` dias, em ISO. */
export function plusDays(iso: string, days: number): string {
  return new Date(new Date(iso).getTime() + days * DAY).toISOString();
}

/** Dias inteiros desde a data. */
export function daysSince(iso: string, now: Date): number {
  return Math.floor((now.getTime() - new Date(iso).getTime()) / DAY);
}
