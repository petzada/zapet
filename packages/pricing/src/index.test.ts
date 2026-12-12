import { describe, expect, it } from 'vitest';
import {
  AGENCY_FROM,
  AI_CLIENTS,
  agencyUnitCents,
  agentsPerNumber,
  aiAllowance,
  aiUsage,
  extraNumberCents,
  FEATURE_LABELS,
  FRONTIER_MODEL_LABEL,
  formatBRL,
  formatCount,
  hasFeature,
  MAX_EXTRAS_WITHOUT_REVIEW,
  PLAN_FEATURES,
  PLANS,
  type PlanFeature,
  type PlanId,
  planOptions,
  planTotalCents,
  RETENTION_ADDONS,
  type Recommendation,
  recommendPlan,
  retentionAddonCents,
  unitCents,
  withTolerance,
} from './index.js';

// Negrito marcado com **.
const asMarkdown = (r: Recommendation) =>
  r.segments.map((s) => (s.strong ? `**${s.text}**` : s.text)).join('');

describe('escada de planos (D-133)', () => {
  it('API por número; Agentes 1/3/10 a R$ 97/197/497', () => {
    expect(PLANS.map((p) => [p.id, p.name, p.line, p.included, p.monthlyCents])).toEqual([
      ['api', 'API', 'api', 1, 3700],
      ['agents_1', 'Agentes 1', 'agents', 1, 9700],
      ['agents_3', 'Agentes 3', 'agents', 3, 19700],
      ['agents_10', 'Agentes 10', 'agents', 10, 49700],
    ]);
    expect(PLANS.filter((p) => p.perNumber).map((p) => p.id)).toEqual(['api']);
  });

  it('API em quantidade livre: R$ 37 vezes os números, sem franquia fixa', () => {
    for (const n of [1, 2, 7, 50, 300]) expect(planTotalCents('api', n)).toBe(n * 3700);
  });
});

describe('número extra pelo unitário do plano (D-134)', () => {
  it('unitário de cada degrau, igual ao de um número dentro do plano', () => {
    expect(PLANS.map((p) => [p.id, unitCents(p.id)])).toEqual([
      ['api', 3700],
      ['agents_1', 9700],
      ['agents_3', 6567],
      ['agents_10', 4970],
    ]);
    for (const p of PLANS) expect(extraNumberCents(p.id)).toBe(unitCents(p.id));
  });

  it('o total soma o plano e os extras pelo unitário', () => {
    expect(planTotalCents('agents_1', 2)).toBe(2 * 9700);
    expect(planTotalCents('agents_3', 3)).toBe(19700);
    expect(planTotalCents('agents_3', 5)).toBe(19700 + 2 * 6567);
    expect(planTotalCents('agents_10', 4)).toBe(49700);
    expect(planTotalCents('agents_10', 12)).toBe(49700 + 2 * 4970);
  });

  it('Agência: unitário pelo contrato', () => {
    expect(agencyUnitCents({ included: 60, monthlyCents: 300000 })).toBe(5000);
    expect(agencyUnitCents({ included: 3, monthlyCents: 100000 })).toBe(33333);
    expect(() => agencyUnitCents({ included: 0, monthlyCents: 1 })).toThrow(RangeError);
    expect(() => agencyUnitCents({ included: 1, monthlyCents: 0 })).toThrow(RangeError);
  });
});

describe('add-ons de retenção (D-140)', () => {
  it('7 dias de base; 30 dias por R$ 9,90 e 90 dias por R$ 19,90', () => {
    expect(retentionAddonCents(7)).toBe(0);
    expect(retentionAddonCents(30)).toBe(990);
    expect(retentionAddonCents(90)).toBe(1990);
    expect(RETENTION_ADDONS.map((a) => [a.days, a.name])).toEqual([
      [30, 'Histórico de 30 dias'],
      [90, 'Histórico de 90 dias'],
    ]);
  });

  it('rejeita retenção fora da tabela', () => {
    expect(() => retentionAddonCents(60 as never)).toThrow(RangeError);
  });
});

