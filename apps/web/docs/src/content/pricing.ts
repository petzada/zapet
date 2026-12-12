// Números de plano que aparecem na doc (franquia de clientes atendidos, tolerância, retenção e
// preços dos add-ons). Saem todos de `@zapet/pricing`, o único lugar com preço e limite escritos:
// o guia usa um `{{marcador}}` e o valor muda sozinho quando o pacote mudar.
import {
  AI_CLIENTS,
  AI_TOLERANCE_PERCENT,
  AI_WARNING_PERCENTS,
  BASE_RETENTION_DAYS,
  FRONTIER_MODEL_LABEL,
  formatBRL,
  formatCount,
  getPlan,
  RETENTION_ADDONS,
  retentionAddonCents,
  withTolerance,
} from '@zapet/pricing';

const percents = (values: readonly number[]) => values.map((value) => `${value}%`).join(' e ');

const days = RETENTION_ADDONS.map((addon) => addon.days);

/** Valores dos marcadores de plano dos guias, ex.: `{{ai_clients_agents_1}}` → `1.000`. */
export const PRICING_PLACEHOLDERS: Readonly<Record<string, string>> = {
  ai_clients_agents_1: formatCount(AI_CLIENTS.agents_1),
  ai_clients_agents_3: formatCount(AI_CLIENTS.agents_3),
  ai_clients_agents_10: formatCount(AI_CLIENTS.agents_10),
  ai_limit_agents_1: formatCount(withTolerance(AI_CLIENTS.agents_1)),
  ai_limit_agents_3: formatCount(withTolerance(AI_CLIENTS.agents_3)),
  ai_limit_agents_10: formatCount(withTolerance(AI_CLIENTS.agents_10)),
  ai_tolerance: `${AI_TOLERANCE_PERCENT}%`,
  ai_warnings: percents(AI_WARNING_PERCENTS),
  retention_base: String(BASE_RETENTION_DAYS),
  retention_addons: days.join(' ou '),
  retention_30_price: formatBRL(retentionAddonCents(30)),
  retention_90_price: formatBRL(retentionAddonCents(90)),
  price_agents_1: formatBRL(getPlan('agents_1').monthlyCents),
  frontier_model: FRONTIER_MODEL_LABEL,
};
