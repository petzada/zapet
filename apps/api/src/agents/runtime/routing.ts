// Qual agente atende uma conversa (F8-04, D-135, D-138), conferido contra o plano de AGORA a
// cada uso: depois de um downgrade, o agente pode ter ferramentas ou roteamento que o plano não
// libera mais (D-137). Regras:
//
// - Plano sem agente (API, sem assinatura): ninguém atende.
// - Sem vários agentes por número (Agentes 1): só o agente ligado mais antigo do número atende,
//   sem roteamento.
// - Com vários agentes (Agentes 3+): a conversa fica com o agente que já a atende (se ainda
//   ligado); senão, pelo `routing` do número: por horário (quem está no horário) ou por assunto
//   (um dos `topics` aparece na mensagem); sem ninguém, o `fallback`.
// - Fora do `schedule` do agente escolhido, ele não responde.
// - Ferramentas: só as ligadas no agente que o plano libera hoje (`TOOL_FEATURE`).
import type { AgentRouting, AgentSchedule, AgentTool, AgentWeekday } from '@zapet/contracts';
import { agentsPerNumber, hasFeature, type PlanId } from '@zapet/pricing';
import { TOOL_FEATURE } from '../catalog.js';

export interface RuntimeAgent {
  readonly id: string;
  readonly name: string;
  readonly instructions: string;
  readonly schedule: AgentSchedule | null;
  readonly tools: readonly AgentTool[];
  readonly routing: AgentRouting | null;
  readonly createdAt: Date;
}

/** Ferramentas que esta execução oferece ao modelo: ligadas no agente e liberadas no plano. */
export function allowedTools(plan: PlanId, tools: readonly AgentTool[]): AgentTool[] {
  return tools.filter((tool) => hasFeature(plan, TOOL_FEATURE[tool]));
}

/**
 * Escolhe o agente da conversa. `enabled` vem do mais antigo para o mais novo. `stickyId` é o
 * agente que já atende a conversa. `text` é a última mensagem do contato (roteamento por assunto).
 */
export function pickAgent(input: {
  readonly plan: PlanId | null;
  readonly enabled: readonly RuntimeAgent[];
  readonly stickyId: string | null;
  readonly text: string;
  readonly at: Date;
}): RuntimeAgent | null {
  const { plan, enabled } = input;
  if (plan === null || !hasFeature(plan, 'agent') || enabled.length === 0) return null;
  const multi = hasFeature(plan, 'multi_agent');
  const perNumber = agentsPerNumber(plan);
  if (!multi || perNumber === 1) return enabled[0] ?? null;

  const sticky = enabled.find((a) => a.id === input.stickyId);
  if (sticky) return sticky;
  const routed = enabled.filter((a) => a.routing !== null);
  if (routed.length === 0) return enabled[0] ?? null;
  const fallback = routed.find((a) => a.routing?.fallback) ?? null;
  const by = routed[0]?.routing?.by;
  if (by === 'schedule') {
    const inHours = routed.find(
      (a) => !a.routing?.fallback && a.schedule !== null && inSchedule(a.schedule, input.at),
    );
    return inHours ?? fallback ?? enabled[0] ?? null;
  }
  const text = normalize(input.text);
  const byTopic = routed.find((a) =>
    (a.routing?.topics ?? []).some((topic) => {
      const t = normalize(topic);
      return t.length > 0 && text.includes(t);
    }),
  );
  return byTopic ?? fallback ?? enabled[0] ?? null;
}

const WEEKDAYS: readonly AgentWeekday[] = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

/** `at` cai numa das faixas do horário (no fuso dele)? */
export function inSchedule(schedule: AgentSchedule, at: Date): boolean {
  let parts: Intl.DateTimeFormatPart[];
  try {
    parts = new Intl.DateTimeFormat('en-US', {
      timeZone: schedule.timezone,
      weekday: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(at);
  } catch {
    return false;
  }
  const weekday = parts
    .find((p) => p.type === 'weekday')
    ?.value.toLowerCase()
    .slice(0, 3);
  const hour = Number(parts.find((p) => p.type === 'hour')?.value ?? 'NaN');
  const minute = Number(parts.find((p) => p.type === 'minute')?.value ?? 'NaN');
  const day = WEEKDAYS.find((d) => d === weekday);
  if (!day || Number.isNaN(hour) || Number.isNaN(minute)) return false;
  const now = hour * 60 + minute;
  return schedule.windows.some(
    (w) => w.days.includes(day) && now >= toMinutes(w.start) && now < toMinutes(w.end),
  );
}

function toMinutes(hhmm: string): number {
  const [h, m] = hhmm.split(':').map(Number) as [number, number];
  return h * 60 + m;
}

function normalize(text: string): string {
  return text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
}
