// Consumidor da fila de webhooks (D-24, D-93.17): uma tentativa por mensagem `deliver`.
//
// 1. Reserva a entrega no banco (`sending`), conferindo que a mensagem é a esperada: repetida
//    ou atrasada vira no-op. Endpoint pausado: a entrega fica guardada (`paused`, D-93.9).
// 2. Assina o corpo (`Zapet-Signature`) e faz o POST com timeout de 8 s, sem seguir redirect.
// 3. Grava o resultado. 2xx = sucesso. Falha com tentativas sobrando: volta para `pending` e uma
//    nova mensagem entra na fila com o atraso do backoff. Falha na 8ª: `failed`, e se o endpoint
//    não teve nenhum sucesso desde que esta entrega nasceu (~21 h de falhas contínuas), ele é
//    pausado com aviso.
//
// Entregas de uma tentativa só (`kind` test e redelivery, F2-11): saem mesmo com o endpoint
// pausado (é a pessoa testando a URL), não entram no backoff e não pausam o endpoint. Entrega do
// backlog reenviada (`redelivered`) sai com `redelivered: true` no envelope (D-93.9).
//
// Log só com metadados (D-40, D-73): nunca a URL do cliente, o corpo do evento, o segredo ou o
// corpo da resposta. O começo da resposta do cliente fica só no banco, para o log de entregas.
import { WEBHOOK_SIGNATURE_HEADER, WEBHOOK_TIMEOUT_MS } from '@zapet/contracts';
import type { Db } from '@zapet/db';
import type { Logger } from '../log.js';
import { recordFunnelOnce } from '../metrics/track.js';
import { decryptSecret, signWebhook } from './crypto.js';
import {
  type DeliverMessage,
  MAX_ATTEMPTS,
  retryDelaySeconds,
  type WebhookQueue,
} from './queue.js';
import { checkWebhookUrl } from './url.js';

export const WEBHOOK_USER_AGENT = 'Zapet-Webhooks/1.0 (+https://docs.zapet.com.br/webhooks)';
/** Quanto do corpo da resposta do cliente fica guardado (bytes aproximados, em caracteres). */
export const MAX_RESPONSE_EXCERPT = 1_024;
/** Uma tentativa `sending` mais velha que isto é de um consumidor que caiu: pode ser retomada. */
export const STALE_CLAIM_SECONDS = 60;

export type DeliveryError = 'timeout' | 'network' | 'http_status' | 'redirect' | 'blocked_url';
export type DeliveryKind = 'event' | 'test' | 'redelivery';

/** Tentativas de uma entrega: as do backoff para eventos, uma só para teste e reenvio manual. */
export function maxAttemptsFor(kind: DeliveryKind): number {
  return kind === 'event' ? MAX_ATTEMPTS : 1;
}

export interface DeliverDeps {
  readonly db: Db;
  readonly queue: WebhookQueue;
  /** `WEBHOOK_SECRETS_KEY`: abre o segredo cifrado de cada endpoint. */
  readonly secretsKey: string;
  readonly logger: Logger;
  /** `fetch` da entrega; nos testes, o receptor falso. */
  readonly fetch?: typeof fetch;
  /** Agora, em ms (para testes). */
  readonly now?: () => number;
  /** Avisado quando um endpoint é pausado por falhas contínuas (e-mail da D-83, F6). */
  readonly onEndpointPaused?: (info: { tenantId: string; endpointId: string }) => Promise<void>;
}

export type DeliverOutcome =
  | 'succeeded'
  | 'retry_scheduled'
  | 'failed'
  | 'paused'
  | 'held'
  | 'skipped'
  | 'busy'
  | 'missing';

type ClaimRow = {
  id: string;
  endpoint_id: string;
  status: string;
  attempts: number;
  claimed_at: Date | string | null;
  payload: unknown;
  kind: DeliveryKind;
  redelivered: boolean;
  created_at: Date | string;
  stale: boolean;
  url: string;
  secret_ciphertext: string;
  endpoint_status: string;
  project_id: string;
};

interface Claimed {
  readonly endpointId: string;
  readonly projectId: string;
  readonly kind: DeliveryKind;
  readonly attempts: number;
  readonly body: string;
  readonly url: string;
  readonly secretCiphertext: string;
}

interface AttemptResult {
  readonly ok: boolean;
  readonly statusCode: number | null;
  readonly latencyMs: number;
  readonly error: DeliveryError | null;
  readonly responseExcerpt: string | null;
}

/** Processa uma mensagem `deliver`. Lança só em erro inesperado (a Queue repete a mensagem). */
export async function deliverWebhook(
  deps: DeliverDeps,
  message: DeliverMessage,
): Promise<DeliverOutcome> {
  const claim = await claimDelivery(deps, message);
  if (typeof claim === 'string') return claim;

  const now = deps.now ?? Date.now;
  const secret = await decryptSecret(deps.secretsKey, claim.secretCiphertext, {
    tenantId: message.tenant_id,
    endpointId: claim.endpointId,
  });
  const result = await attempt(deps, claim, secret, now);
  return recordResult(deps, message, claim, result);
}

