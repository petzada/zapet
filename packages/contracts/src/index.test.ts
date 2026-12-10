import { describe, expect, it } from 'vitest';

// Teste de fumaça da F0-01: garante que o Vitest roda TypeScript ESM no workspace.
// Sem ele, `pnpm test` passaria mesmo com a configuração quebrada (nenhum teste encontrado).
describe('@zapet/contracts', () => {
  it('carrega o módulo', async () => {
    const mod = await import('./index.js');
    expect(mod).toBeTypeOf('object');
  });
});
