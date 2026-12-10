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
    passWithNoTests: true,
  },
});
