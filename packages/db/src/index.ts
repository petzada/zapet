// Ponto de entrada para os Workers. Nada aqui importa `node:fs`.

export type { LatencyStats, TenantLatencyReport } from './bench.js';
export { measureTenantLatency } from './bench.js';
export type {
  Db,
  DbEnv,
  DbOptions,
  ResolvedApiKey,
  RoleReport,
  Row,
  TenantTx,
  TxTiming,
} from './client.js';
export {
  connectionStringFromEnv,
  createDb,
  createDbFromEnv,
  isRoleSafe,
  isUuid,
} from './client.js';
export type { Migration, MigrationResult } from './migrate.js';
export { runMigrations } from './migrate.js';
