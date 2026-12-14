import type Anthropic from '@anthropic-ai/sdk';
import { PROBLEM_CONTENT_TYPE } from '@zapet/contracts';
import { aiAllowance, planTotalCents } from '@zapet/pricing';
import { describe, expect, it } from 'vitest';
import { createApp } from '../../app.js';
import type { Env } from '../../env.js';
import type { AgentModel, ModelRequest } from '../runtime/model.js';
import {
  BENCH_MAX_BODY_BYTES,
  BENCH_MAX_CALLS,
  BENCH_WINDOW_BUCKET,
  BENCH_WINDOW_POLICY,
  type BenchResult,
  runBench,
} from './bench.js';
import { DEFAULT_PLANS, renderReport, stat } from './report.js';
import { SCENARIOS } from './scenarios.js';

const DEBUG_TOKEN = 'token-de-teste';
const STANDARD = 'modelo-da-linha-agentes';
const PREMIUM = 'segredo-do-modelo-de-ponta';
const ENV: Env = { DEBUG_TOKEN, AGENT_MODEL: STANDARD, AGENT_PREMIUM_MODEL: PREMIUM };

/** Modelo falso: responde texto (ou chama a base quando ela está na oferta e ainda não veio). */
class FakeModel implements AgentModel {
  readonly requests: ModelRequest[] = [];
  async complete(request: ModelRequest): Promise<Anthropic.Message> {
    this.requests.push(request);
    const offersKb = request.tools?.some((t) => 'name' in t && t.name === 'search_knowledge');
    const last = request.messages.at(-1);
    const afterTool = Array.isArray(last?.content);
    const content: Anthropic.ContentBlock[] =
      offersKb && !afterTool
        ? [
            {
              type: 'tool_use',
              id: `toolu_${this.requests.length}`,
              name: 'search_knowledge',
              input: { query: 'preço check-up' },
            } as Anthropic.ToolUseBlock,
          ]
        : [{ type: 'text', text: 'Claro! Posso ajudar.', citations: null } as Anthropic.TextBlock];
    return {
      id: 'msg_fake',
      type: 'message',
      role: 'assistant',
      model: request.model,
      content,
      stop_reason: content[0]?.type === 'tool_use' ? 'tool_use' : 'end_turn',
      stop_sequence: null,
      usage: {
        input_tokens: 100,
        output_tokens: 20,
        cache_read_input_tokens: 50,
        cache_creation_input_tokens: 10,
      },
    } as unknown as Anthropic.Message;
  }
}

function setup(env: Env = ENV) {
  const model = new FakeModel();
  const app = createApp({
    reporter: { bindRequest: () => {}, capture: () => {} },
    logger: () => {},
    agentBench: { model: () => model },
  });
  const bench = (body?: unknown, token: string | null = DEBUG_TOKEN) =>
    app.request(
      '/_debug/agent-bench',
      {
        method: 'POST',
        headers: {
          ...(token !== null && { Authorization: `Bearer ${token}` }),
          'Content-Type': 'application/json',
        },
        ...(body !== undefined && { body: typeof body === 'string' ? body : JSON.stringify(body) }),
      },
      env,
    );
  return { app, model, bench };
}