describe('franquia de IA (D-136)', () => {
  it('1.000 / 3.000 / 8.000 clientes atendidos; API sem agente; Agência por contrato', () => {
    expect(aiAllowance('agents_1')).toEqual({ included: 1000, hardLimit: 1200 });
    expect(aiAllowance('agents_3')).toEqual({ included: 3000, hardLimit: 3600 });
    expect(aiAllowance('agents_10')).toEqual({ included: 8000, hardLimit: 9600 });
    expect(aiAllowance('api')).toBeNull();
    expect(aiAllowance('agency')).toBeNull();
  });

  it('tolerância de 20%, arredondada para baixo', () => {
    expect(withTolerance(1000)).toBe(1200);
    expect(withTolerance(7)).toBe(8);
    expect(() => withTolerance(-1)).toThrow(RangeError);
  });

  it('estados: ok, aviso de 80%, tolerância depois de 100% e parada em 120%', () => {
    const a = aiAllowance('agents_1');
    if (!a) throw new Error('esperava franquia');
    const at = (served: number) => {
      const u = aiUsage(a, served);
      return [u.state, u.percent, u.canServeNewClient];
    };
    expect(at(0)).toEqual(['ok', 0, true]);
    expect(at(799)).toEqual(['ok', 79, true]);
    expect(at(800)).toEqual(['warning', 80, true]);
    expect(at(999)).toEqual(['warning', 99, true]);
    expect(at(1000)).toEqual(['tolerance', 100, true]);
    expect(at(1199)).toEqual(['tolerance', 119, true]);
    expect(at(1200)).toEqual(['stopped', 120, false]);
    expect(at(5000)).toEqual(['stopped', 500, false]);
    expect(() => aiUsage(a, -1)).toThrow(RangeError);
    expect(() => aiUsage(a, 1.5)).toThrow(RangeError);
  });

  it('franquia compartilhada: extras não aumentam (o recomendador mostra a do degrau)', () => {
    const r = recommendPlan(12, 'agents');
    if (r.kind !== 'self_serve') throw new Error('esperava autoatendimento');
    expect(r.aiClients).toBe(AI_CLIENTS.agents_10);
    expect(recommendPlan(3, 'api')).toMatchObject({ aiClients: null });
  });
});

describe('recursos por degrau (D-135)', () => {
  const table: Array<[PlanFeature, boolean[]]> = [
    ['api', [true, true, true, true, true]],
    ['agent', [false, true, true, true, true]],
    ['agent_integrations', [false, false, true, true, true]],
    ['multi_agent', [false, false, true, true, true]],
    ['branded_connect_link', [false, false, true, true, true]],
    ['team_members', [false, false, false, true, true]],
    ['white_label', [false, false, false, false, true]],
    ['frontier_model', [false, false, false, false, true]],
  ];
  const ids: PlanId[] = ['api', 'agents_1', 'agents_3', 'agents_10', 'agency'];

  it.each(table)('%s', (feature, expected) => {
    expect(ids.map((id) => hasFeature(id, feature))).toEqual(expected);
  });

  it('cada degrau tem tudo do anterior', () => {
    for (let i = 1; i < ids.length; i++) {
      const prev = PLAN_FEATURES[ids[i - 1] as PlanId];
      const cur = PLAN_FEATURES[ids[i] as PlanId];
      for (const f of prev) expect(cur).toContain(f);
    }
  });

  it('agentes por número: nenhum no API, 1 no Agentes 1, vários do Agentes 3 em diante', () => {
    expect(ids.map(agentsPerNumber)).toEqual([0, 1, null, null, null]);
  });

  it('o modelo do Agência só aparece como "modelo de ponta"', () => {
    expect(FEATURE_LABELS.frontier_model).toBe('Agente com modelo de ponta');
    expect(FRONTIER_MODEL_LABEL).toBe('modelo de ponta');
  });
});

