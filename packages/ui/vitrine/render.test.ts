import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { themeInitScript } from '../src/theme.ts';
import { renderVitrine } from './render.ts';

const guide = readFileSync(
  new URL('../../../design/guide-components.html', import.meta.url),
  'utf8',
).replaceAll('\r\n', '\n');
const vitrine = renderVitrine(guide);

const headings = (html: string): string[] =>
  [...html.matchAll(/<h2>([^<]+)<\/h2>/g)].map((m) => m[1] ?? '');

// Tira do HTML o que o pacote troca de propósito; o que sobra tem de ser igual ao desenho.
const neutral = (html: string): string =>
  html
    .replace(/<symbol id="i-[\s\S]*?<\/symbol>/g, '<symbol/>')
    .replace(/<script>[\s\S]*?<\/script>\n/g, '')
    .replace(/<!-- Gerado [^\n]*\n/, '')
    .replace(/ (onclick="[^"]*"|data-theme-toggle)/, '')
    .replaceAll('href="css/', 'href="')
    .replace(/(mascote\/[a-z]+)\.(png|webp)/g, '$1');

describe('vitrine', () => {
  it('traz todos os quadros do guia, na mesma ordem', () => {
    expect(headings(guide).length).toBeGreaterThan(30);
    expect(headings(vitrine)).toEqual(headings(guide));
  });

  it('fora ícones, mascote, folhas de estilo e tema, a marcação é a do desenho', () => {
    expect(neutral(vitrine)).toBe(neutral(guide));
  });

  it('usa as folhas de estilo do pacote', () => {
    expect(vitrine).toContain('<link rel="stylesheet" href="css/tokens.css">');
    expect(vitrine).toContain('<link rel="stylesheet" href="css/components.css">');
  });

  it('aplica o tema antes das folhas de estilo, sem piscar', () => {
    const script = vitrine.indexOf(`<script>${themeInitScript}</script>`);
    expect(script).toBeGreaterThan(-1);
    expect(script).toBeLessThan(vitrine.indexOf('<link rel="stylesheet"'));
  });

  it('troca os ícones do guia pelos do Lucide, mantendo os ids', () => {
    const ids = (html: string): string[] =>
      [...html.matchAll(/<symbol id="(i-[a-z0-9-]+)"/g)].map((m) => m[1] ?? '');
    expect(ids(vitrine)).toEqual(ids(guide));
    expect(vitrine).toContain(
      '<symbol id="i-check" viewBox="0 0 24 24"><path d="M20 6 9 17l-5-5"/>',
    );
    expect(vitrine).not.toContain('M5 12.5 10 17l9-10');
  });

  it('serve o mascote em WebP', () => {
    expect(vitrine).not.toMatch(/mascote\/[a-z]+\.png/);
    expect(vitrine.match(/mascote\/[a-z]+\.webp/g)?.length).toBe(
      guide.match(/mascote\/[a-z]+\.png/g)?.length,
    );
  });

  it('o botão de tema do guia passa a salvar a escolha, sem onclick inline', () => {
    expect(vitrine).not.toContain('onclick=');
    expect(vitrine).toContain('<button class="btn sec sm" data-theme-toggle>');
  });

  it('derruba o build quando o guia usa algo que o pacote não tem', () => {
    expect(() => renderVitrine(guide.replace('id="i-check"', 'id="i-whatsapp"'))).toThrow(
      /i-whatsapp/,
    );
    expect(() =>
      renderVitrine(guide.replace('mascote/dormindo.png', 'mascote/latindo.png')),
    ).toThrow(/latindo/);
    expect(() => renderVitrine(guide.replace('href="tokens.css"', 'href="outro.css"'))).toThrow(
      /O guia mudou/,
    );
  });
});
