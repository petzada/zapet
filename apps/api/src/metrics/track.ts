// Registro do funil a partir de uma requisição (F2-13): não atrasa a resposta nem a derruba.
//
// - Grava em segundo plano (`waitUntil`), com uma conexão própria e curta: a do banco da
//   requisição fecha quando a resposta sai, e o registro não pode depender dela.
// - Só o primeiro de cada passo conta, então o isolate lembra o que já gravou (ou achou gravado)
//   e não volta ao banco para o mesmo passo da mesma conta.
// - Falha vira um `warn` só com metadados (nunca tenant, telefone ou conteúdo, D-40/D-73).
//
// Fora do Worker (testes com `app.request`), não há `waitUntil`: o registro roda antes da
// resposta, com o mesmo tratamento de erro.
import { connectionStringFromEnv, createDb, type DbEnv, openSql } from '@zapet/db';
import { executionContext } from '../dashboard/session.js';
import { consoleLogger, type Logger } from '../log.js';
import { type FunnelEvent, recordFunnelStep } from './funnel.js';

/** O que o registro precisa da requisição (um `Context` do Hono serve). */
export interface TrackContext {
  readonly env: unknown;
  readonly executionCtx: { waitUntil(promise: Promise<unknown>): void };
  readonly req: { readonly method: string; readonly path: string };
  readonly var: unknown;
}

/** Passos já gravados por este isolate (`tenant:passo`). O banco segue sendo o juiz. */
const recorded = new Set<string>();
const RECORDED_LIMIT = 10_000;

/**
 * Registra o passo do funil sem segurar a resposta. Pode (e deve) ser `await`-ado: no Worker
 * volta na hora; o trabalho segue no `waitUntil`. Nunca lança.
 */
export async function trackFunnel(
  c: TrackContext,
  event: FunnelEvent,
  logger: Logger = consoleLogger,
): Promise<void> {
  const memo = `${event.tenantId}:${event.step}`;
  if (recorded.has(memo)) return;
  const task = (async () => {
    try {
      const db = createDb({ sql: openSql(connectionStringFromEnv((c.env ?? {}) as DbEnv), 1) });
      try {
        await recordFunnelStep(db, event);
      } finally {
        await db.end();
      }
      if (recorded.size >= RECORDED_LIMIT) recorded.clear();
      recorded.add(memo);
    } catch (error) {
      logger({
        level: 'warn',
        event: 'funnel_record_failed',
        request_id: (c.var as { requestId?: string } | undefined)?.requestId ?? 'none',
        method: c.req.method,
        route: c.req.path,
        status: 0,
        error_name: error instanceof Error ? error.name : typeof error,
      });
    }
  })();
  const ctx = executionContext(c);
  if (ctx) ctx.waitUntil(task);
  else await task;
}

/** Só para testes: esquece o que o isolate já gravou. */
export function forgetTrackedFunnel(): void {
  recorded.clear();
}
