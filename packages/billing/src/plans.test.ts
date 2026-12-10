import { EXTRA_INSTANCE_CENTS, PLANS, planOptions } from '@zapet/pricing';
import { describe, expect, it } from 'vitest';
import { MIN_CHARGE_CENTS } from './abacatepay/gateway.js';
import {
  decideNewInstance,
  includedInstances,
  instanceAllowance,
  MAX_EXTRAS_WITHOUT_REVIEW,
  monthlyTotalCents,
  type PlanState,
  proratedExtraCents,
  requiredExtras,
} from './plans.js';

const state = (over: Partial<PlanState> = {}): PlanState => ({
  plan: 'solo',
  extras: 0,
  extrasLimit: MAX_EXTRAS_WITHOUT_REVIEW,
  ...over,
});

describe('franquia (D-09), lida de @zapet/pricing', () => {
  it('franquia e preço de cada plano vêm da tabela, sem cópia', () => {
    for (const p of PLANS) {
      const s = state({ plan: p.id });
      expect(includedInstances(s)).toBe(p.included);
      expect(monthlyTotalCents(s)).toBe(p.monthlyCents);
    }
    expect([1, 3, 10]).toEqual(PLANS.map((p) => includedInstances(state({ plan: p.id }))));
  });

  it('extras somam na franquia e no total a R$ 39,90 (D-10)', () => {
    const s = state({ plan: 'builder', extras: 2 });
    expect(instanceAllowance(s)).toBe(5);
    expect(monthlyTotalCents(s)).toBe(9700 + 2 * EXTRA_INSTANCE_CENTS);
  });

  it('o total bate com as opções do recomendador de @zapet/pricing', () => {
    for (let n = 1; n <= 15; n++) {
      for (const o of planOptions(n)) {
        expect(monthlyTotalCents(state({ plan: o.plan, extras: o.extras }))).toBe(o.totalCents);
      }
    }
  });

  it('Agência segue o contrato (D-85)', () => {
    const s = state({ plan: 'agency', agency: { included: 60, monthlyCents: 132000 } });
    expect(instanceAllowance(s)).toBe(60);
    expect(monthlyTotalCents(s)).toBe(132000);
    expect(() => includedInstances(state({ plan: 'agency' }))).toThrow(RangeError);
    expect(() =>
      includedInstances(state({ plan: 'agency', agency: { included: 0, monthlyCents: 1 } })),
    ).toThrow(RangeError);
  });

  it('downgrade: o excedente vira extra (D-45); Constructor → Solo com 10 dá R$ 396,10', () => {
    const extras = requiredExtras({ plan: 'solo' }, 10);
    expect(extras).toBe(9);
    expect(monthlyTotalCents(state({ plan: 'solo', extras }))).toBe(39610);
    expect(requiredExtras({ plan: 'constructor' }, 4)).toBe(0);
  });
});

