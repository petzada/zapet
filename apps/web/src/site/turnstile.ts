// Cloudflare Turnstile invisível no formulário da lista (D-101). O script só carrega quando a
// pessoa envia (não pesa na primeira pintura), o token é pedido na hora e vale uma vez: depois
// de cada envio o widget é zerado. Quando a API diz que desconfiou (`challenge_required`), o
// formulário mostra o espaço do desafio e pede um token novo.

const SCRIPT_URL = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
/** Sem token neste tempo (script bloqueado, rede caída): o envio cai em "não salvou". */
export const TURNSTILE_TIMEOUT_MS = 20_000;
/** Prazo para responder o desafio quando ele aparece (antes de cair em "não salvou"). */
export const INTERACTIVE_TIMEOUT_MS = 120_000;

interface TurnstileApi {
  render(container: HTMLElement, options: Record<string, unknown>): string;
  execute(widgetId: string): void;
  reset(widgetId: string): void;
}

declare global {
  interface Window {
    turnstile?: TurnstileApi;
  }
}

let loading: Promise<TurnstileApi> | null = null;

function loadScript(): Promise<TurnstileApi> {
  if (window.turnstile) return Promise.resolve(window.turnstile);
  if (loading) return loading;
  loading = new Promise<TurnstileApi>((resolve, reject) => {
    const script = document.createElement('script');
    script.src = SCRIPT_URL;
    script.async = true;
    script.defer = true;
    script.onload = () =>
      window.turnstile ? resolve(window.turnstile) : reject(new Error('turnstile'));
    script.onerror = () => {
      loading = null;
      script.remove();
      reject(new Error('turnstile'));
    };
    document.head.appendChild(script);
  });
  return loading;
}

/** Fonte de tokens: cada chamada devolve um token novo (ou `null` se não conseguiu). */
export type TokenSource = () => Promise<string | null>;

/**
 * Widget num container da página. Renderiza na primeira chamada; nas seguintes, zera e executa
 * de novo (o token anterior já foi gasto).
 */
export function turnstileTokenSource(
  container: () => HTMLElement | null,
  siteKey: string,
  timeoutMs = TURNSTILE_TIMEOUT_MS,
): TokenSource {
  let widgetId: string | null = null;
  let pending: ((token: string | null) => void) | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const settle = (token: string | null) => {
    clearTimeout(timer);
    const done = pending;
    pending = null;
    done?.(token);
  };
  // Sem token no prazo: o pedido em andamento cai em `null` ("não salvou").
  const deadline = (ms: number) => {
    clearTimeout(timer);
    timer = setTimeout(() => settle(null), ms);
  };

  return async () => {
    const element = container();
    if (!element || !siteKey) return null;
    let api: TurnstileApi;
    try {
      api = await loadScript();
    } catch {
      return null;
    }
    return new Promise<string | null>((resolve) => {
      settle(null);
      pending = resolve;
      deadline(timeoutMs);
      try {
        if (widgetId === null) {
          widgetId = api.render(element, {
            sitekey: siteKey,
            execution: 'execute',
            appearance: 'interaction-only',
            language: 'pt-br',
            callback: (token: string) => settle(token),
            // A Cloudflare pediu interação (o desafio apareceu no lugar do widget): a pessoa
            // precisa de tempo para responder, então o prazo recomeça daqui, mais longo.
            'before-interactive-callback': () => {
              if (pending) deadline(INTERACTIVE_TIMEOUT_MS);
            },
            'error-callback': () => settle(null),
            'expired-callback': () => settle(null),
            'timeout-callback': () => settle(null),
          });
        } else {
          api.reset(widgetId);
        }
        api.execute(widgetId);
      } catch {
        settle(null);
      }
    });
  };
}