async function claimDelivery(
  deps: DeliverDeps,
  message: DeliverMessage,
): Promise<Claimed | 'held' | 'skipped' | 'busy' | 'missing'> {
  return deps.db.withTenant(message.tenant_id, async (tx) => {
    const [row] = await tx.query<ClaimRow>(
      `SELECT d.id, d.endpoint_id, d.status, d.attempts, d.claimed_at, d.payload, d.kind,
              d.redelivered, d.created_at,
              (d.claimed_at IS NOT NULL
                 AND d.claimed_at < now() - make_interval(secs => $4)) AS stale,
              e.url, e.secret_ciphertext, e.status AS endpoint_status, e.project_id
         FROM webhook_deliveries d
         JOIN webhook_endpoints e ON e.tenant_id = d.tenant_id AND e.id = d.endpoint_id
        WHERE d.tenant_id = $1 AND d.id = $2 AND d.event_created_at = $3
        FOR UPDATE OF d`,
      [message.tenant_id, message.delivery_id, message.event_created_at, STALE_CLAIM_SECONDS],
    );
    if (!row) return 'missing';
    const expected = message.attempt;
    const fresh = row.status === 'pending' && Number(row.attempts) === expected;
    // Consumidor anterior caiu no meio da tentativa: a Queue repetiu a mesma mensagem.
    const resumed =
      row.status === 'sending' && Number(row.attempts) === expected + 1 && row.stale === true;
    // Outra cópia da mensagem está no meio da tentativa: confere de novo depois.
    if (row.status === 'sending' && Number(row.attempts) === expected + 1 && !resumed) {
      return 'busy';
    }
    if (!fresh && !resumed) return 'skipped';

    if (row.endpoint_status === 'paused' && row.kind === 'event') {
      await tx.query(
        `UPDATE webhook_deliveries
            SET status = 'paused', claimed_at = NULL, next_attempt_at = NULL, updated_at = now()
          WHERE tenant_id = $1 AND id = $2 AND event_created_at = $3`,
        [message.tenant_id, message.delivery_id, message.event_created_at],
      );
      return 'held';
    }

    await tx.query(
      `UPDATE webhook_deliveries
          SET status = 'sending', attempts = $4, claimed_at = now(), next_attempt_at = NULL,
              updated_at = now()
        WHERE tenant_id = $1 AND id = $2 AND event_created_at = $3`,
      [message.tenant_id, message.delivery_id, message.event_created_at, expected + 1],
    );
    const stored = typeof row.payload === 'string' ? row.payload : JSON.stringify(row.payload);
    return {
      endpointId: String(row.endpoint_id),
      projectId: String(row.project_id),
      kind: row.kind,
      attempts: expected + 1,
      body: row.redelivered ? markRedelivered(stored) : stored,
      url: row.url,
      secretCiphertext: row.secret_ciphertext,
    };
  });
}

async function attempt(
  deps: DeliverDeps,
  claim: Claimed,
  secret: string,
  now: () => number,
): Promise<AttemptResult> {
  const started = now();
  if (!checkWebhookUrl(claim.url).ok) {
    return {
      ok: false,
      statusCode: null,
      latencyMs: 0,
      error: 'blocked_url',
      responseExcerpt: null,
    };
  }
  const signature = await signWebhook(secret, claim.body, Math.floor(started / 1000));
  const doFetch = deps.fetch ?? fetch;
  try {
    const response = await doFetch(claim.url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': WEBHOOK_USER_AGENT,
        [WEBHOOK_SIGNATURE_HEADER]: signature,
      },
      body: claim.body,
      redirect: 'manual',
      signal: AbortSignal.timeout(WEBHOOK_TIMEOUT_MS),
    });
    const excerpt = await readExcerpt(response);
    const latencyMs = Math.max(0, Math.round(now() - started));
    const ok = response.status >= 200 && response.status < 300;
    const redirect = response.status >= 300 && response.status < 400;
    return {
      ok,
      statusCode: response.status,
      latencyMs,
      error: ok ? null : redirect ? 'redirect' : 'http_status',
      responseExcerpt: excerpt,
    };
  } catch (error) {
    const latencyMs = Math.max(0, Math.round(now() - started));
    const timedOut =
      error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError');
    return {
      ok: false,
      statusCode: null,
      latencyMs,
      error: timedOut ? 'timeout' : 'network',
      responseExcerpt: null,
    };
  }
}