describe('nova instância: franquia, extra e teto (D-86)', () => {
  it('dentro da franquia, cria sem cobrar', () => {
    expect(
      decideNewInstance(state({ plan: 'builder' }), { liveInstances: 2, pendingExtras: 0 }),
    ).toEqual({ kind: 'included', allowance: 3 });
  });

  it('acima da franquia, exige extra pago antes de liberar', () => {
    expect(decideNewInstance(state(), { liveInstances: 1, pendingExtras: 0 })).toEqual({
      kind: 'extra_required',
      allowance: 1,
      extraCents: EXTRA_INSTANCE_CENTS,
    });
  });

  it('extra já pago abre a vaga', () => {
    expect(
      decideNewInstance(state({ extras: 1 }), { liveInstances: 1, pendingExtras: 0 }).kind,
    ).toBe('included');
  });

  it('teto de 5 extras sem análise', () => {
    expect(MAX_EXTRAS_WITHOUT_REVIEW).toBe(5);
    expect(
      decideNewInstance(state({ extras: 4 }), { liveInstances: 5, pendingExtras: 0 }).kind,
    ).toBe('extra_required');
    expect(decideNewInstance(state({ extras: 5 }), { liveInstances: 6, pendingExtras: 0 })).toEqual(
      {
        kind: 'extras_limit_reached',
        allowance: 6,
        limit: 5,
      },
    );
  });

  it('extras pendentes ocupam lugar no teto', () => {
    expect(
      decideNewInstance(state({ extras: 3 }), { liveInstances: 4, pendingExtras: 2 }).kind,
    ).toBe('extras_limit_reached');
    expect(
      decideNewInstance(state({ extras: 3 }), { liveInstances: 4, pendingExtras: 1 }).kind,
    ).toBe('extra_required');
  });

  it('teto aumentado após análise libera mais extras', () => {
    expect(
      decideNewInstance(state({ extras: 5, extrasLimit: 8 }), {
        liveInstances: 6,
        pendingExtras: 0,
      }).kind,
    ).toBe('extra_required');
  });

  it('extras vindos de downgrade valem acima do teto, mas não deixam comprar outro', () => {
    const s = state({ extras: 9 });
    expect(decideNewInstance(s, { liveInstances: 9, pendingExtras: 0 }).kind).toBe('included');
    expect(decideNewInstance(s, { liveInstances: 10, pendingExtras: 0 }).kind).toBe(
      'extras_limit_reached',
    );
  });

  it('Agência acima do contrato vai para vendas', () => {
    const s = state({ plan: 'agency', agency: { included: 50, monthlyCents: 110000 } });
    expect(decideNewInstance(s, { liveInstances: 50, pendingExtras: 0 }).kind).toBe(
      'contact_sales',
    );
  });

  it.each([
    [{ extras: -1 }, { liveInstances: 0, pendingExtras: 0 }],
    [{ extrasLimit: 1.5 }, { liveInstances: 0, pendingExtras: 0 }],
    [{}, { liveInstances: -1, pendingExtras: 0 }],
    [{}, { liveInstances: 0, pendingExtras: Number.NaN }],
  ])('rejeita contagem inválida (%o, %o)', (over, usage) => {
    expect(() => decideNewInstance(state(over), usage)).toThrow(RangeError);
  });
});

describe('pró-rata do extra (D-10)', () => {
  const start = new Date('2027-01-10T15:00:00Z');
  const end = new Date('2027-02-09T15:00:00Z'); // 30 dias

  it('no 1º dia, valor cheio', () => {
    expect(proratedExtraCents({ start, end, at: start })).toBe(EXTRA_INSTANCE_CENTS);
  });

  it('na metade, metade', () => {
    const at = new Date('2027-01-25T15:00:00Z');
    expect(proratedExtraCents({ start, end, at })).toBe(1995);
  });

  it('dia começado conta inteiro', () => {
    const at = new Date('2027-01-25T16:00:00Z'); // 14 dias e 23 h restantes
    expect(proratedExtraCents({ start, end, at })).toBe(1995);
  });

  it('no último dia, um dia, nunca abaixo de R$ 1,00', () => {
    const at = new Date('2027-02-09T14:00:00Z');
    expect(proratedExtraCents({ start, end, at })).toBe(133);
    const longo = { start, end: new Date('2027-05-10T15:00:00Z') };
    expect(proratedExtraCents({ ...longo, at: new Date('2027-05-10T14:59:00Z') })).toBe(
      MIN_CHARGE_CENTS,
    );
  });

  it('rejeita compra fora do ciclo ou ciclo inválido', () => {
    expect(() => proratedExtraCents({ start, end, at: end })).toThrow(RangeError);
    expect(() => proratedExtraCents({ start, end, at: new Date('2027-01-01T00:00:00Z') })).toThrow(
      RangeError,
    );
    expect(() => proratedExtraCents({ start: end, end: start, at: start })).toThrow(RangeError);
  });
});
