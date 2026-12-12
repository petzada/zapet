// Textos de tempo e de franquia da tela Instâncias (instancias.html), na hora local de quem vê.
import {
  formatBRL,
  getPlan,
  isRetentionDays,
  planTotalCents,
  retentionAddonCents,
  type SelfServePlanId,
  unitCents,
} from '@zapet/pricing';
import type { PlanInfo } from './api';

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

const two = (value: number): string => String(value).padStart(2, '0');
const valid = (at: Date): boolean => !Number.isNaN(at.getTime());

const sameDay = (a: Date, b: Date): boolean =>
  a.getFullYear() === b.getFullYear() &&
  a.getMonth() === b.getMonth() &&
  a.getDate() === b.getDate();

/** "14h30" (e "13h" na hora cheia, como nos quadros). */
export function hour(iso: string): string {
  const at = new Date(iso);
  if (!valid(at)) return '';
  return at.getMinutes() === 0
    ? `${at.getHours()}h`
    : `${two(at.getHours())}h${two(at.getMinutes())}`;
}

/** "16/12". */
export function day(iso: string): string {
  const at = new Date(iso);
  return valid(at) ? `${two(at.getDate())}/${two(at.getMonth() + 1)}` : '';
}

/** "às 14h30" hoje, "ontem às 14h30", "em 08/12 às 14h30". */
export function whenAt(iso: string, now: Date): string {
  const at = new Date(iso);
  if (!valid(at)) return '';
  if (sameDay(at, now)) return `às ${hour(iso)}`;
  if (sameDay(at, new Date(now.getTime() - DAY))) return `ontem às ${hour(iso)}`;
  return `em ${day(iso)} às ${hour(iso)}`;
}

/** "hoje, 13h", "amanhã, 13h", "16/12, 13h": até quando algo vale. */
export function until(iso: string, now: Date): string {
  const at = new Date(iso);
  if (!valid(at)) return '';
  if (sameDay(at, now)) return `hoje, ${hour(iso)}`;
  if (sameDay(at, new Date(now.getTime() + DAY))) return `amanhã, ${hour(iso)}`;
  return `${day(iso)}, ${hour(iso)}`;
}

/** "apaga hoje às 23h59", "apaga em 6 dias": o prazo de uma excluída. */
export function purgeIn(iso: string, now: Date): { readonly text: string; readonly last: boolean } {
  const at = new Date(iso);
  if (!valid(at)) return { text: '', last: false };
  if (sameDay(at, now) || at.getTime() <= now.getTime()) {
    return { text: `apaga hoje às ${hour(iso)}`, last: true };
  }
  // Dias de calendário: "apaga em 6 dias" vale para o dia inteiro, não para as horas que faltam.
  const start = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const days = Math.max(1, Math.round((start(at) - start(now)) / DAY));
  return { text: days === 1 ? 'apaga amanhã' : `apaga em ${days} dias`, last: false };
}

/** "0:14": o tempo até o próximo QR. */
export function countdown(seconds: number): string {
  const s = Math.max(0, Math.ceil(seconds));
  return `${Math.floor(s / 60)}:${two(s % 60)}`;
}

/** "13ª", "3ª". */
export const ordinal = (n: number): string => `${n}ª`;

/** "1 vaga livre", "2 vagas livres". */
export const freeSlots = (n: number): string => (n === 1 ? '1 vaga livre' : `${n} vagas livres`);

/** "12 instâncias", "1 instância". */
export const instancesCount = (n: number): string => (n === 1 ? '1 instância' : `${n} instâncias`);

/** Franquia de produção da conta: incluídas mais extras pagos. */
export const allowance = (plan: PlanInfo): number => plan.included + plan.extras;

/** "Agentes 10 + 2 extras", "API". */
export function planLine(plan: PlanInfo): string {
  if (plan.extras === 0) return plan.name;
  return `${plan.name} + ${plan.extras === 1 ? '1 extra' : `${plan.extras} extras`}`;
}

function selfServe(id: string): SelfServePlanId | null {
  try {
    getPlan(id as SelfServePlanId);
    return id as SelfServePlanId;
  } catch {
    return null;
  }
}

/**
 * O número extra pelo unitário do plano (D-134) e a mensalidade com ele, de `@zapet/pricing`.
 * `null` no Agência (preço de contrato, fora da tela).
 */
export function extraPrice(
  plan: PlanInfo,
): { readonly monthly: string; readonly newTotal: string } | null {
  const id = selfServe(plan.id);
  if (!id) return null;
  const numbers = allowance(plan) + 1;
  const retention = isRetentionDays(plan.retentionDays)
    ? retentionAddonCents(plan.retentionDays)
    : 0;
  return {
    monthly: formatBRL(unitCents(id)),
    newTotal: formatBRL(planTotalCents(id, numbers) + retention),
  };
}
