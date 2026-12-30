// Sonda do banco da `GET /_internal/status` (D-74): abre uma conexão pelo mesmo caminho das
// requisições (Hyperdrive) e faz um `SELECT 1`. A `/v1/health` só diz que o Worker responde.
//
// A rota é pública: o resultado vale por alguns segundos em cada isolate, para quem martelar a
// rota não gastar conexão do banco. Só o resultado é guardado, nunca a promessa: no Workers, uma
// requisição não pode esperar a E/S de outra.
import { connectionStringFromEnv, createDb } from '@zapet/db';
import type { Env } from '../env.js';

/** Tempo máximo da sonda. Acima disso, o banco conta como fora. */
export const PROBE_TIMEOUT_MS = 5_000;
/** Por quanto tempo o resultado é reaproveitado no mesmo isolate. */
export const PROBE_TTL_MS = 10_000;

export interface DatabaseProbeOptions {
  /** Consulta mínima; rejeita se o banco não responder. */
  readonly ping?: (env: Env) => Promise<void>;
  readonly now?: () => number;
  readonly timeoutMs?: number;
}

export function createDatabaseProbe(
  options: DatabaseProbeOptions = {},
): (env: Env) => Promise<boolean> {
  const ping = options.ping ?? pingDatabase;
  const now = options.now ?? Date.now;
  const timeoutMs = options.timeoutMs ?? PROBE_TIMEOUT_MS;
  let last: { readonly up: boolean; readonly at: number } | null = null;

  return async (env) => {
    if (last && now() - last.at < PROBE_TTL_MS) return last.up;
    const up = await withTimeout(() => ping(env), timeoutMs);
    last = { up, at: now() };
    return up;
  };
}

async function pingDatabase(env: Env): Promise<void> {
  const db = createDb({ connectionString: connectionStringFromEnv(env), max: 1 });
  try {
    await db.ping();
  } finally {
    // Sem esperar: com o banco fora, fechar também pode demorar.
    db.end().catch(() => undefined);
  }
}

async function withTimeout(run: () => Promise<void>, ms: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => resolve(false), ms);
  });
  try {
    // `async` para um erro síncrono (banco não configurado) também contar como fora.
    const attempt = (async () => {
      await run();
      return true;
    })().catch(() => false);
    return await Promise.race([attempt, timeout]);
  } finally {
    clearTimeout(timer);
  }
}
