import react from '@vitejs/plugin-react';
import { themeInitScript } from '@zapet/ui';
import { loadEnv, type Plugin } from 'vite';
import { defineConfig } from 'vitest/config';

/** Aplica o tema salvo antes da primeira pintura (DESIGN.md, "Sem piscar"). */
function themeBeforePaint(): Plugin {
  return {
    name: 'zapet-theme-before-paint',
    transformIndexHtml: () => [
      { tag: 'script', children: themeInitScript, injectTo: 'head-prepend' },
    ],
  };
}

/**
 * Configuração do painel publicado em app.zapet.dev (F0-09), usada no `vite build` (modo
 * `production`) quando a variável não vem do ambiente nem de um `.env.production.local`. Tudo
 * aqui é público e vai no bundle; nada de segredo. Valor vazio: o item aparece como texto.
 *
 * - A API recusa o painel se `https://app.zapet.dev` não estiver em AUTH_TRUSTED_ORIGINS.
 * - A sitekey é a do widget invisível do site (apps/web, SITE_DEFAULTS), que aceita `app.`.
 */
const PRODUCTION_ENV = {
  VITE_API_URL: 'https://api.zapet.dev',
  VITE_DOCS_URL: 'https://docs.zapet.dev',
  /** Ainda não há página de status. */
  VITE_STATUS_URL: '',
  /** Termos de uso chegam na F4-09. */
  VITE_TERMS_URL: '',
  VITE_PRIVACY_URL: 'https://zapet.dev/privacidade',
  VITE_TURNSTILE_SITE_KEY: '0x4AAAAAAGpsgKlIWyZomx6H',
} as const;

/**
 * Os mesmos cabeçalhos de `public/_headers` (produção) no `pnpm dev` e no `vite preview`: o painel
 * não pode ser emoldurado em lugar nenhum, para o botão "Autorizar" de `/autorizar` (F5-08) não
 * cair em clickjacking.
 */
export const FRAME_HEADERS = {
  'Content-Security-Policy': "frame-ancestors 'none'",
  'X-Frame-Options': 'DENY',
} as const;

/** O que falta no ambiente do build de produção, como `define` de `import.meta.env.*`. */
function productionDefaults(mode: string, env: Record<string, string>): Record<string, string> {
  if (mode !== 'production') return {};
  const define: Record<string, string> = {};
  for (const [key, value] of Object.entries(PRODUCTION_ENV)) {
    if (!env[key] && value) define[`import.meta.env.${key}`] = JSON.stringify(value);
  }
  return define;
}

export default defineConfig(({ mode }) => ({
  plugins: [react(), themeBeforePaint()],
  define: productionDefaults(mode, loadEnv(mode, process.cwd(), 'VITE_')),
  server: { headers: { ...FRAME_HEADERS } },
  preview: { headers: { ...FRAME_HEADERS } },
  test: {
    environment: 'jsdom',
    // Telas com várias etapas passam de 5 s no CI carregado (ver falhas de webhooks).
    testTimeout: 15_000,
    environmentOptions: { jsdom: { url: 'http://localhost/' } },
    env: {
      VITE_DOCS_URL: 'https://docs.example.test',
      VITE_STATUS_URL: 'https://status.example.test',
      VITE_TERMS_URL: 'https://site.example.test/termos',
      VITE_PRIVACY_URL: 'https://site.example.test/privacidade',
      // Sitekey pública de teste da Cloudflare (sempre passa, invisível).
      VITE_TURNSTILE_SITE_KEY: '1x00000000000000000000BB',
    },
    passWithNoTests: true,
  },
}));
