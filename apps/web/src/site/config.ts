// Configuração do site num lugar só: domínio, base da API, Turnstile e Web Analytics. Nada de
// domínio solto no resto do código (o projeto troca de domínio na F1-07, #98).
//
// - Padrão: `SITE_DEFAULTS` abaixo. Todos os valores são públicos (vão no HTML).
// - Para trocar num build sem editar o arquivo (dev local, por exemplo):
//   `VITE_ZAPET_DOMAIN` (o mesmo nome da doc), `VITE_ZAPET_API_URL`,
//   `VITE_TURNSTILE_SITE_KEY` e `VITE_CF_WEB_ANALYTICS_TOKEN` (`off` desliga o Analytics).

export const SITE_DEFAULTS = {
  /** Domínio do site. A API fica em `api.<domínio>`. */
  domain: 'zapet.dev',
  /**
   * Sitekey pública do widget invisível do Turnstile (D-101). O widget aceita o domínio do site,
   * `app.` e `localhost`; o secret fica só na API.
   */
  turnstileSiteKey: '0x4AAAAAAGpsgKlIWyZomx6H',
  /** Token público do beacon do Cloudflare Web Analytics (D-104, sem cookie). Vazio desliga. */
  webAnalyticsToken: '306c2c8848094daf879d0199d9103e0d',
} as const;

export interface SiteConfig {
  /** Domínio raiz, sem protocolo. */
  readonly domain: string;
  /** Origem do site, ex.: `https://zapet.dev`. */
  readonly siteUrl: string;
  /** Base da API, ex.: `https://api.zapet.dev`. */
  readonly apiUrl: string;
  readonly turnstileSiteKey: string;
  /** `null`: Web Analytics desligado (sem token). */
  readonly webAnalyticsToken: string | null;
}

export interface SiteEnv {
  readonly VITE_ZAPET_DOMAIN?: unknown;
  readonly VITE_ZAPET_API_URL?: unknown;
  readonly VITE_TURNSTILE_SITE_KEY?: unknown;
  readonly VITE_CF_WEB_ANALYTICS_TOKEN?: unknown;
}

const DOMAIN = /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/;

/** Aceita `zapet.dev`, `https://zapet.dev/` ou ` Zapet.dev `; devolve só o domínio. */
export function normalizeDomain(value: string): string {
  const domain = value
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/\/+$/, '');
  if (!DOMAIN.test(domain)) throw new Error(`Domínio inválido na configuração do site: "${value}"`);
  return domain;
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

/** Junta os padrões com o que veio do ambiente do build. */
export function resolveSiteConfig(env: SiteEnv = {}): SiteConfig {
  const domain = normalizeDomain(text(env.VITE_ZAPET_DOMAIN) ?? SITE_DEFAULTS.domain);
  const apiUrl = (text(env.VITE_ZAPET_API_URL) ?? `https://api.${domain}`).replace(/\/+$/, '');
  const analytics = text(env.VITE_CF_WEB_ANALYTICS_TOKEN) ?? SITE_DEFAULTS.webAnalyticsToken;
  return {
    domain,
    siteUrl: `https://${domain}`,
    apiUrl,
    turnstileSiteKey: text(env.VITE_TURNSTILE_SITE_KEY) ?? SITE_DEFAULTS.turnstileSiteKey,
    webAnalyticsToken: analytics && analytics.toLowerCase() !== 'off' ? analytics : null,
  };
}

export const SITE: SiteConfig = resolveSiteConfig(import.meta.env as SiteEnv);
