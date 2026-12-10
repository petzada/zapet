// Tema claro/escuro (DESIGN.md, "Tema escuro das telas principais").
// O claro mora em :root e o escuro em [data-theme="dark"] (tokens.css).
// Quem chega começa em "Sistema"; a escolha é aplicada antes da primeira pintura.

export type Theme = 'light' | 'dark';
export type ThemeChoice = Theme | 'system';

export const THEME_ATTRIBUTE = 'data-theme';
export const THEME_STORAGE_KEY = 'zapet-theme';
export const DEFAULT_THEME_CHOICE: ThemeChoice = 'system';

const DARK_QUERY = '(prefers-color-scheme: dark)';

export function isThemeChoice(value: unknown): value is ThemeChoice {
  return value === 'light' || value === 'dark' || value === 'system';
}

export function resolveTheme(choice: ThemeChoice, systemPrefersDark: boolean): Theme {
  if (choice === 'system') return systemPrefersDark ? 'dark' : 'light';
  return choice;
}

/**
 * Script para colocar inline no <head>, antes das folhas de estilo.
 * Lê a escolha salva e grava data-theme antes da primeira pintura, sem piscar.
 * Não depende de nada do pacote: é uma string para o HTML do servidor ou do prerender.
 */
export const themeInitScript = `(function(){var c;try{c=localStorage.getItem(${JSON.stringify(THEME_STORAGE_KEY)})}catch(e){}var d=c==='dark'||(c!=='light'&&matchMedia(${JSON.stringify(DARK_QUERY)}).matches);document.documentElement.setAttribute(${JSON.stringify(THEME_ATTRIBUTE)},d?'dark':'light')})()`;

function systemPrefersDark(): boolean {
  return globalThis.matchMedia?.(DARK_QUERY).matches ?? false;
}

/** Escolha salva neste navegador. Sem nada salvo (ou sem acesso ao storage), vale "Sistema". */
export function getThemeChoice(): ThemeChoice {
  try {
    const saved = globalThis.localStorage?.getItem(THEME_STORAGE_KEY);
    return isThemeChoice(saved) ? saved : DEFAULT_THEME_CHOICE;
  } catch {
    return DEFAULT_THEME_CHOICE;
  }
}

export function applyTheme(theme: Theme, root: Element = document.documentElement): void {
  root.setAttribute(THEME_ATTRIBUTE, theme);
}

/** Salva a escolha, aplica na página e devolve o tema que ficou valendo. */
export function setThemeChoice(choice: ThemeChoice): Theme {
  try {
    globalThis.localStorage?.setItem(THEME_STORAGE_KEY, choice);
  } catch {
    // Storage bloqueado: o tema vale só para esta página.
  }
  const theme = resolveTheme(choice, systemPrefersDark());
  applyTheme(theme);
  return theme;
}

/**
 * Acompanha a troca de tema do sistema enquanto a escolha for "Sistema".
 * Devolve a função que para de acompanhar.
 */
export function watchSystemTheme(onChange?: (theme: Theme) => void): () => void {
  const media = globalThis.matchMedia?.(DARK_QUERY);
  if (!media) return () => {};
  const listener = (event: MediaQueryListEvent): void => {
    if (getThemeChoice() !== 'system') return;
    const theme = resolveTheme('system', event.matches);
    applyTheme(theme);
    onChange?.(theme);
  };
  media.addEventListener('change', listener);
  return () => media.removeEventListener('change', listener);
}
