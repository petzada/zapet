import { PLANS, planOptions, planTotalCents, unitCents } from '@zapet/pricing';
import { describe, expect, it } from 'vitest';
import { MIN_CHARGE_CENTS } from './abacatepay/gateway.js';
import {
  decideNewInstance,
  extraUnitCents,
  includedInstances,
  instanceAllowance,
  MAX_EXTRAS_WITHOUT_REVIEW,
  monthlyTotalCents,
  type PlanState,
  proratedExtraCents,
  requiredExtras,
  retentionMonthlyCents,
} from './plans.js';

const state = (over: Partial<PlanState> = {}): PlanState => ({
  plan: 'api',
  quantity: 1,
  extras: 0,
  extrasLimit: MAX_EXTRAS_WITHOUT_REVIEW,
  ...over,
});

const agents = (plan: 'agents_1' | 'agents_3' | 'agents_10', over: Partial<PlanState> = {}) =>
  state({ plan, quantity: null, ...over });

describe('franquia e preço (D-133), lidos de @zapet/pricing', () => {
  it('Agentes: franquia e preço de cada degrau vêm da tabela, sem cópia', () => {
    for (const p of PLANS.filter((x) => x.line === 'agents')) {
      const s = state({ plan: p.id, quantity: null });
      expect(includedInstances(s)).toBe(p.included);
      expect(monthlyTotalCents(s)).toBe(p.monthlyCents);
    }
  });

  it('API: a franquia é a quantidade contratada, a R$ 37 cada', () => {
    expect(includedInstances(state({ quantity: 7 }))).toBe(7);
    expect(monthlyTotalCents(state({ quantity: 7 }))).toBe(7 * 3700);
    expect(() => includedInstances(state({ quantity: null }))).toThrow(RangeError);
    expect(() => includedInstances(state({ quantity: 0 }))).toThrow(RangeError);
  });

  it('o total bate com as opções do recomendador nas duas linhas', () => {
    for (let n = 1; n <= 15; n++) {
      for (const o of planOptions(n, 'agents')) {
        expect(monthlyTotalCents(agents(o.plan as 'agents_1', { extras: o.extras }))).toBe(
          o.totalCents,
        );
      }
      expect(monthlyTotalCents(state({ quantity: n }))).toBe(planTotalCents('api', n));
    }
  });

  it('Agência segue o contrato (D-85)', () => {
    const s = state({ plan: 'agency', agency: { included: 60, monthlyCents: 132000 } });
    expect(instanceAllowance(s)).toBe(60);
    expect(monthlyTotalCents(s)).toBe(132000);
    expect(extraUnitCents(s)).toBe(2200);
    expect(() => includedInstances(state({ plan: 'agency' }))).toThrow(RangeError);
    expect(() =>
      includedInstances(state({ plan: 'agency', agency: { included: 0, monthlyCents: 1 } })),
    ).toThrow(RangeError);
  });
});

describe('número extra pelo unitário do plano (D-134)', () => {
  it('cada plano cobra o extra pelo próprio unitário', () => {
    expect(extraUnitCents(state())).toBe(3700);
    expect(extraUnitCents(agents('agents_1'))).toBe(9700);
    expect(extraUnitCents(agents('agents_3'))).toBe(6567);
    expect(extraUnitCents(agents('agents_10'))).toBe(4970);
    for (const p of PLANS) expect(extraUnitCents(state({ plan: p.id }))).toBe(unitCents(p.id));
  });

  it('extras somam na franquia e no total pelo unitário', () => {
    const s = agents('agents_3', { extras: 2 });
    expect(instanceAllowance(s)).toBe(5);
    expect(monthlyTotalCents(s)).toBe(19700 + 2 * 6567);
    const api = state({ quantity: 3, extras: 2 });
    expect(instanceAllowance(api)).toBe(5);
    expect(monthlyTotalCents(api)).toBe(5 * 3700);
  });

  it('downgrade: o excedente vira extra pelo unitário do plano novo (D-45)', () => {
    const extras = requiredExtras(agents('agents_1'), 4);
    expect(extras).toBe(3);
    expect(monthlyTotalCents(agents('agents_1', { extras }))).toBe(4 * 9700);
    expect(requiredExtras(agents('agents_10'), 4)).toBe(0);
    // Agentes → API (D-137): mesma quantidade, sem extra.
    expect(requiredExtras(state({ quantity: 10 }), 10)).toBe(0);
  });
});

