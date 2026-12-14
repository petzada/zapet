// Relatório da bancada de custo (F8-10, D-136): junta as rodadas de `POST /_debug/agent-bench`,
// calcula a distribuição de tokens e o custo por cliente atendido em R$ e propõe unidade, valor e
// franquias. Sem dependência de runtime (só tipos): roda no script `apps/api/scripts/bancada.ts`
// (Node) e nos testes.
//
// Repositório público (D-133): o relatório nunca cita o id do modelo de ponta; esse degrau
// aparece só como "modelo de ponta".
import type { BenchConversation, BenchResult, BenchTier } from './bench.js';

/** Preço em US$ por milhão de tokens. */
export interface Prices {
  readonly input: number;
  readonly output: number;
  readonly cacheRead: number;
  readonly cacheWrite: number;
}

/**
 * Preço padrão do modelo da linha Agentes (o do `vars.AGENT_MODEL` no `wrangler.jsonc`), da
 * página oficial de preços da Anthropic, para pedidos de até 100 mil tokens de entrada.
 * Escrita de cache de 5 min = 1,25× a entrada; leitura = 0,1× a entrada.
 */
export const DEFAULT_STANDARD_PRICES: Prices = {
  input: 0.1,
  output: 0.5,
  cacheRead: 0.01,
  cacheWrite: 0.125,
};
export const PRICES_SOURCE = 'https://platform.claude.com/docs/en/about-claude/pricing';
export const PRICES_DATE = '2026-11-03';

/** Planos da linha Agentes (D-132, D-136): preço mensal e franquia de clientes atendidos. */
export interface PlanRow {
  readonly id: string;
  readonly name: string;
  readonly priceBrl: number;
  readonly included: number;
  readonly hardLimit: number;
}

/** Espelho de `@zapet/pricing` (o teste confere que não divergiu). */
export const DEFAULT_PLANS: readonly PlanRow[] = [
  { id: 'agents_1', name: 'Agentes 1', priceBrl: 97, included: 1000, hardLimit: 1200 },
  { id: 'agents_3', name: 'Agentes 3', priceBrl: 197, included: 3000, hardLimit: 3600 },
  { id: 'agents_10', name: 'Agentes 10', priceBrl: 497, included: 8000, hardLimit: 9600 },
];

/** Mistura presumida de conversas num mês (soma 1). Parâmetro do script. */
export const DEFAULT_MIX: Readonly<Record<string, number>> = {
  curta: 0.35,
  media: 0.35,
  longa: 0.1,
  base_grande: 0.15,
  instrucoes_longas: 0.05,
};

export interface ReportOptions {
  readonly tier: BenchTier;
  readonly prices: Prices;
  /** R$ por US$. */
  readonly fx: number;
  readonly fxDate: string;
  readonly mix: Readonly<Record<string, number>>;
  /** Conversas por cliente atendido no mês (um contato pode voltar). */
  readonly conversationsPerClient: number;
  /** Fatia máxima do preço do plano que o custo de IA pode comer, para a proposta. */
  readonly targetShare: number;
  readonly plans: readonly PlanRow[];
  readonly generatedAt: string;
}

export interface ScenarioStats {
  readonly scenario: string;
  readonly runs: number;
  readonly incomplete: number;
  readonly calls: Stat;
  readonly input: Stat;
  readonly output: Stat;
  readonly cacheRead: Stat;
  readonly cacheWrite: Stat;
  readonly costBrl: Stat;
}

export interface Stat {
  readonly mean: number;
  readonly p50: number;
  readonly p90: number;
  readonly max: number;
}

export function conversationCostUsd(c: BenchConversation, prices: Prices): number {
  return (
    (c.input_tokens * prices.input +
      c.output_tokens * prices.output +
      c.cache_read_tokens * prices.cacheRead +
      c.cache_write_tokens * prices.cacheWrite) /
    1_000_000
  );
}

export function stat(values: readonly number[]): Stat {
  if (values.length === 0) return { mean: 0, p50: 0, p90: 0, max: 0 };
  const sorted = [...values].sort((a, b) => a - b);
  const at = (q: number) => sorted[Math.min(sorted.length - 1, Math.ceil(q * sorted.length) - 1)];
  return {
    mean: values.reduce((a, b) => a + b, 0) / values.length,
    p50: at(0.5) ?? 0,
    p90: at(0.9) ?? 0,
    max: sorted[sorted.length - 1] ?? 0,
  };
}

