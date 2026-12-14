// Bancada de custo do agente (F8-10, D-136): roda conversas sintéticas contra o modelo real, com
// o mesmo pedido da execução (`buildRequest`, `toolDefinitions`, `runModelLoop`), sem WhatsApp,
// sem banco e sem conteúdo de cliente. Mede tokens (entrada, saída, leitura e escrita de cache)
// por resposta, por conversa e no total.
//
// Rota interna `POST /_debug/agent-bench` (app.ts), atrás do `DEBUG_TOKEN`. Para não virar porta
// de gasto: quem chama só escolhe cenários fixos (nenhum texto livre chega ao modelo), o corpo é
// pequeno e cada requisição tem teto duro de chamadas ao modelo (`BENCH_MAX_CALLS`).
//
// Repositório público (D-133): o id do modelo de ponta nunca sai na resposta nem em log.
import type Anthropic from '@anthropic-ai/sdk';
import { ApiError } from '../../errors.js';
import type { RateLimitPolicy } from '../../ratelimit/bucket.js';
import type { AgentModel, ModelRequest } from '../runtime/model.js';
import { buildRequest, type HistoryMessage } from '../runtime/prompt.js';
import { emptyTokens, runModelLoop, type TokenCount } from '../runtime/run.js';
import type { ToolOutcome } from '../tools/registry.js';
import { toolDefinitions, untrusted } from '../tools/registry.js';
import { SCENARIO_IDS, SCENARIOS, type ScenarioId, syntheticKnowledge } from './scenarios.js';

/** Chamadas ao modelo por requisição, somando todos os cenários (inclui idas e voltas de ferramenta). */
export const BENCH_MAX_CALLS = 40;
/**
 * Teto por janela, somando todas as requisições (um balde global no DO `RATE_LIMIT`): até 30
 * requisições de uma vez (uma rodada padrão do script tem 25) e reposição de 30 por hora. Com o
 * teto de chamadas, são no máximo 1.200 chamadas ao modelo por hora, mesmo com o token vazado.
 */
export const BENCH_WINDOW_POLICY: RateLimitPolicy = { rate: 30 / 3600, burst: 30 };
/** Nome do balde global da bancada. */
export const BENCH_WINDOW_BUCKET = 'ratelimit:debug:agent-bench';
/** Tamanho máximo do corpo da requisição. */
export const BENCH_MAX_BODY_BYTES = 1024;

export type BenchTier = 'standard' | 'premium';

export interface BenchInput {
  readonly scenarios: readonly ScenarioId[];
  readonly tier: BenchTier;
}

export type ConversationOutcome =
  | 'ok'
  | 'handoff'
  | 'refused'
  | 'truncated'
  | 'budget_exhausted'
  | 'model_error';

export interface BenchTokens {
  readonly calls: number;
  readonly input_tokens: number;
  readonly output_tokens: number;
  readonly cache_read_tokens: number;
  readonly cache_write_tokens: number;
}

export interface BenchConversation extends BenchTokens {
  readonly scenario: ScenarioId;
  readonly turns_planned: number;
  readonly turns_done: number;
  readonly outcome: ConversationOutcome;
  /** Nome do erro da API (sem mensagem), só em `model_error`. */
  readonly error?: string;
  readonly tool_uses: Readonly<Record<string, number>>;
  /** Tokens de cada resposta do agente (uma execução por mensagem do contato). */
  readonly per_turn: readonly BenchTokens[];
}

export interface BenchResult {
  readonly tier: BenchTier;
  /** Id do modelo da linha Agentes (público no `wrangler.jsonc`); `null` no modelo de ponta. */
  readonly model: string | null;
  readonly max_calls: number;
  readonly conversations: readonly BenchConversation[];
  readonly totals: BenchTokens;
}

