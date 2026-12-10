// Cloudflare Turnstile invisível (D-101). A sitekey é pública e vem de `VITE_TURNSTILE_SITE_KEY`;
// o segredo fica só no Worker da API, que confere o token no siteverify.
// O desafio só aparece quando a verificação desconfia; no resto do tempo ninguém vê nada.

/**
 * Sitekey pública de teste da Cloudflare (sempre passa, invisível). Só para dev e testes:
 * https://developers.cloudflare.com/turnstile/troubleshooting/testing/
 */
export const TURNSTILE_TEST_SITE_KEY = '1x00000000000000000000BB';

const SCRIPT_URL = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';

export interface Turnstile {
  /** Um token novo a cada pedido (cada token vale uma conferência só). */
  token(): Promise<string>;
}

interface TurnstileGlobal {
  render(
    container: HTMLElement,
    options: {
      sitekey: string;
      appearance?: 'always' | 'execute' | 'interaction-only';
      callback: (token: string) => void;
      'error-callback': () => void;
      'timeout-callback'?: () => void;
    },
  ): string;
  remove(widgetId: string): void;
}

const current = (): TurnstileGlobal | undefined =>
  (globalThis as { turnstile?: TurnstileGlobal }).turnstile;

let loading: Promise<TurnstileGlobal> | null = null;

function loadScript(): Promise<TurnstileGlobal> {
  loading ??= new Promise<TurnstileGlobal>((resolve, reject) => {
    const existing = current();
    if (existing) {
      resolve(existing);
      return;
    }
    const script = document.createElement('script');
    script.src = SCRIPT_URL;
    script.async = true;
    script.onload = () => {
      const loaded = current();
      if (loaded) resolve(loaded);
      else reject(new Error('O Turnstile carregou sem expor a API.'));
    };
    script.onerror = () => {
      loading = null;
      script.remove();
      reject(new Error('Não deu para carregar o Turnstile.'));
    };
    document.head.append(script);
  });
  return loading;
}

/** Turnstile de verdade: carrega o script na 1ª vez e monta um widget por pedido. */
export function createTurnstile(siteKey: string): Turnstile {
  return {
    async token() {
      const api = await loadScript();
      const container = document.createElement('div');
      container.className = 'turnstile-slot';
      document.body.append(container);
      return new Promise<string>((resolve, reject) => {
        let widgetId = '';
        const done = (finish: () => void) => {
          if (widgetId) api.remove(widgetId);
          container.remove();
          finish();
        };
        widgetId = api.render(container, {
          sitekey: siteKey,
          appearance: 'interaction-only',
          callback: (token) => done(() => resolve(token)),
          'error-callback': () => done(() => reject(new Error('O Turnstile recusou o pedido.'))),
          'timeout-callback': () => done(() => reject(new Error('O Turnstile demorou demais.'))),
        });
      });
    },
  };
}
