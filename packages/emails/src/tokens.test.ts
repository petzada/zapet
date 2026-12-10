import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { dark, fixed, light } from './tokens.js';

const css = readFileSync(new URL('../../ui/css/tokens.css', import.meta.url), 'utf8');

function block(selector: string): string {
  const start = css.indexOf(`${selector} {`);
  expect(start, `bloco ${selector}`).toBeGreaterThan(-1);
  return css.slice(start, css.indexOf('\n}', start));
}

function value(source: string, token: string): string | undefined {
  const match = source.match(new RegExp(`--${token}:\\s*([^;]+);`));
  return match?.[1]?.trim();
}

describe('tokens dos e-mails × @zapet/ui/tokens.css', () => {
  const root = block(':root');
  const darkBlock = block('[data-theme="dark"]');

  it.each(Object.entries(light))('claro: %s', (token, expected) => {
    expect(value(root, token)).toBe(expected);
  });

  it.each(Object.entries(dark))('escuro: %s', (token, expected) => {
    expect(value(darkBlock, token)).toBe(expected);
  });

  it.each(Object.entries(fixed))('fixo: %s', (token, expected) => {
    expect(value(root, token)).toBe(expected);
  });
});