/** Corpo da requisição, conferido. Sem corpo: todos os cenários, modelo da linha Agentes. */
export function parseBenchInput(raw: string): BenchInput {
  if (new TextEncoder().encode(raw).length > BENCH_MAX_BODY_BYTES) {
    invalid(`O corpo passa de ${BENCH_MAX_BODY_BYTES} bytes.`);
  }
  let body: unknown = {};
  if (raw.trim() !== '') {
    try {
      body = JSON.parse(raw);
    } catch {
      invalid('O corpo precisa ser JSON.');
    }
  }
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    invalid('O corpo precisa ser um objeto JSON.');
  }
  const fields = body as Record<string, unknown>;
  for (const key of Object.keys(fields)) {
    if (key !== 'scenarios' && key !== 'tier') {
      invalid(`O campo \`${key.slice(0, 40)}\` não existe.`, 'Mande só `scenarios` e `tier`.');
    }
  }
  let scenarios: ScenarioId[] = [...SCENARIO_IDS];
  if (fields.scenarios !== undefined) {
    const list = fields.scenarios;
    if (!Array.isArray(list) || list.length === 0 || list.length > SCENARIO_IDS.length) {
      invalid(`\`scenarios\` precisa ser uma lista de 1 a ${SCENARIO_IDS.length} cenários.`);
    }
    const seen = new Set<ScenarioId>();
    for (const item of list) {
      if (typeof item !== 'string' || !(SCENARIO_IDS as readonly string[]).includes(item)) {
        invalid('Cenário desconhecido.', `Use: ${SCENARIO_IDS.join(', ')}.`);
      }
      if (seen.has(item as ScenarioId)) invalid('Cenário repetido em `scenarios`.');
      seen.add(item as ScenarioId);
    }
    scenarios = [...seen];
  }
  let tier: BenchTier = 'standard';
  if (fields.tier !== undefined) {
    if (fields.tier !== 'standard' && fields.tier !== 'premium') {
      invalid('`tier` precisa ser `standard` ou `premium`.');
    }
    tier = fields.tier;
  }
  const turns = scenarios.reduce((sum, id) => sum + SCENARIOS[id].turns.length, 0);
  if (turns > BENCH_MAX_CALLS) {
    invalid(
      `Os cenários somam ${turns} respostas; o teto é ${BENCH_MAX_CALLS} chamadas por requisição.`,
      'Mande menos cenários por requisição.',
    );
  }
  return { scenarios, tier };
}

class BudgetExhausted extends Error {}

