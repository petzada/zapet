import { describe, expect, it } from 'vitest';
import { clampNumbers, recommendedBadge } from './Pricing.tsx';

// A conta do recomendador é testada no @zapet/pricing; aqui só o que é da tela.
describe('contador e selo da seção de preços', () => {
  it('fica entre 1 e 16 (Agência a partir daí, D-86)', () => {
    expect(clampNumbers(0)).toBe(1);
    expect(clampNumbers(-3)).toBe(1);
    expect(clampNumbers(51)).toBe(16);
    expect(clampNumbers(Number.NaN)).toBe(1);
  });

  it('selo do plano em destaque', () => {
    expect(recommendedBadge(0)).toBe('Recomendado para você');
    expect(recommendedBadge(1)).toBe('Recomendado + 1 extra');
    expect(recommendedBadge(2)).toBe('Recomendado + 2 extras');
  });
});
