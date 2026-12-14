import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * Diretório de estado próprio para cada Worker local dos testes e2e. Sem ele, todos os
 * `unstable_dev` gravam no mesmo `.wrangler/state` e, rodando em paralelo, o SQLite dos
 * Durable Objects trava com SQLITE_BUSY e o runtime não sobe.
 */
export function e2ePersistDir(): string {
  return mkdtempSync(join(tmpdir(), 'zapet-e2e-state-'));
}
