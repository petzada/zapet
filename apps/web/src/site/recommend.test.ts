import { describe, expect, it } from 'vitest';
import { brl, clampNumbers, recommend, recommendedBadge } from './recommend.ts';

const text = (n: number): string => {
  const r = recommend(n);
  return `${r.headline}${r.detail}`;
};

describe('recomendador de plano (quadros 06 e S4 de site.html)', () => {
  it('1 número: Solo', () => {
    expect(recommend(1)).toMatchObject({ plan: 'solo', extras: 0 });
    expect(text(1)).toBe('Solo: R$ 37/mês, R$ 37 por número.');
  });

  it('2 números: Solo + 1 extra ainda sai mais barato que o Builder', () => {
    expect(recommend(2)).toMatchObject({ plan: 'solo', extras: 1 });
    expect(text(2)).toBe(
      'Solo + 1 número extra: R$ 76,90/mês, R$ 38,45 por número. O Builder custa R$ 97 e já vem com 3.',
    );
  });

  it('3 números: Builder', () => {
    expect(recommend(3)).toMatchObject({ plan: 'builder', extras: 0 });
    expect(text(3)).toBe('Builder: R$ 97/mês, R$ 32,33 por número.');
  });

  it('4 números: Builder + 1 extra, R$ 110,10 a menos que o Constructor', () => {
    expect(recommend(4)).toMatchObject({ plan: 'builder', extras: 1 });
    expect(text(4)).toBe(
      'Builder + 1 número extra: R$ 136,90/mês, R$ 34,23 por número. Sai R$ 110,10 mais barato que o Constructor.',
    );
  });

  it('7 números: a virada para o Constructor', () => {
    expect(recommend(6).plan).toBe('builder');
    expect(recommend(7)).toMatchObject({ plan: 'constructor', extras: 0 });
    expect(text(7)).toBe(
      'Constructor: R$ 247/mês, R$ 35,29 por número. O Builder com extras daria R$ 256,60; aqui sobram 3 vagas.',
    );
  });

  it('10 números: Constructor cheio', () => {
    expect(text(10)).toBe('Constructor: R$ 247/mês, R$ 24,70 por número.');
  });

  it('12 números: Constructor + extras e o convite para o Agência', () => {
    expect(recommend(12)).toMatchObject({ plan: 'constructor', extras: 2 });
    expect(text(12)).toBe(
      'Constructor + 2 números extras: R$ 326,80/mês, R$ 27,23 por número. Acima de 10, vale conversar sobre o Agência.',
    );
  });

  it('50 ou mais: Agência, sem nenhum preço (D-85)', () => {
    const r = recommend(50);
    expect(r).toMatchObject({ plan: 'agencia', extras: 0 });
    expect(text(50)).not.toMatch(/R\$/);
    expect(recommend(500).plan).toBe('agencia');
  });

  it('fica entre 1 e 50', () => {
    expect(clampNumbers(0)).toBe(1);
    expect(clampNumbers(-3)).toBe(1);
    expect(clampNumbers(51)).toBe(50);
    expect(clampNumbers(Number.NaN)).toBe(1);
  });

  it('selo do plano em destaque', () => {
    expect(recommendedBadge(0)).toBe('Recomendado para você');
    expect(recommendedBadge(1)).toBe('Recomendado + 1 extra');
    expect(recommendedBadge(2)).toBe('Recomendado + 2 extras');
  });

  it('dinheiro em pt-BR', () => {
    expect(brl(3700)).toBe('R$ 37');
    expect(brl(3990)).toBe('R$ 39,90');
    expect(brl(180310)).toBe('R$ 1.803,10');
  });
});