describe('recommendPlan · linha API', () => {
  const casos: Array<[number, string]> = [
    [1, '**API: R$ 37/mês**, R$ 37 por número. Com agente de IA, o Agentes 1 sai R$ 97.'],
    [
      2,
      '**API: R$ 74/mês**, R$ 37 por número. Com agente de IA, o Agentes 1 + 1 extra sai R$ 194.',
    ],
    [3, '**API: R$ 111/mês**, R$ 37 por número. Com agente de IA, o Agentes 3 sai R$ 197.'],
    [
      12,
      '**API: R$ 444/mês**, R$ 37 por número. Com agente de IA, o Agentes 10 + 2 extras sai R$ 596,40.',
    ],
    [
      50,
      '**API: R$ 1.850/mês**, R$ 37 por número. Com agente de IA, fale com a gente sobre o Agência.',
    ],
  ];

  it.each(casos)('%i número(s)', (n, esperado) => {
    const r = recommendPlan(n, 'api');
    expect(asMarkdown(r)).toBe(esperado);
    expect(r.text).toBe(esperado.replaceAll('**', ''));
    expect(r).toMatchObject({ kind: 'self_serve', plan: 'api', extras: 0, line: 'api' });
  });

  it('sem linha, recomenda o API', () => {
    expect(recommendPlan(5).plan).toBe('api');
  });

  it('no API, o Agência não aparece: quantidade livre', () => {
    for (const n of [AGENCY_FROM, 300]) expect(recommendPlan(n, 'api').kind).toBe('self_serve');
  });
});