describe('add-on de retenção (D-140)', () => {
  it('7 dias de base sem custo; 30 dias + R$ 9,90; 90 dias + R$ 19,90', () => {
    expect(retentionMonthlyCents({})).toBe(0);
    expect(retentionMonthlyCents({ retentionDays: 7 })).toBe(0);
    expect(retentionMonthlyCents({ retentionDays: 30 })).toBe(990);
    expect(retentionMonthlyCents({ retentionDays: 90 })).toBe(1990);
  });

  it('um preço só para todos os números do plano', () => {
    expect(monthlyTotalCents(state({ quantity: 1, retentionDays: 30 }))).toBe(3700 + 990);
    expect(monthlyTotalCents(state({ quantity: 20, retentionDays: 30 }))).toBe(20 * 3700 + 990);
    expect(monthlyTotalCents(agents('agents_10', { extras: 2, retentionDays: 90 }))).toBe(
      49700 + 2 * 4970 + 1990,
    );
  });

  it('rejeita retenção fora da tabela', () => {
    expect(() => monthlyTotalCents(state({ retentionDays: 14 as never }))).toThrow(RangeError);
  });
});

describe('nova instância: franquia, extra e teto (D-86)', () => {
  it('dentro da franquia, cria sem cobrar', () => {
    expect(decideNewInstance(agents('agents_3'), { liveInstances: 2, pendingExtras: 0 })).toEqual({
      kind: 'included',
      allowance: 3,
    });
  });

  it('acima da franquia, exige extra pelo unitário do plano, pago antes de liberar', () => {
    expect(decideNewInstance(state(), { liveInstances: 1, pendingExtras: 0 })).toEqual({
      kind: 'extra_required',
      allowance: 1,
      extraCents: 3700,
      planName: 'API',
    });
    expect(decideNewInstance(agents('agents_3'), { liveInstances: 3, pendingExtras: 0 })).toEqual({
      kind: 'extra_required',
      allowance: 3,
      extraCents: 6567,
      planName: 'Agentes 3',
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

describe('pró-rata do extra pelo unitário (D-134)', () => {
  const start = new Date('2027-01-10T15:00:00Z');
  const end = new Date('2027-02-09T15:00:00Z'); // 30 dias
  const api = { unitCents: 3700, start, end };

  it('no 1º dia, valor cheio', () => {
    expect(proratedExtraCents({ ...api, at: start })).toBe(3700);
    expect(proratedExtraCents({ ...api, unitCents: 6567, at: start })).toBe(6567);
  });

  it('na metade, metade', () => {
    const at = new Date('2027-01-25T15:00:00Z');
    expect(proratedExtraCents({ ...api, at })).toBe(1850);
    expect(proratedExtraCents({ ...api, unitCents: 6567, at })).toBe(3284);
  });

  it('dia começado conta inteiro', () => {
    const at = new Date('2027-01-25T16:00:00Z'); // 14 dias e 23 h restantes
    expect(proratedExtraCents({ ...api, at })).toBe(1850);
  });

  it('no último dia, um dia, nunca abaixo de R$ 1,00', () => {
    const at = new Date('2027-02-09T14:00:00Z');
    expect(proratedExtraCents({ ...api, at })).toBe(123);
    const longo = { ...api, end: new Date('2027-05-10T15:00:00Z') };
    expect(proratedExtraCents({ ...longo, at: new Date('2027-05-10T14:59:00Z') })).toBe(
      MIN_CHARGE_CENTS,
    );
  });

  it('rejeita compra fora do ciclo, ciclo inválido ou unitário inválido', () => {
    expect(() => proratedExtraCents({ ...api, at: end })).toThrow(RangeError);
    expect(() => proratedExtraCents({ ...api, at: new Date('2027-01-01T00:00:00Z') })).toThrow(
      RangeError,
    );
    expect(() => proratedExtraCents({ ...api, start: end, end: start, at: start })).toThrow(
      RangeError,
    );
    expect(() => proratedExtraCents({ ...api, unitCents: 0, at: start })).toThrow(RangeError);
  });
});
