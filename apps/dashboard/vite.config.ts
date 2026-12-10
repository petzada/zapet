import react from '@vitejs/plugin-react';
import { themeInitScript } from '@zapet/ui';
import type { Plugin } from 'vite';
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

export default defineConfig({
  plugins: [react(), themeBeforePaint()],
  test: {
    environment: 'jsdom',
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
});
