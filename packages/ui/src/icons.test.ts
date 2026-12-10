import { describe, expect, it } from 'vitest';
import { iconNames, iconSprite, iconSvg, iconSymbol, isIconName } from './icons.ts';

describe('ícones (Lucide)', () => {
  it('monta o símbolo com o id usado nos quadros e a grade 24 do Lucide', () => {
    expect(iconSymbol('check')).toBe(
      '<symbol id="i-check" viewBox="0 0 24 24"><path d="M20 6 9 17l-5-5"/></symbol>',
    );
  });

  it('o sprite traz todos os ícones, uma vez cada', () => {
    const sprite = iconSprite();
    for (const name of iconNames) {
      expect(sprite.split(`id="i-${name}"`)).toHaveLength(2);
    }
  });

  it('o sprite não fixa cor nem traço: quem manda é svg.ic', () => {
    expect(iconSprite()).not.toMatch(/stroke|fill="(?!currentColor)/);
  });

  it('ícone avulso é decorativo por padrão e ganha nome quando recebe label', () => {
    expect(iconSvg('copy')).toContain('class="ic" viewBox="0 0 24 24" aria-hidden="true"');
    expect(iconSvg('copy', { label: 'Copiar "key"' })).toContain(
      'role="img" aria-label="Copiar &quot;key&quot;"',
    );
  });

  it('reconhece só os nomes do conjunto', () => {
    expect(isIconName('hook')).toBe(true);
    expect(isIconName('whatsapp')).toBe(false);
    expect(isIconName('toString')).toBe(false);
  });
});