/** Estatística por cenário. Conversas que não terminaram ficam de fora do custo. */
export function scenarioStats(
  results: readonly BenchResult[],
  prices: Prices,
  fx: number,
): ScenarioStats[] {
  const byScenario = new Map<string, BenchConversation[]>();
  const incomplete = new Map<string, number>();
  for (const result of results) {
    for (const c of result.conversations) {
      if (c.outcome === 'budget_exhausted' || c.outcome === 'model_error') {
        incomplete.set(c.scenario, (incomplete.get(c.scenario) ?? 0) + 1);
        continue;
      }
      const list = byScenario.get(c.scenario) ?? [];
      list.push(c);
      byScenario.set(c.scenario, list);
    }
  }
  const ids = new Set([...byScenario.keys(), ...incomplete.keys()]);
  return [...ids].map((scenario) => {
    const list = byScenario.get(scenario) ?? [];
    return {
      scenario,
      runs: list.length,
      incomplete: incomplete.get(scenario) ?? 0,
      calls: stat(list.map((c) => c.calls)),
      input: stat(list.map((c) => c.input_tokens)),
      output: stat(list.map((c) => c.output_tokens)),
      cacheRead: stat(list.map((c) => c.cache_read_tokens)),
      cacheWrite: stat(list.map((c) => c.cache_write_tokens)),
      costBrl: stat(list.map((c) => conversationCostUsd(c, prices) * fx)),
    };
  });
}

/** Custo médio de um cliente atendido (R$), pela mistura e pelas conversas por cliente. */
export function costPerClient(
  stats: readonly ScenarioStats[],
  mix: Readonly<Record<string, number>>,
  conversationsPerClient: number,
  pick: (s: ScenarioStats) => number = (s) => s.costBrl.mean,
): number {
  let weight = 0;
  let total = 0;
  for (const s of stats) {
    const w = mix[s.scenario] ?? 0;
    if (w <= 0 || s.runs === 0) continue;
    weight += w;
    total += w * pick(s);
  }
  return weight === 0 ? 0 : (total / weight) * conversationsPerClient;
}

/** Maior franquia (arredondada para baixo em centenas) que cabe na fatia-alvo do preço. */
export function maxAllowance(priceBrl: number, share: number, perClientBrl: number): number {
  if (perClientBrl <= 0) return Number.POSITIVE_INFINITY;
  // A tolerância de 20% (D-136) também é atendida: o teto é 1,2× a franquia.
  return Math.floor((priceBrl * share) / (perClientBrl * 1.2) / 100) * 100;
}

