import type { Db } from './client.js';

export interface LatencyStats {
  samples: number;
  p50Ms: number;
  p95Ms: number;
  meanMs: number;
}

export interface TenantLatencyReport {
  /** `SELECT 1` fora de transação: o custo de ida e volta puro. */
  baseline: LatencyStats;
  /** BEGIN + SET LOCAL + 1 SELECT + COMMIT: o custo real de uma consulta com RLS (D-121). */
  tenantTransaction: LatencyStats;
  /** Diferença das medianas: quanto a transação de tenant acrescenta por consulta. */
  overheadP50Ms: number;
}

function stats(values: number[]): LatencyStats {
  const sorted = [...values].sort((a, b) => a - b);
  const at = (q: number) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] ?? 0;
  const mean = sorted.reduce((s, v) => s + v, 0) / Math.max(1, sorted.length);
  return { samples: sorted.length, p50Ms: at(0.5), p95Ms: at(0.95), meanMs: mean };
}

async function time(fn: () => Promise<unknown>): Promise<number> {
  const started = performance.now();
  await fn();
  return performance.now() - started;
}

/** Mede o custo da transação por consulta contra o banco ao qual `db` está ligado. */
export async function measureTenantLatency(
  db: Db,
  tenantId: string,
  samples = 50,
): Promise<TenantLatencyReport> {
  // Aquece conexões antes de medir.
  await db.ping();
  await db.withTenant(tenantId, (tx) => tx.query('SELECT 1'));

  const baseline: number[] = [];
  const tenant: number[] = [];
  for (let i = 0; i < samples; i++) {
    baseline.push(await time(() => db.ping()));
    tenant.push(
      await time(() =>
        db.withTenant(tenantId, (tx) =>
          tx.query('SELECT id FROM public.projects WHERE tenant_id = $1 LIMIT 1', [tenantId]),
        ),
      ),
    );
  }
  const b = stats(baseline);
  const t = stats(tenant);
  return { baseline: b, tenantTransaction: t, overheadP50Ms: t.p50Ms - b.p50Ms };
}
