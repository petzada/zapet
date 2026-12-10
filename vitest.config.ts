import { defineConfig } from 'vitest/config';

// Config da raiz: `pnpm vitest` roda todos os workspaces de uma vez.
// No dia a dia, `pnpm test` passa pelo Turborepo e roda o Vitest em cada pacote.
export default defineConfig({
  test: {
    projects: ['apps/*', 'packages/*'],
    passWithNoTests: true,
  },
});