describe('POST /_debug/agent-bench (F8-10)', () => {
  it('sem DEBUG_TOKEN, sem token ou com token errado: 404 igual ao de rota inexistente', async () => {
    const off = setup({ AGENT_MODEL: STANDARD });
    const responses = [
      await off.bench({}, DEBUG_TOKEN),
      await setup().bench({}, null),
      await setup().bench({}, 'outro'),
    ];
    const missing = await setup().app.request('/_debug/nao-existe', { method: 'POST' }, ENV);
    for (const response of [...responses, missing]) {
      expect(response.status).toBe(404);
      expect(response.headers.get('Content-Type')).toBe(PROBLEM_CONTENT_TYPE);
      const body = (await response.json()) as { code: string; title: string };
      expect(body.code).toBe('not_found');
    }
    expect(off.model.requests).toHaveLength(0);
  });

  it('com o token: roda o cenário com o pedido da execução e devolve os tokens', async () => {
    const { model, bench } = setup();
    const response = await bench({ scenarios: ['media'] });
    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    const result = (await response.json()) as BenchResult;
    const turns = SCENARIOS.media.turns.length;
    expect(result).toMatchObject({ tier: 'standard', model: STANDARD, max_calls: BENCH_MAX_CALLS });
    expect(result.conversations).toHaveLength(1);
    const [c] = result.conversations;
    expect(c).toMatchObject({
      scenario: 'media',
      turns_planned: turns,
      turns_done: turns,
      outcome: 'ok',
      calls: turns,
      input_tokens: 100 * turns,
      output_tokens: 20 * turns,
      cache_read_tokens: 50 * turns,
      cache_write_tokens: 10 * turns,
    });
    expect(c?.per_turn).toHaveLength(turns);
    expect(result.totals.calls).toBe(turns);
    // Mesmo pedido da execução: modelo, teto de saída, cache nas instruções, histórico crescendo.
    const first = model.requests[0];
    expect(first?.model).toBe(STANDARD);
    expect(first?.max_tokens).toBe(2048);
    expect(JSON.stringify(first?.system)).toContain('ephemeral');
    expect(model.requests.at(-1)?.messages).toHaveLength(2 * turns - 1);
  });

  it('base grande: o agente consulta a base sintética e a ida e volta conta como chamada', async () => {
    const { model, bench } = setup();
    const result = (await (await bench({ scenarios: ['base_grande'] })).json()) as BenchResult;
    const turns = SCENARIOS.base_grande.turns.length;
    const [c] = result.conversations;
    expect(c?.tool_uses).toEqual({ search_knowledge: turns });
    expect(c?.calls).toBe(2 * turns);
    const toolResult = JSON.stringify(model.requests[1]?.messages.at(-1));
    expect(toolResult).toContain('base_de_conhecimento');
  });

  it('sem corpo roda todos os cenários, dentro do teto de 40 chamadas', async () => {
    const { model, bench } = setup();
    const result = (await (await bench()).json()) as BenchResult;
    expect(result.conversations.map((c) => c.scenario)).toEqual(Object.keys(SCENARIOS));
    expect(model.requests.length).toBeLessThanOrEqual(BENCH_MAX_CALLS);
    expect(result.totals.calls).toBe(model.requests.length);
  });

  it('teto duro: ao chegar no limite, para sem chamar o modelo e marca o que ficou', async () => {
    const model = new FakeModel();
    const result = await runBench(
      model,
      STANDARD,
      { scenarios: ['media', 'longa', 'curta'], tier: 'standard' },
      7,
    );
    expect(model.requests).toHaveLength(7);
    expect(result.totals.calls).toBe(7);
    expect(result.conversations.map((c) => c.outcome)).toEqual([
      'ok',
      'budget_exhausted',
      'budget_exhausted',
    ]);
    expect(result.conversations[1]?.turns_done).toBe(2);
    expect(result.conversations[2]?.calls).toBe(0);
  });

  it('modelo de ponta: usa AGENT_PREMIUM_MODEL e nunca devolve o id', async () => {
    const { model, bench } = setup();
    const response = await bench({ scenarios: ['curta'], tier: 'premium' });
    const text = await response.text();
    expect(response.status).toBe(200);
    expect(model.requests[0]?.model).toBe(PREMIUM);
    expect(text).not.toContain(PREMIUM);
    expect(JSON.parse(text)).toMatchObject({ tier: 'premium', model: null });
  });

  it('sem o modelo de ponta configurado: 400 sem chamar o modelo', async () => {
    const { model, bench } = setup({ DEBUG_TOKEN, AGENT_MODEL: STANDARD });
    const response = await bench({ scenarios: ['curta'], tier: 'premium' });
    expect(response.status).toBe(400);
    expect(model.requests).toHaveLength(0);
  });

  it('sem ANTHROPIC_API_KEY: 400 com texto claro, sem stack nem id de modelo', async () => {
    const app = createApp({
      reporter: { bindRequest: () => {}, capture: () => {} },
      logger: () => {},
    });
    const response = await app.request(
      '/_debug/agent-bench',
      { method: 'POST', headers: { Authorization: `Bearer ${DEBUG_TOKEN}` } },
      ENV,
    );
    const text = await response.text();
    expect(response.status).toBe(400);
    expect(JSON.parse(text)).toMatchObject({ code: 'invalid_request' });
    expect(text).toContain('chave da Anthropic');
    expect(text).not.toMatch(/at \w+ \(|\.ts:\d+/);
    expect(text).not.toContain(PREMIUM);
  });

  it('teto por janela: balde global; recusado ou DO fora do ar, 429 sem chamar o modelo', async () => {
    const model = new FakeModel();
    const calls: { name: string; policy: unknown }[] = [];
    let mode: 'allow' | 'deny' | 'throw' = 'allow';
    const app = createApp({
      reporter: { bindRequest: () => {}, capture: () => {} },
      logger: () => {},
      agentBench: {
        model: () => model,
        rateLimit: {
          consume: async (name, policy) => {
            calls.push({ name, policy });
            if (mode === 'throw') throw new Error('DO fora do ar');
            const allowed = mode === 'allow';
            return {
              allowed,
              limit: 30,
              remaining: 0,
              reset: 120,
              ...(!allowed && { retryAfter: 120 }),
            };
          },
        },
      },
    });
    const post = () =>
      app.request(
        '/_debug/agent-bench',
        {
          method: 'POST',
          headers: { Authorization: `Bearer ${DEBUG_TOKEN}` },
          body: JSON.stringify({ scenarios: ['curta'] }),
        },
        ENV,
      );
    expect((await post()).status).toBe(200);
    expect(calls[0]).toEqual({ name: BENCH_WINDOW_BUCKET, policy: BENCH_WINDOW_POLICY });
    const before = model.requests.length;
    for (const m of ['deny', 'throw'] as const) {
      mode = m;
      const response = await post();
      expect(response.status).toBe(429);
      expect(response.headers.get('Retry-After')).not.toBeNull();
      expect(((await response.json()) as { code: string }).code).toBe('rate_limited');
    }
    expect(model.requests).toHaveLength(before);
  });

  it('limites do corpo: tamanho, campos, cenários desconhecidos ou repetidos', async () => {
    const { model, bench } = setup();
    const bad = [
      'x'.repeat(BENCH_MAX_BODY_BYTES + 1),
      '{não é json',
      [],
      { prompt: 'texto livre' },
      { scenarios: ['curta', 'curta'] },
      { scenarios: ['outro'] },
      { scenarios: [] },
      { tier: 'outro' },
    ];
    for (const body of bad) {
      const response = await bench(body);
      expect(response.status, JSON.stringify(body).slice(0, 60)).toBe(400);
      expect(((await response.json()) as { code: string }).code).toBe('invalid_request');
    }
    expect(model.requests).toHaveLength(0);
  });
});

describe('relatório da bancada (F8-10)', () => {
  it('os planos do relatório batem com @zapet/pricing', () => {
    for (const plan of DEFAULT_PLANS) {
      const id = plan.id as 'agents_1' | 'agents_3' | 'agents_10';
      expect(plan.priceBrl * 100).toBe(planTotalCents(id, 1));
      expect(aiAllowance(id)).toEqual({ included: plan.included, hardLimit: plan.hardLimit });
    }
  });

  it('percentis e custo por cliente em R$', () => {
    expect(stat([5, 1, 3, 2, 4])).toEqual({ mean: 3, p50: 3, p90: 5, max: 5 });
    const conversation = {
      scenario: 'curta' as const,
      turns_planned: 2,
      turns_done: 2,
      outcome: 'ok' as const,
      tool_uses: {},
      per_turn: [],
      calls: 2,
      input_tokens: 1_000_000,
      output_tokens: 0,
      cache_read_tokens: 0,
      cache_write_tokens: 0,
    };
    const result: BenchResult = {
      tier: 'premium',
      model: null,
      max_calls: 40,
      conversations: [conversation],
      totals: conversation,
    };
    const md = renderReport([result], {
      tier: 'premium',
      prices: { input: 1, output: 1, cacheRead: 1, cacheWrite: 1 },
      fx: 5,
      fxDate: 'hoje',
      mix: { curta: 1 },
      conversationsPerClient: 1,
      targetShare: 0.25,
      plans: DEFAULT_PLANS,
      generatedAt: '2026-12-14',
    });
    // 1 milhão de tokens a US$ 1 = US$ 1 = R$ 5 por cliente.
    expect(md).toContain('R$ 5,0000');
    expect(md).toContain('modelo de ponta');
    expect(md).toContain('| curta | 1 |');
  });
});
