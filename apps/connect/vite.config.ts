import react from '@vitejs/plugin-react';
import { themeInitScript } from '@zapet/ui';
import { loadEnv, type Plugin } from 'vite';
import { defineConfig } from 'vitest/config';

/** Aplica o tema do sistema antes da primeira pintura (DESIGN.md, "Sem piscar"). */
function themeBeforePaint(): Plugin {
  return {
    name: 'zapet-theme-before-paint',
    transformIndexHtml: () => [
      { tag: 'script', children: themeInitScript, injectTo: 'head-prepend' },
    ],
  };
}

/**
 * Configuração da página publicada em conectar.zapet.dev (F3-05), usada no `vite build` (modo
 * `production`) quando a variável não vem do ambiente nem de um `.env.production.local`. Tudo
 * aqui é público e vai no bundle; nada de segredo.
 *
 * - A API só responde à página se `https://conectar.zapet.dev` estiver em CONNECT_ORIGINS.
 */
const PRODUCTION_ENV = {
  VITE_API_URL: 'https://api.zapet.dev',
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
  test: {
    environment: 'jsdom',
    environmentOptions: { jsdom: { url: 'http://localhost/' } },
    passWithNoTests: true,
  },
}));
