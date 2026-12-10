import { describe, expect, it } from 'vitest';
import {
  AGENCY_FROM,
  EXTRA_INSTANCE_CENTS,
  formatBRL,
  PLANS,
  planOptions,
  type Recommendation,
  recommendPlan,
} from './index.js';

// Textos do quadro S4 de design/telas/site.html (negrito marcado com **).
const asMarkdown = (r: Recommendation) =>
  r.segments.map((s) => (s.strong ? `**${s.text}**` : s.text)).join('');

describe('tabela de planos (D-09, D-10)', () => {
  it('Solo, Builder e Constructor com franquia e preço da D-09', () => {
    expect(PLANS.map((p) => [p.name, p.included, p.monthlyCents])).toEqual([
      ['Solo', 1, 3700],
      ['Builder', 3, 9700],
      ['Constructor', 10, 24700],
    ]);
  });

  it('extra a R$ 39,90, mais caro que o unitário de qualquer plano', () => {
    expect(EXTRA_INSTANCE_CENTS).toBe(3990);
    for (const p of PLANS)
      expect(EXTRA_INSTANCE_CENTS).toBeGreaterThan(p.monthlyCents / p.included);
  });
});

describe('recommendPlan · textos do quadro S4', () => {
  const casos: Array<[number, string]> = [
    [1, '**Solo: R$ 37/mês**, R$ 37 por número.'],
    [
      2,
      '**Solo + 1 número extra: R$ 76,90/mês**, R$ 38,45 por número. O Builder custa R$ 97 e já vem com 3.',
    ],
    [3, '**Builder: R$ 97/mês**, R$ 32,33 por número.'],
    [
      4,
      '**Builder + 1 número extra: R$ 136,90/mês**, R$ 34,23 por número. Sai R$ 110,10 mais barato que o Constructor.',
    ],
    [
      7,
      '**Constructor: R$ 247/mês**, R$ 35,29 por número. O Builder com extras daria R$ 256,60; aqui sobram 3 vagas.',
    ],
    [10, '**Constructor: R$ 247/mês**, R$ 24,70 por número.'],
    [
      12,
      '**Constructor + 2 números extras: R$ 326,80/mês**, R$ 27,23 por número. Acima de 10, vale conversar sobre o Agência.',
    ],
    [
      50,
      'Com **50+ números**, o plano é o **Agência**, com preço combinado por volume. Fale com a gente pelo chat.',
    ],
  ];

  it.each(casos)('%i número(s)', (n, esperado) => {
    const r = recommendPlan(n);
    expect(asMarkdown(r)).toBe(esperado);
    expect(r.text).toBe(esperado.replaceAll('**', ''));
  });

  it('plano e extras de cada caso', () => {
    const resumo = [1, 2, 3, 4, 7, 10, 12, 50].map((n) => {
      const r = recommendPlan(n);
      return [n, r.plan, r.kind === 'self_serve' ? r.extras : null];
    });
    expect(resumo).toEqual([
      [1, 'solo', 0],
      [2, 'solo', 1],
      [3, 'builder', 0],
      [4, 'builder', 1],
      [7, 'constructor', 0],
      [10, 'constructor', 0],
      [12, 'constructor', 2],
      [50, 'agency', null],
    ]);
  });
});

describe('recommendPlan · regras', () => {
  it('Agência a partir de 50, sem preço nenhum no texto (D-85)', () => {
    for (const n of [AGENCY_FROM, 60, 500]) {
      const r = recommendPlan(n);
      expect(r.kind).toBe('agency');
      expect(r.text).not.toMatch(/R\$/);
      expect(r.text).toContain('50+ números');
      if (r.kind === 'agency') expect(r.cta).toBe('Falar com a gente');
    }
  });

  it('49 ainda é Constructor com extras, com milhar no preço', () => {
    const r = recommendPlan(49);
    expect(r.plan).toBe('constructor');
    expect(r.text).toBe(
      'Constructor + 39 números extras: R$ 1.803,10/mês, R$ 36,80 por número. Acima de 10, vale conversar sobre o Agência.',
    );
  });

  it('9 números: singular em "sobra 1 vaga"', () => {
    expect(recommendPlan(9).text).toContain('aqui sobra 1 vaga.');
  });

  it('o recomendado é sempre o mais barato no total do mês, de 1 a 49', () => {
    for (let n = 1; n < AGENCY_FROM; n++) {
      const r = recommendPlan(n);
      if (r.kind !== 'self_serve') throw new Error('esperava autoatendimento');
      const totais = PLANS.map(
        (p) => p.monthlyCents + Math.max(0, n - p.included) * EXTRA_INSTANCE_CENTS,
      );
      expect(r.totalCents).toBe(Math.min(...totais));
      expect(r.options[0]?.plan).toBe(r.plan);
    }
  });

  it('viradas: Builder a partir de 3, Constructor a partir de 7', () => {
    expect(recommendPlan(2).plan).toBe('solo');
    expect(recommendPlan(3).plan).toBe('builder');
    expect(recommendPlan(6).plan).toBe('builder');
    expect(recommendPlan(7).plan).toBe('constructor');
  });

  it.each([0, -1, 1.5, Number.NaN])('rejeita quantidade inválida (%s)', (n) => {
    expect(() => recommendPlan(n)).toThrow(RangeError);
    expect(() => planOptions(n)).toThrow(RangeError);
  });
});

describe('formatBRL', () => {
  it.each([
    [3700, 'R$ 37'],
    [7690, 'R$ 76,90'],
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
});