describe('recommendPlan · linha Agentes', () => {
  const casos: Array<[number, string]> = [
    [1, '**Agentes 1: R$ 97/mês**, R$ 97 por número.'],
    [
      2,
      '**Agentes 1 + 1 número extra: R$ 194/mês**, R$ 97 por número. Por R$ 3 a mais, o Agentes 3 vem com 3 números e 3.000 clientes atendidos.',
    ],
    [3, '**Agentes 3: R$ 197/mês**, R$ 65,67 por número.'],
    [
      4,
      '**Agentes 3 + 1 número extra: R$ 262,67/mês**, R$ 65,67 por número. Sai R$ 234,33 mais barato que o Agentes 10.',
    ],
    [
      7,
      '**Agentes 3 + 4 números extras: R$ 459,68/mês**, R$ 65,67 por número. Sai R$ 37,32 mais barato que o Agentes 10.',
    ],
    [
      8,
      '**Agentes 10: R$ 497/mês**, R$ 62,13 por número. O Agentes 3 com extras daria R$ 525,35; aqui sobram 2 vagas.',
    ],
    [10, '**Agentes 10: R$ 497/mês**, R$ 49,70 por número.'],
    [
      12,
      '**Agentes 10 + 2 números extras: R$ 596,40/mês**, R$ 49,70 por número. Acima de 10, vale conversar sobre o Agência.',
    ],
    [
      15,
      '**Agentes 10 + 5 números extras: R$ 745,50/mês**, R$ 49,70 por número. Acima de 10, vale conversar sobre o Agência.',
    ],
    [
      16,
      'Com **16+ números**, o plano é o **Agência**, com modelo de ponta e preço combinado por volume. Fale com a gente pelo chat.',
    ],
  ];

  it.each(casos)('%i número(s)', (n, esperado) => {
    const r = recommendPlan(n, 'agents');
    expect(asMarkdown(r)).toBe(esperado);
    expect(r.text).toBe(esperado.replaceAll('**', ''));
  });

  it('plano e extras de cada caso', () => {
    const resumo = [1, 2, 3, 4, 7, 8, 10, 12, 15, 16, 50].map((n) => {
      const r = recommendPlan(n, 'agents');
      return [n, r.plan, r.kind === 'self_serve' ? r.extras : null];
    });
    expect(resumo).toEqual([
      [1, 'agents_1', 0],
      [2, 'agents_1', 1],
      [3, 'agents_3', 0],
      [4, 'agents_3', 1],
      [7, 'agents_3', 4],
      [8, 'agents_10', 0],
      [10, 'agents_10', 0],
      [12, 'agents_10', 2],
      [15, 'agents_10', 5],
      [16, 'agency', null],
      [50, 'agency', null],
    ]);
  });

  it('9 números: singular em "sobra 1 vaga"', () => {
    expect(recommendPlan(9, 'agents').text).toContain('aqui sobra 1 vaga.');
  });

  it('nunca recomenda mais de 5 extras sem análise (D-86): acima disso, o Agência', () => {
    expect(AGENCY_FROM).toBe(16);
    for (let n = 1; n <= 500; n++) {
      const r = recommendPlan(n, 'agents');
      if (r.kind === 'self_serve') {
        expect(r.extras).toBeLessThanOrEqual(MAX_EXTRAS_WITHOUT_REVIEW);
        expect(n).toBeLessThan(AGENCY_FROM);
      } else {
        expect(n).toBeGreaterThanOrEqual(AGENCY_FROM);
      }
    }
  });

  it('Agência a partir de 16, sem preço nenhum no texto (D-85)', () => {
    for (const n of [AGENCY_FROM, 49, 60, 500]) {
      const r = recommendPlan(n, 'agents');
      expect(r.kind).toBe('agency');
      expect(r.text).not.toMatch(/R\$/);
      expect(r.text).toContain('16+ números');
      expect(r.text).toContain('modelo de ponta');
      if (r.kind === 'agency') expect(r.cta).toBe('Falar com a gente');
    }
  });

  it('o recomendado é sempre o mais barato da linha no total do mês, de 1 a 15', () => {
    for (let n = 1; n < AGENCY_FROM; n++) {
      const r = recommendPlan(n, 'agents');
      if (r.kind !== 'self_serve') throw new Error('esperava autoatendimento');
      const totais = PLANS.filter((p) => p.line === 'agents').map((p) => planTotalCents(p.id, n));
      expect(r.totalCents).toBe(Math.min(...totais));
      expect(r.options[0]?.plan).toBe(r.plan);
      expect(r.options.every((o) => o.plan !== 'api')).toBe(true);
    }
  });

  it('viradas: Agentes 3 a partir de 3, Agentes 10 a partir de 8', () => {
    expect(recommendPlan(2, 'agents').plan).toBe('agents_1');
    expect(recommendPlan(3, 'agents').plan).toBe('agents_3');
    expect(recommendPlan(7, 'agents').plan).toBe('agents_3');
    expect(recommendPlan(8, 'agents').plan).toBe('agents_10');
  });
});

describe('validação', () => {
  it.each([0, -1, 1.5, Number.NaN])('rejeita quantidade inválida (%s)', (n) => {
    expect(() => recommendPlan(n)).toThrow(RangeError);
    expect(() => recommendPlan(n, 'agents')).toThrow(RangeError);
    expect(() => planOptions(n)).toThrow(RangeError);
    expect(() => planTotalCents('api', n)).toThrow(RangeError);
  });
});

describe('formatBRL e formatCount', () => {
  it.each([
    [3700, 'R$ 37'],
    [6567, 'R$ 65,67'],
    [3233, 'R$ 32,33'],
    [5, 'R$ 0,05'],
    [180310, 'R$ 1.803,10'],
    [123456789, 'R$ 1.234.567,89'],
  ])('%i centavos → %s', (c, s) => {
    expect(formatBRL(c)).toBe(s);
  });

  it('rejeita centavos não inteiros', () => {
    expect(() => formatBRL(1.5)).toThrow(RangeError);
  });

  it('milhar nos contadores', () => {
    expect(formatCount(8000)).toBe('8.000');
    expect(formatCount(999)).toBe('999');
  });
});
