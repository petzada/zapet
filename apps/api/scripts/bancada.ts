// Bancada de custo do agente (F8-10, D-136). Chama `POST /_debug/agent-bench` no Worker de
// produção N vezes (a chave da Anthropic só existe lá), junta as rodadas e grava o relatório em
// Markdown e os dados brutos em JSON.
//
// Uso (na pasta apps/api):
//   DEBUG_TOKEN=... node scripts/bancada.ts
//
// Variáveis (todas opcionais, menos DEBUG_TOKEN):
//   BANCADA_URL            base da API (padrão https://api.zapet.dev)
//   BANCADA_RODADAS        rodadas por cenário (padrão 5; cada rodada é 1 requisição por cenário)
//   BANCADA_CENARIOS       lista separada por vírgula (padrão: todos)
//   BANCADA_TIER           standard (linha Agentes) ou premium (modelo de ponta, degrau Agência)
//   PRECO_ENTRADA, PRECO_SAIDA, PRECO_CACHE_LEITURA, PRECO_CACHE_ESCRITA
//                          US$ por milhão de tokens (padrão: tabela oficial do modelo da linha
//                          Agentes; no premium são obrigatórias)
//   CAMBIO                 R$ por US$ (padrão 5.50; confira a cotação do dia)
//   CAMBIO_DATA            data da cotação, para o relatório
//   CONVERSAS_POR_CLIENTE  conversas por cliente atendido no mês (padrão 1)
//   FATIA_ALVO             fatia máxima do preço do plano para a IA (padrão 0.25)
//   MISTURA                ex.: "curta=0.35,media=0.35,longa=0.1,base_grande=0.15,instrucoes_longas=0.05"
//   BANCADA_SAIDA          caminho do .md (padrão bancada-<data>.md na pasta atual; o .json ao lado)
import { writeFileSync } from 'node:fs';
import type { BenchResult } from '../src/agents/bancada/bench.ts';
import {
  DEFAULT_MIX,
  DEFAULT_PLANS,
  DEFAULT_STANDARD_PRICES,
  type Prices,
  renderReport,
} from '../src/agents/bancada/report.ts';

const env = process.env;
const token = env.DEBUG_TOKEN?.trim();
if (!token) fail('Defina DEBUG_TOKEN (o mesmo secret do Worker zapet-api).');
const base = (env.BANCADA_URL ?? 'https://api.zapet.dev').replace(/\/$/, '');
const rounds = positiveInt(env.BANCADA_RODADAS ?? '5', 'BANCADA_RODADAS');
const tier = env.BANCADA_TIER === 'premium' ? 'premium' : 'standard';
const scenarios = (env.BANCADA_CENARIOS ?? 'curta,media,longa,base_grande,instrucoes_longas')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);

const prices: Prices =
  tier === 'premium'
    ? {
        input: required('PRECO_ENTRADA'),
        output: required('PRECO_SAIDA'),
        cacheRead: required('PRECO_CACHE_LEITURA'),
        cacheWrite: required('PRECO_CACHE_ESCRITA'),
      }
    : {
        input: num('PRECO_ENTRADA', DEFAULT_STANDARD_PRICES.input),
        output: num('PRECO_SAIDA', DEFAULT_STANDARD_PRICES.output),
        cacheRead: num('PRECO_CACHE_LEITURA', DEFAULT_STANDARD_PRICES.cacheRead),
        cacheWrite: num('PRECO_CACHE_ESCRITA', DEFAULT_STANDARD_PRICES.cacheWrite),
      };

const mix = env.MISTURA ? parseMix(env.MISTURA) : DEFAULT_MIX;
const today = new Date().toISOString().slice(0, 10);

const results: BenchResult[] = [];
for (let round = 1; round <= rounds; round += 1) {
  for (const scenario of scenarios) {
    const response = await fetch(`${base}/_debug/agent-bench`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ scenarios: [scenario], tier }),
    });
    if (!response.ok) {
      const body = await response.text();
      fail(`Rodada ${round}, ${scenario}: HTTP ${response.status}\n${body.slice(0, 500)}`);
    }
    const result = (await response.json()) as BenchResult;
    results.push(result);
    const c = result.conversations[0];
    process.stdout.write(
      `rodada ${round}/${rounds} ${scenario}: ${c?.outcome ?? '?'}, ${result.totals.calls} chamadas, ${result.totals.input_tokens} in / ${result.totals.output_tokens} out / ${result.totals.cache_read_tokens} cache lido / ${result.totals.cache_write_tokens} cache escrito\n`,
    );
  }
}

const report = renderReport(results, {
  tier,
  prices,
  fx: num('CAMBIO', 5.5),
  fxDate: env.CAMBIO_DATA ?? 'valor padrão do script, confira a cotação',
  mix,
  conversationsPerClient: num('CONVERSAS_POR_CLIENTE', 1),
  targetShare: num('FATIA_ALVO', 0.25),
  plans: DEFAULT_PLANS,
  generatedAt: today,
});
const out = env.BANCADA_SAIDA ?? `bancada-${today}.md`;
writeFileSync(out, report);
writeFileSync(`${out.replace(/\.md$/, '')}.json`, `${JSON.stringify(results, null, 2)}\n`);
process.stdout.write(`\nRelatório: ${out}\n`);

function num(name: string, fallback: number): number {
  const raw = env[name];
  if (raw === undefined || raw === '') return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value) || value < 0) fail(`${name} precisa ser um número.`);
  return value;
}

function required(name: string): number {
  if (!env[name]) fail(`${name} é obrigatório para o modelo de ponta (sem preço padrão).`);
  return num(name, 0);
}

function positiveInt(raw: string, name: string): number {
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1 || value > 50) fail(`${name} precisa ser de 1 a 50.`);
  return value;
}

function parseMix(raw: string): Record<string, number> {
  const out: Record<string, number> = {};
  for (const part of raw.split(',')) {
    const [key, value] = part.split('=');
    const n = Number(value);
    if (!key || !Number.isFinite(n) || n < 0) fail(`MISTURA inválida: "${part}".`);
    out[key.trim()] = n;
  }
  return out;
}

function fail(message: string): never {
  process.stderr.write(`${message}\n`);
  process.exit(1);
}
