import { describe, expect, it } from 'vitest';
import { fromPublicId, toPublicId } from './ids.js';

describe('ids públicos (D-18)', () => {
  it('ida e volta, estável e com largura fixa', () => {
    for (const uuid of [
      crypto.randomUUID(),
      '00000000-0000-0000-0000-000000000000',
      'ffffffff-ffff-ffff-ffff-ffffffffffff',
    ]) {
      const id = toPublicId('proj', uuid);
      expect(id).toMatch(/^proj_[0-9A-Za-z]{22}$/);
      expect(toPublicId('proj', uuid)).toBe(id);
      expect(fromPublicId('proj', id)).toBe(uuid);
    }
  });

  it('maiúsculas no uuid geram o mesmo id', () => {
    const uuid = crypto.randomUUID();
    expect(toPublicId('inst', uuid.toUpperCase())).toBe(toPublicId('inst', uuid));
  });

  it('malformado, de outro recurso ou fora do intervalo vira null', () => {
    const uuid = crypto.randomUUID();
    const id = toPublicId('proj', uuid);
    expect(fromPublicId('inst', id)).toBeNull();
    expect(fromPublicId('proj', uuid)).toBeNull();
    expect(fromPublicId('proj', 'proj_x')).toBeNull();
    expect(fromPublicId('proj', `${id}0`)).toBeNull();
    expect(fromPublicId('proj', `proj_${'-'.repeat(22)}`)).toBeNull();
    expect(fromPublicId('proj', `proj_${'z'.repeat(22)}`)).toBeNull();
    expect(fromPublicId('proj', undefined)).toBeNull();
    expect(fromPublicId('proj', '')).toBeNull();
  });

  it('uuid inválido na saída é erro de programação', () => {
    expect(() => toPublicId('proj', 'nao-e-uuid')).toThrow();
  });
});
