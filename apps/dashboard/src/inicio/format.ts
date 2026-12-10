// Tempo em linguagem de gente, nos textos do checklist.

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const two = (value: number): string => String(value).padStart(2, '0');

/** "agora", "há 3 min", "há 2 h", "em 08/12": quando o passo foi concluído. */
export function when(iso: string, now: Date): string {
  const at = new Date(iso);
  const passed = now.getTime() - at.getTime();
  if (Number.isNaN(passed)) return '';
  if (passed < MINUTE) return 'agora';
  if (passed < HOUR) return `há ${Math.floor(passed / MINUTE)} min`;
  if (passed < DAY) return `há ${Math.floor(passed / HOUR)} h`;
  return `em ${two(at.getDate())}/${two(at.getMonth() + 1)}`;
}

/** "3 min 12 s", "45 s", "2 h 05 min": o tempo do cadastro até a 1ª mensagem. */
export function elapsed(fromIso: string, toIso: string): string | null {
  const total = Math.round((new Date(toIso).getTime() - new Date(fromIso).getTime()) / 1000);
  if (!Number.isFinite(total) || total < 0) return null;
  if (total < 60) return `${total} s`;
  if (total < 3600) return `${Math.floor(total / 60)} min ${two(total % 60)} s`;
  return `${Math.floor(total / 3600)} h ${two(Math.floor((total % 3600) / 60))} min`;
}

/** "14h31": a hora de um evento, no toast. */
export function hour(iso: string): string {
  const at = new Date(iso);
  return Number.isNaN(at.getTime()) ? '' : `${two(at.getHours())}h${two(at.getMinutes())}`;
}

/** Primeiro nome, para o cumprimento. */
export function firstName(name: string): string {
  return name.trim().split(/\s+/)[0] ?? '';
}
