import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { MOBILE_MAX_WIDTH, MOBILE_QUERY, responsiveShell } from './responsive-shell.ts';

const require = createRequire(import.meta.url);
const shellCss = readFileSync(require.resolve('@zapet/ui/shell.css'), 'utf8');
const siteCss = readFileSync(
  fileURLToPath(new URL('../src/site/site.css', import.meta.url)),
  'utf8',
);

describe('responsiveShell', () => {
  it('troca o quadro do celular por uma largura de tela', () => {
    const out = responsiveShell('.sph .bento { grid-template-columns: 1fr; }');
    expect(out).toBe(`@media ${MOBILE_QUERY} { .site .bento { grid-template-columns: 1fr; } }`);
  });

  it('não mexe nas regras do desktop, nos comentários nem nas regras com @', () => {
    const css = [
      '/* celular .sph { } */',
      '.bento { display: grid; }',
      '@keyframes spin { to { transform: rotate(360deg); } }',
    ].join('\n');
    expect(responsiveShell(css)).toBe(css);
  });

  it('do quadro do aparelho só leva o texto: a moldura fica na prancha', () => {
    const out = responsiveShell(
      '.sph { width: 375px; border-radius: 28px; font-size: var(--text-body); line-height: var(--leading-body); }',
    );
    expect(out).toContain(
      '.site { font-size: var(--text-body); line-height: var(--leading-body) }',
    );
    expect(out).not.toContain('375px');
    expect(out).not.toContain('border-radius');
    expect(responsiveShell('.sph.site { border-radius: 28px; }')).toBe('');
  });

  it('separa uma lista de seletores que mistura desktop e celular', () => {
    const out = responsiveShell('.a, .sph .b { color: red; }');
    expect(out).toBe(`.a { color: red; } @media ${MOBILE_QUERY} { .site .b { color: red; } }`);
  });

  it('mantém a ordem das regras do desenho', () => {
    const out = responsiveShell('.sph .x { top: 0; }\n.site .x { left: 0; }');
    expect(out.indexOf('top: 0')).toBeLessThan(out.indexOf('left: 0'));
  });
});

describe('shell.css do @zapet/ui', () => {
  const out = responsiveShell(shellCss);

  it('não sobra nenhum quadro de celular depois da troca', () => {
    expect(shellCss).toMatch(/\.sph\b/);
    expect(out).not.toMatch(/\.sph\b/);
  });

  it('as peças do celular dos quadros 05 e 07 viram regras de tela pequena', () => {
    for (const piece of ['.site .bento', '.site .shero h1', '.site .swho', '.site .plans']) {
      expect(out).toMatch(new RegExp(`@media [^{]+\\{[^@]*${piece.replaceAll('.', '\\.')} \\{`));
    }
  });

  it('continua com as chaves no lugar', () => {
    const count = (text: string, char: string): number => text.split(char).length - 1;
    expect(count(out, '{')).toBe(count(out, '}'));
  });
});

describe('site.css', () => {
  it('usa o mesmo corte de celular do build', () => {
    expect(siteCss).toContain(`@media (max-width: ${MOBILE_MAX_WIDTH}px)`);
    expect(siteCss).toContain(`@media (min-width: ${MOBILE_MAX_WIDTH + 1}px)`);
  });

  it('só usa tokens: nenhuma cor solta', () => {
    const code = siteCss.replace(/\/\*[\s\S]*?\*\//g, '');
    expect(code).not.toMatch(/#[0-9a-f]{3,8}\b/i);
    expect(code).not.toMatch(/\b(rgb|rgba|hsl|hsla|oklch)\(/i);
  });

  it('só usa tokens: nenhuma medida solta além do anel de foco e das linhas de 1px do kit', () => {
    const code = siteCss
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/@media \((max|min)-width: \d+px\)/g, '');
    const loose = [...code.matchAll(/\b\d*\.?\d+(px|rem|em)\b/g)].map((match) => match[0]);
    expect(loose.filter((value) => value !== '1px' && value !== '2px')).toEqual([]);
  });
});