async function recordResult(
  deps: DeliverDeps,
  message: DeliverMessage,
  claim: Claimed,
  result: AttemptResult,
): Promise<DeliverOutcome> {
  const delay = result.ok || claim.kind !== 'event' ? null : retryDelaySeconds(claim.attempts);
  const status = result.ok ? 'succeeded' : delay === null ? 'failed' : 'pending';
  const outcome = await deps.db.withTenant(message.tenant_id, async (tx) => {
    const [row] = await tx.query<{ created_at: Date | string }>(
      `UPDATE webhook_deliveries
          SET status = $4,
              claimed_at = NULL,
              next_attempt_at = CASE WHEN $5::int IS NULL THEN NULL
                                     ELSE now() + make_interval(secs => $5::int) END,
              last_status_code = $6, last_latency_ms = $7, last_error = $8,
              last_response_body = $9, last_attempt_at = now(), updated_at = now(),
              attempt_log = attempt_log || jsonb_build_array(jsonb_build_object(
                'attempt', attempts, 'at', now(), 'status_code', $6::int,
                'latency_ms', $7::int, 'error', $8::text))
        WHERE tenant_id = $1 AND id = $2 AND event_created_at = $3 AND status = 'sending'
        RETURNING created_at`,
      [
        message.tenant_id,
        message.delivery_id,
        message.event_created_at,
        status,
        delay,
        result.statusCode,
        result.latencyMs,
        result.error,
        result.responseExcerpt,
      ],
    );
    if (!row) return 'skipped' as const;

    if (result.ok) {
      await tx.query(
        `UPDATE webhook_endpoints SET last_success_at = now(), updated_at = now()
          WHERE tenant_id = $1 AND id = $2`,
        [message.tenant_id, claim.endpointId],
      );
      return 'succeeded' as const;
    }

    await tx.query(
      `UPDATE webhook_endpoints SET last_failure_at = now(), updated_at = now()
        WHERE tenant_id = $1 AND id = $2`,
      [message.tenant_id, claim.endpointId],
    );
    if (delay !== null) {
      // Dentro da transação: se a Queue recusar, o resultado não é gravado e a mensagem atual
      // volta para a fila (a reserva antiga vira retomável depois de STALE_CLAIM_SECONDS).
      await deps.queue.send({ ...message, attempt: claim.attempts }, { delaySeconds: delay });
      return 'retry_scheduled' as const;
    }

    // Teste e reenvio manual: uma tentativa só, sem pausar o endpoint.
    if (claim.kind !== 'event') return 'failed' as const;

    // 8ª falha. Pausa se nenhuma entrega deu certo desde que esta nasceu (falhas contínuas).
    const [paused] = await tx.query<{ id: string }>(
      `UPDATE webhook_endpoints
          SET status = 'paused', paused_at = now(), pause_reason = 'failing', updated_at = now()
        WHERE tenant_id = $1 AND id = $2 AND status = 'active'
          AND (last_success_at IS NULL OR last_success_at < $3)
        RETURNING id`,
      [message.tenant_id, claim.endpointId, row.created_at],
    );
    return paused ? ('paused' as const) : ('failed' as const);
  });

  if (outcome === 'succeeded') {
    // Funil (F2-13): 1º webhook entregue (2xx). Fora da transação: falha aqui não desfaz a entrega.
    await recordFunnelOnce(
      deps.db,
      { tenantId: message.tenant_id, projectId: claim.projectId, step: 'first_webhook' },
      deps.logger,
      { method: 'QUEUE', route: 'webhooks' },
    );
  } else if (outcome === 'paused') {
    deps.logger({
      level: 'warn',
      event: 'webhook_endpoint_paused',
      request_id: 'none',
      method: 'QUEUE',
      route: 'webhooks',
      status: result.statusCode ?? 0,
    });
    await deps.onEndpointPaused?.({ tenantId: message.tenant_id, endpointId: claim.endpointId });
  } else if (outcome === 'failed' && claim.kind === 'event') {
    deps.logger({
      level: 'warn',
      event: 'webhook_delivery_failed',
      request_id: 'none',
      method: 'QUEUE',
      route: 'webhooks',
      status: result.statusCode ?? 0,
    });
  }
  return outcome;
}

/**
 * Corpo do envelope com `redelivered: true`, na mesma ordem de campos. O corpo guardado não muda:
 * todas as tentativas do reenvio mandam o mesmo texto.
 */
export function markRedelivered(body: string): string {
  const event = JSON.parse(body) as Record<string, unknown>;
  event.redelivered = true;
  return JSON.stringify(event);
}

/** Até `MAX_RESPONSE_EXCERPT` caracteres do corpo, sem ler uma resposta gigante inteira. */
async function readExcerpt(response: Response): Promise<string | null> {
  if (!response.body) return null;
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let text = '';
  try {
    while (text.length < MAX_RESPONSE_EXCERPT) {
      const { done, value } = await reader.read();
      if (done) break;
      text += decoder.decode(value, { stream: true });
    }
  } catch {
    // Corpo interrompido: fica o que deu para ler.
  } finally {
    reader.cancel().catch(() => {});
  }
  // O caractere nulo não cabe num `text` do Postgres: some, para a gravação nunca falhar por ele.
  const excerpt = text.slice(0, MAX_RESPONSE_EXCERPT).replaceAll(String.fromCharCode(0), '');
  return excerpt === '' ? null : excerpt;
}
