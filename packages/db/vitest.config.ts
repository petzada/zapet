import { defineConfig } from 'vitest/config';

// Os testes sobem um PGlite e aplicam todas as migrations no beforeAll. Sozinho isso leva
// de 6 a 12 s no runner do CI; quando o turbo roda todos os pacotes juntos (mudança no
// pnpm-lock.yaml), passava do limite padrão de 10 s e o hook estourava.
export default defineConfig({
  test: {
    hookTimeout: 60_000,
    passWithNoTests: true,
  },
});
