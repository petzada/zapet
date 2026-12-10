// Script do CI: `pnpm --filter @zapet/db migrate` (depois do build).
// Lê MIGRATION_DATABASE_URL: conexão direta com a role DONA das tabelas (não a do Hyperdrive).
import { runMigrations } from '../migrate.js';
import { loadMigrations } from '../migrations-fs.js';

export async function main(env: NodeJS.ProcessEnv = process.env): Promise<number> {
  const url = env.MIGRATION_DATABASE_URL;
  if (!url) {
    process.stderr.write('migrate: defina MIGRATION_DATABASE_URL\n');
    return 2;
  }
  try {
    const migrations = await loadMigrations();
    const result = await runMigrations(url, migrations, (line) =>
      process.stdout.write(`${line}\n`),
    );
    process.stdout.write(
      `migrate: ${result.applied.length} aplicada(s), ${result.skipped.length} já aplicada(s)\n`,
    );
    return 0;
  } catch (error) {
    // Só a mensagem: nunca a string de conexão.
    process.stderr.write(`migrate: falhou: ${(error as Error).message}\n`);
    return 1;
  }
}

if (import.meta.main) {
  process.exitCode = await main();
}