const brl = (v: number, digits = 2) =>
  `R$ ${v.toLocaleString('pt-BR', { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;
const int = (v: number) => Math.round(v).toLocaleString('pt-BR');
const pct = (v: number) => `${(v * 100).toLocaleString('pt-BR', { maximumFractionDigits: 1 })}%`;

export function renderReport(results: readonly BenchResult[], options: ReportOptions): string {
  const stats = scenarioStats(results, options.prices, options.fx);
  const tierName =
    options.tier === 'premium'
      ? 'modelo de ponta (degrau Agência)'
      : `linha Agentes (${results.find((r) => r.model)?.model ?? 'AGENT_MODEL'})`;
  const conversations = results.reduce((n, r) => n + r.conversations.length, 0);
  const mean = costPerClient(stats, options.mix, options.conversationsPerClient);
  const p90 = costPerClient(
    stats,
    options.mix,
    options.conversationsPerClient,
    (s) => s.costBrl.p90,
  );
  const worst = stats.reduce((m, s) => Math.max(m, s.costBrl.p90), 0);
  const worstScenario = stats.find((s) => s.costBrl.p90 === worst)?.scenario ?? '-';
  const worstPerClient = worst * options.conversationsPerClient;

  const lines: string[] = [];
  lines.push('# Bancada de custo do agente (F8-10, D-136)');
  lines.push('');
  lines.push(
    `Gerado em ${options.generatedAt}. Modelo: ${tierName}. ${results.length} rodadas, ${conversations} conversas sintéticas (empresa, pessoas e base inventadas; nada de cliente).`,
  );
  lines.push('');
  lines.push('## Parâmetros');
  lines.push('');
  lines.push(
    `- Preço (US$ por milhão de tokens): entrada ${options.prices.input}, saída ${options.prices.output}, leitura de cache ${options.prices.cacheRead}, escrita de cache ${options.prices.cacheWrite}.`,
  );
  if (options.tier === 'standard') {
    lines.push(
      `  Padrão tirado da página oficial de preços da Anthropic (${PRICES_SOURCE}), tabela de ${PRICES_DATE}, faixa de pedidos com até 100 mil tokens de entrada. Confira antes de decidir.`,
    );
  }
  lines.push(`- Câmbio: ${brl(options.fx)} por US$ (${options.fxDate}).`);
  lines.push(`- Conversas por cliente atendido no mês: ${options.conversationsPerClient}.`);
  lines.push(
    `- Mistura presumida de conversas: ${Object.entries(options.mix)
      .map(([k, v]) => `${k} ${pct(v)}`)
      .join(', ')}.`,
  );
  lines.push(`- Fatia-alvo do preço do plano para o custo de IA: ${pct(options.targetShare)}.`);
  lines.push('');
  lines.push('## Distribuição de tokens por conversa');
  lines.push('');
  lines.push(
    '| Cenário | Rodadas | Chamadas (média) | Entrada p50 / p90 | Saída p50 / p90 | Cache lido p50 / p90 | Cache escrito p50 / p90 | Custo p50 / p90 / máx |',
  );
  lines.push('|---|---|---|---|---|---|---|---|');
  for (const s of stats) {
    const runs = s.incomplete > 0 ? `${s.runs} (+${s.incomplete} incompletas)` : `${s.runs}`;
    lines.push(
      `| ${s.scenario} | ${runs} | ${s.calls.mean.toFixed(1)} | ${int(s.input.p50)} / ${int(s.input.p90)} | ${int(s.output.p50)} / ${int(s.output.p90)} | ${int(s.cacheRead.p50)} / ${int(s.cacheRead.p90)} | ${int(s.cacheWrite.p50)} / ${int(s.cacheWrite.p90)} | ${brl(s.costBrl.p50, 4)} / ${brl(s.costBrl.p90, 4)} / ${brl(s.costBrl.max, 4)} |`,
    );
  }
  lines.push('');
  lines.push('## Custo por cliente atendido');
  lines.push('');
  lines.push(
    `- Na mistura, média: **${brl(mean, 4)}**; usando o p90 de cada cenário: ${brl(p90, 4)}.`,
  );
  lines.push(
    `- Pior caso (todo cliente no cenário mais caro, ${worstScenario}, p90): ${brl(worstPerClient, 4)}.`,
  );
  lines.push('');
  lines.push(
    '| Plano | Preço | Franquia (teto 120%) | Custo de IA na franquia (mistura) | No teto, pior caso | % do preço (mistura / pior) |',
  );
  lines.push('|---|---|---|---|---|---|');
  for (const plan of options.plans) {
    const mixed = plan.included * mean;
    const ceiling = plan.hardLimit * worstPerClient;
    lines.push(
      `| ${plan.name} | ${brl(plan.priceBrl)} | ${int(plan.included)} (${int(plan.hardLimit)}) | ${brl(mixed)} | ${brl(ceiling)} | ${pct(mixed / plan.priceBrl)} / ${pct(ceiling / plan.priceBrl)} |`,
    );
  }
  lines.push('');
  lines.push('## Proposta para a D-136 (decisão final do fundador)');
  lines.push('');
  const fits = options.plans.every(
    (plan) => plan.hardLimit * mean <= plan.priceBrl * options.targetShare,
  );
  const worstFits = options.plans.every(
    (plan) => plan.hardLimit * worstPerClient <= plan.priceBrl * options.targetShare,
  );
  lines.push(
    `- **Unidade:** ${
      worstFits
        ? 'manter "cliente atendido no mês": mesmo com todo cliente no pior cenário, o custo cabe na fatia-alvo.'
        : fits
          ? 'manter "cliente atendido no mês" (simples de explicar), mas o pior cenário passa da fatia-alvo: a conversa enorme que conta 1 é o risco. Proteções: teto de mensagens respondidas por cliente no mês, ou contar de novo a cada N respostas.'
          : 'a mistura já passa da fatia-alvo com as franquias atuais: reduzir as franquias abaixo ou mudar a unidade para respostas do agente.'
    }`,
  );
  lines.push('- **Franquias que cabem na fatia-alvo** (incluindo a tolerância de 20%):');
  for (const plan of options.plans) {
    const byMix = maxAllowance(plan.priceBrl, options.targetShare, mean);
    const byWorst = maxAllowance(plan.priceBrl, options.targetShare, worstPerClient);
    lines.push(
      `  - ${plan.name} (${brl(plan.priceBrl)}): hoje ${int(plan.included)}; cabe até ${Number.isFinite(byMix) ? int(byMix) : 'sem limite'} na mistura e ${Number.isFinite(byWorst) ? int(byWorst) : 'sem limite'} no pior caso.`,
    );
  }
  lines.push(
    `- **Valor:** com a mistura, a IA custa ${pct(((options.plans[0]?.included ?? 0) * mean) / (options.plans[0]?.priceBrl ?? 1))} do ${options.plans[0]?.name ?? 'primeiro plano'} na franquia cheia. Os preços atuais seguem de pé se essa fatia ficar abaixo da fatia-alvo; senão, a alavanca é a franquia, não o preço.`,
  );
  lines.push('');
  lines.push(
    'Limites da medição: conversas sintéticas em português, uma execução por mensagem do contato (sem juntar mensagens seguidas), ferramentas simuladas (a base devolve 3 trechos do tamanho real), cache de 5 minutos aquecido só dentro da própria conversa.',
  );
  lines.push('');
  return lines.join('\n');
}
