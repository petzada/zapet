import { describe, expect, it } from 'vitest';
import { resolveSiteConfig, SITE_DEFAULTS } from './config.ts';

describe('configuração do site', () => {
  it('padrão: zapet.dev, API em api.zapet.dev, Turnstile e Web Analytics ligados', () => {
    const config = resolveSiteConfig({});
    expect(config).toEqual({
      domain: 'zapet.dev',
      siteUrl: 'https://zapet.dev',
      apiUrl: 'https://api.zapet.dev',
      turnstileSiteKey: SITE_DEFAULTS.turnstileSiteKey,
      webAnalyticsToken: SITE_DEFAULTS.webAnalyticsToken,
    });
  });

  it('o ambiente do build troca domínio, API e chaves', () => {
    const config = resolveSiteConfig({
      VITE_ZAPET_DOMAIN: 'https://Exemplo.test/',
      VITE_ZAPET_API_URL: 'http://localhost:8787/',
      VITE_TURNSTILE_SITE_KEY: '1x00000000000000000000AA',
      VITE_CF_WEB_ANALYTICS_TOKEN: 'off',
    });
    expect(config.domain).toBe('exemplo.test');
    expect(config.siteUrl).toBe('https://exemplo.test');
    expect(config.apiUrl).toBe('http://localhost:8787');
    expect(config.turnstileSiteKey).toBe('1x00000000000000000000AA');
    expect(config.webAnalyticsToken).toBeNull();
  });

  it('a API acompanha o domínio quando não é informada', () => {
    expect(resolveSiteConfig({ VITE_ZAPET_DOMAIN: 'exemplo.test' }).apiUrl).toBe(
      'https://api.exemplo.test',
    );
  });

  it('domínio inválido quebra o build, em vez de publicar link errado', () => {
    expect(() => resolveSiteConfig({ VITE_ZAPET_DOMAIN: 'não é domínio' })).toThrow();
  });
});
