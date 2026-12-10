import { defineConfig } from 'vitest/config';

// Config própria: o vite.config.ts carrega o plugin do React Router, que não roda em teste.
export default defineConfig({
  test: {
    include: ['src/**/*.test.{ts,tsx}', 'tools/**/*.test.ts', 'worker/**/*.test.ts'],
    passWithNoTests: true,
  },
});
