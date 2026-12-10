import { describe, expect, it } from 'vitest';
import {
  isThemeChoice,
  resolveTheme,
  THEME_STORAGE_KEY,
  type ThemeChoice,
  themeInitScript,
} from './theme.ts';

// Roda o script do <head> com um navegador de mentira e devolve o data-theme gravado.
function runInitScript(saved: string | null | 'blocked', systemPrefersDark: boolean): string {
  const attrs = new Map<string, string>();
  const localStorage = {
    getItem(key: string): string | null {
      if (saved === 'blocked') throw new Error('storage bloqueado');
      return key === THEME_STORAGE_KEY ? saved : null;
    },
  };
  const matchMedia = (query: string) => ({
    matches: query === '(prefers-color-scheme: dark)' && systemPrefersDark,
  });
  const document = {
    documentElement: { setAttribute: (name: string, value: string) => attrs.set(name, value) },
  };
  new Function('localStorage', 'matchMedia', 'document', themeInitScript)(
    localStorage,
    matchMedia,
    document,
  );
  return attrs.get('data-theme') ?? '';
}

describe('resolveTheme', () => {
  it('segue o sistema quando a escolha é "Sistema"', () => {
    expect(resolveTheme('system', true)).toBe('dark');
    expect(resolveTheme('system', false)).toBe('light');
  });

  it('respeita a escolha explícita, seja qual for o sistema', () => {
    expect(resolveTheme('dark', false)).toBe('dark');
    expect(resolveTheme('light', true)).toBe('light');
  });
});

describe('isThemeChoice', () => {
  it('aceita só claro, escuro e sistema', () => {
    expect(['light', 'dark', 'system'].every(isThemeChoice)).toBe(true);
    expect([null, '', 'auto', 'DARK'].some(isThemeChoice)).toBe(false);
  });
});

describe('themeInitScript (tema sem piscar)', () => {
  const choices: ThemeChoice[] = ['light', 'dark', 'system'];

  it('grava o mesmo tema que resolveTheme, para toda escolha e todo sistema', () => {
    for (const choice of choices) {
      for (const prefersDark of [true, false]) {
        expect(runInitScript(choice, prefersDark)).toBe(resolveTheme(choice, prefersDark));
      }
    }
  });

  it('sem nada salvo, segue o sistema', () => {
    expect(runInitScript(null, true)).toBe('dark');
    expect(runInitScript(null, false)).toBe('light');
  });

  it('valor estranho ou storage bloqueado caem no sistema, sem quebrar a página', () => {
    expect(runInitScript('roxo', true)).toBe('dark');
    expect(runInitScript('blocked', false)).toBe('light');
    expect(runInitScript('blocked', true)).toBe('dark');
  });

  it('cabe inline no <head>: uma linha, sem fechar a tag script', () => {
    expect(themeInitScript).not.toContain('\n');
    expect(themeInitScript).not.toContain('</');
  });
});
