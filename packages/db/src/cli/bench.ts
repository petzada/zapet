// Medição de latência da transação por consulta (D-121): `pnpm --filter @zapet/db bench`.
// Lê DATABASE_URL (a role da APLICAÇÃO, a mesma que o Hyperdrive usa) e, opcionalmente,
// BENCH_TENANT_ID e BENCH_SAMPLES. Imprime só números: nada de dados nem da conexão.
import { measureTenantLatency } from '../bench.js';
import { createDb, isRoleSafe, isUuid } from '../client.js';

export async function main(env: NodeJS.ProcessEnv = process.env): Promise<number> {
  const url = env.DATABASE_URL;
  if (!url) {
    process.stderr.write('bench: defina DATABASE_URL\n');
    return 2;
  }
  const tenantId = env.BENCH_TENANT_ID ?? crypto.randomUUID();
  if (!isUuid(tenantId)) {
    process.stderr.write('bench: BENCH_TENANT_ID precisa ser um uuid\n');
    return 2;
  }
  const samples = Number(env.BENCH_SAMPLES ?? 50);
  if (!Number.isInteger(samples) || samples < 1 || samples > 10_000) {
    process.stderr.write('bench: BENCH_SAMPLES precisa ser um inteiro entre 1 e 10000\n');
    return 2;
  }
  const db = createDb({ connectionString: url, max: 1 });
  try {
    const role = await db.inspectRole();
    const report = await measureTenantLatency(db, tenantId, samples);
    process.stdout.write(
      `${JSON.stringify({ roleSafeForRls: isRoleSafe(role), ...report }, null, 2)}\n`,
    );
    return 0;
  } catch (error) {
    process.stderr.write(`bench: falhou: ${(error as Error).message}\n`);
    return 1;
  } finally {
    await db.end();
  }
}

if (import.meta.main) {
  process.exitCode = await main();
}
