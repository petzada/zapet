// Limites do degrau para os agentes (F8-03, D-135), conferidos no servidor. Tudo sai de
// `@zapet/pricing` (recursos por degrau como dados); aqui só vira `402 plan_upgrade_required`
// com o plano que libera no `hint`.
//
// Vale nos dois modos (`zp_test_` e `zp_live_`): o agente é o motivo para subir de degrau
// (D-135), e a conta sem plano Agentes não monta agente nem no sandbox.
import type { AgentTemplate, AgentTool } from '@zapet/contracts';
import {
  AGENCY_NAME,
  agentsPerNumber,
  formatBRL,
  hasFeature,
  type PlanFeature,
  type PlanId,
  plansOf,
} from '@zapet/pricing';
import { ApiError } from '../errors.js';
import { AGENT_TEMPLATES, TOOL_FEATURE, TOOL_LABELS } from './catalog.js';

/** Plano da conta; `null` sem assinatura. */
export type AgentPlan = PlanId | null;

const PLAN_PATH = 'no painel, em Plano';

/** Sem agente no plano (API ou sem assinatura): toda escrita responde 402. */
export function requireAgents(plan: AgentPlan): asserts plan is PlanId {
  if (plan !== null && hasFeature(plan, 'agent')) return;
  const entry = lowestPlanWith('agent');
  throw new ApiError('plan_upgrade_required', {
    detail:
      plan === null
        ? 'A conta ainda não tem um plano com agente de IA.'
        : 'O plano API não tem agente de IA.',
    hint: `Mude para um plano Agentes ${PLAN_PATH}: a partir de ${entry.price}/mês com ${entry.included} ${entry.included === 1 ? 'número' : 'números'}. Os agentes guardados voltam desligados.`,
  });
}

/** Ferramentas pedidas que o plano não libera viram 402, com o primeiro plano que libera. */
export function requireTools(plan: PlanId, tools: readonly AgentTool[]): void {
  const blocked = tools.filter((tool) => !hasFeature(plan, TOOL_FEATURE[tool]));
  const first = blocked[0];
  if (first === undefined) return;
  const target = lowestPlanWith(TOOL_FEATURE[first]);
  const names = blocked.map((tool) => TOOL_LABELS[tool]).join(', ');
  throw new ApiError('plan_upgrade_required', {
    detail: `O seu plano não libera ${blocked.length === 1 ? 'a ferramenta' : 'as ferramentas'}: ${names}.`,
    hint: `${capitalize(names)} ${blocked.length === 1 ? 'vem' : 'vêm'} a partir do ${target.name}. Mude ${PLAN_PATH}, ou tire ${blocked.length === 1 ? 'a ferramenta' : 'as ferramentas'} de \`tools\`.`,
  });
}

/** O modelo cujas ferramentas o plano não libera fica travado (quadro "modelos travados"). */
export function requireTemplate(plan: PlanId, template: AgentTemplate): void {
  const blocked = AGENT_TEMPLATES[template].tools.find(
    (tool) => !hasFeature(plan, TOOL_FEATURE[tool]),
  );
  if (blocked === undefined) return;
  const target = lowestPlanWith(TOOL_FEATURE[blocked]);
  throw new ApiError('plan_upgrade_required', {
    detail: `O modelo \`${template}\` usa ${TOOL_LABELS[blocked]}, que o seu plano não libera.`,
    hint: `Esse modelo vem a partir do ${target.name}. Mude ${PLAN_PATH}, ou comece pelo modelo \`support\` ou \`blank\`.`,
  });
}

/** Roteamento entre agentes do mesmo número: só com vários agentes por número. */
export function requireRouting(plan: PlanId): void {
  if (hasFeature(plan, 'multi_agent')) return;
  throw new ApiError('plan_upgrade_required', {
    detail: 'O seu plano tem um agente por número, sem dividir o número por horário ou assunto.',
    hint: `Dividir o número entre agentes vem a partir do ${lowestPlanWith('multi_agent').name}. Mude ${PLAN_PATH}, ou mande \`routing\` como \`null\`.`,
  });
}

/**
 * Cabe mais um agente ativo no número? `others` são os agentes não guardados do número, fora o
 * próprio. No Agentes 1, um por número (`agentsPerNumber`).
 */
export function requireRoomOnNumber(plan: PlanId, others: number, instancePublicId: string): void {
  const limit = agentsPerNumber(plan);
  if (limit === null || others < limit) return;
  throw new ApiError('plan_upgrade_required', {
    detail: `O seu plano tem ${limit === 1 ? 'um agente' : `${limit} agentes`} por número, e a instância ${instancePublicId} já tem.`,
    hint: `Vários agentes no mesmo número (ex.: vendas e suporte) vêm a partir do ${lowestPlanWith('multi_agent').name}. Mude ${PLAN_PATH}, ou use outro número.`,
  });
}

/** Primeiro degrau que tem o recurso, com o preço para o texto. O Agência não tem preço (D-85). */
function lowestPlanWith(feature: PlanFeature): {
  name: string;
  price: string;
  included: number;
} {
  const plan = plansOf('agents').find((p) => hasFeature(p.id, feature));
  if (plan) {
    return { name: plan.name, price: formatBRL(plan.monthlyCents), included: plan.included };
  }
  return { name: AGENCY_NAME, price: 'preço combinado', included: 1 };
}

function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}