/** Modelo com teto duro de chamadas: passou do teto, lança antes de chamar a API. */
class BudgetedModel implements AgentModel {
  calls = 0;
  readonly #inner: AgentModel;
  readonly #max: number;
  constructor(inner: AgentModel, max: number) {
    this.#inner = inner;
    this.#max = max;
  }
  complete(request: ModelRequest): Promise<Anthropic.Message> {
    if (this.calls >= this.#max) return Promise.reject(new BudgetExhausted());
    this.calls += 1;
    return this.#inner.complete(request);
  }
}

/** Ferramentas simuladas: a base devolve trechos sintéticos; o resto só confirma. */
class SimulatedTools {
  readonly uses: Record<string, number> = {};
  async run(block: Anthropic.ToolUseBlock): Promise<ToolOutcome> {
    this.uses[block.name] = (this.uses[block.name] ?? 0) + 1;
    const input = (block.input ?? {}) as Record<string, unknown>;
    const result = (content: string, isError = false): Anthropic.ToolResultBlockParam => ({
      type: 'tool_result',
      tool_use_id: block.id,
      content,
      ...(isError && { is_error: true }),
    });
    switch (block.name) {
      case 'search_knowledge': {
        const query = typeof input.query === 'string' ? input.query : '';
        const body = syntheticKnowledge(query)
          .map((h) => `[${h.title}]\n${h.content}`)
          .join('\n\n---\n\n');
        return { result: result(untrusted('base_de_conhecimento', body)), handoff: false };
      }
      case 'handoff':
        return {
          result: result('Pronto: uma pessoa da equipe vai continuar esta conversa.'),
          handoff: true,
        };
      case 'save_lead':
        return { result: result('Dados salvos para a equipe.'), handoff: false };
      default:
        return { result: result('Ferramenta não disponível.', true), handoff: false };
    }
  }
}

/** Roda os cenários em sequência, com o teto de chamadas somado entre eles. */
export async function runBench(
  model: AgentModel,
  modelId: string,
  input: BenchInput,
  maxCalls = BENCH_MAX_CALLS,
): Promise<BenchResult> {
  const budgeted = new BudgetedModel(model, maxCalls);
  const conversations: BenchConversation[] = [];
  for (const id of input.scenarios) {
    conversations.push(await runScenario(budgeted, modelId, id));
  }
  return {
    tier: input.tier,
    model: input.tier === 'standard' ? modelId : null,
    max_calls: maxCalls,
    conversations,
    totals: sum(conversations),
  };
}

async function runScenario(
  model: BudgetedModel,
  modelId: string,
  id: ScenarioId,
): Promise<BenchConversation> {
  const scenario = SCENARIOS[id];
  const tools = new SimulatedTools();
  const definitions = toolDefinitions(scenario.tools, {
    customerApi: null,
    calendar: null,
    labels: [],
  });
  const history: HistoryMessage[] = [];
  const perTurn: BenchTokens[] = [];
  let outcome: ConversationOutcome = 'ok';
  let error: string | undefined;
  for (const text of scenario.turns) {
    // Como na execução: a Inbox guarda só o texto (as ferramentas não voltam no histórico).
    history.push({ fromMe: false, type: 'text', content: { text } });
    const request = buildRequest({
      model: modelId,
      instructions: scenario.instructions,
      tools: definitions,
      history,
      trigger: null,
    });
    const tokens = emptyTokens();
    try {
      const loop = await runModelLoop(model, request, tools, tokens);
      perTurn.push(toBench(tokens));
      if (loop.refused) outcome = 'refused';
      else if (loop.truncated) outcome = 'truncated';
      else if (loop.handoff) outcome = 'handoff';
      if (outcome !== 'ok') break;
      if (loop.text === '') {
        outcome = 'refused';
        break;
      }
      history.push({ fromMe: true, type: 'text', content: { text: loop.text } });
    } catch (caught) {
      if (tokens.calls > 0) perTurn.push(toBench(tokens));
      if (caught instanceof BudgetExhausted) {
        outcome = 'budget_exhausted';
      } else {
        outcome = 'model_error';
        error = errorName(caught);
      }
      break;
    }
  }
  return {
    scenario: id,
    turns_planned: scenario.turns.length,
    turns_done: perTurn.length,
    outcome,
    ...(error !== undefined && { error }),
    tool_uses: { ...tools.uses },
    per_turn: perTurn,
    ...sum(perTurn),
  };
}

function toBench(tokens: TokenCount): BenchTokens {
  return {
    calls: tokens.calls,
    input_tokens: tokens.input,
    output_tokens: tokens.output,
    cache_read_tokens: tokens.cacheRead,
    cache_write_tokens: tokens.cacheWrite,
  };
}

function sum(items: readonly BenchTokens[]): BenchTokens {
  const out = {
    calls: 0,
    input_tokens: 0,
    output_tokens: 0,
    cache_read_tokens: 0,
    cache_write_tokens: 0,
  };
  for (const t of items) {
    out.calls += t.calls;
    out.input_tokens += t.input_tokens;
    out.output_tokens += t.output_tokens;
    out.cache_read_tokens += t.cache_read_tokens;
    out.cache_write_tokens += t.cache_write_tokens;
  }
  return out;
}

/** Nome e status do erro, sem a mensagem (pode ecoar o pedido). */
function errorName(error: unknown): string {
  if (error instanceof Error) {
    const status = (error as { status?: unknown }).status;
    return typeof status === 'number' ? `${error.name} ${status}` : error.name;
  }
  return typeof error;
}

function invalid(detail: string, hint?: string): never {
  throw new ApiError('invalid_request', { detail, ...(hint !== undefined && { hint }) });
}
