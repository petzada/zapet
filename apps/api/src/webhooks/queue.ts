// Fila de entrega dos webhooks (D-24, D-55): mensagens da Queue `zapet-webhook-deliveries` e o
// lado produtor. O corpo do evento NÃO viaja na mensagem: fica em `webhook_deliveries`, e a
// mensagem leva só ids (nada de conteúdo de mensagem na fila, D-40).
//
// - `deliver`: uma tentativa de entrega de uma linha de `webhook_deliveries`. `attempt` é quantas
//   tentativas já tinham acontecido quando a mensagem foi criada; uma mensagem repetida ou
//   atrasada (a Queue é at-least-once) não bate com o banco e vira no-op.
// - `pump`: lê os eventos guardados no sandbox de uma instância de teste (F2-06) e enfileira os
//   que ainda não têm entrega. Repetir é inofensivo: a entrega é única por (endpoint, evento).
// - `echo_check`: 65 s depois de um envio de produção, vê se o WhatsApp confirmou; sem o eco, sai
//   `message.sent` ou `message.failed`, conforme o número. Repetir é inofensivo: só a primeira muda o estado.
import type { WebhookEvent } from '@zapet/contracts';
import type { Db, TenantTx } from '@zapet/db';
import type { Env } from '../env.js';
import { fromPublicId } from '../ids.js';
import { usableSecretsKey } from './crypto.js';

export const WEBHOOK_QUEUE_NAME = 'zapet-webhook-deliveries';

/** Tentativas por evento (D-24): a primeira e mais 7, em ~21 h (dentro das 24 h). */
export const MAX_ATTEMPTS = 8;
/**
 * Espera antes da tentativa `n + 1`, depois de `n` falhas (backoff exponencial, D-24).
 * O maior valor respeita o teto de atraso da Queue (12 h). Total: 77.160 s ≈ 21,4 h.
 */
export const RETRY_DELAYS_SECONDS = [60, 300, 1_800, 3_600, 7_200, 21_600, 43_200] as const;

/**
 * Releituras do sandbox depois de uma ação (segundos): pega o evento na hora e os que o alarme
 * do DO emite logo depois (`delivered` em 1 s, `read` em 3 s, `message.failed` em 1 s).
 */
export const SANDBOX_PUMP_DELAYS_SECONDS = [0, 2, 5] as const;

/** Um pouco depois dos 60 s do eco (`ECHO_TIMEOUT_MS`), para o prazo já ter vencido. */
export const ECHO_CHECK_DELAY_SECONDS = 65;

export interface DeliverMessage {
  readonly v: 1;
  readonly kind: 'deliver';
  readonly tenant_id: string;
  readonly delivery_id: string;
  /** Chave de partição da entrega (ISO 8601). */
  readonly event_created_at: string;
  readonly attempt: number;
}

export interface PumpMessage {
  readonly v: 1;
  readonly kind: 'pump';
  readonly tenant_id: string;
  /** Uuid interno da instância de teste. */
  readonly instance_id: string;
}

/** Conferência de um envio de produção depois do prazo do eco (D-122.3). */
export interface EchoCheckMessage {
  readonly v: 1;
  readonly kind: 'echo_check';
  readonly tenant_id: string;
  /** Uuid interno da instância de produção. */
  readonly instance_id: string;
  readonly provider_message_id: string;
}

export type WebhookQueueMessage = DeliverMessage | PumpMessage | EchoCheckMessage;

/** O que o código usa do binding `Queue` (e o fake dos testes). */
export interface WebhookQueue {
  send(body: WebhookQueueMessage, options?: { delaySeconds?: number }): Promise<unknown>;
  sendBatch(
    messages: Iterable<{ body: WebhookQueueMessage; delaySeconds?: number }>,
  ): Promise<unknown>;
}

/**
 * Fila de webhooks do Worker, só quando a entrega está configurada (binding da fila e
 * `WEBHOOK_SECRETS_KEY`). Sem isso, `null`: quem gera evento não enfileira nada.
 */
export function webhookQueueFromEnv(env: Env | undefined): WebhookQueue | null {
  if (!env?.WEBHOOK_DELIVERIES || !usableSecretsKey(env.WEBHOOK_SECRETS_KEY)) return null;
  return env.WEBHOOK_DELIVERIES;
}

/** Espera antes da próxima tentativa depois de `attempts` falhas, ou `null` se acabaram. */
export function retryDelaySeconds(attempts: number): number | null {
  if (attempts >= MAX_ATTEMPTS) return null;
  return RETRY_DELAYS_SECONDS[attempts - 1] ?? null;
}

/**
 * Pede a releitura do sandbox de uma instância de teste: chame depois de toda ação que gera
 * evento no sandbox (envio da F2-07, "simular mensagem recebida", conectar, desconectar).
 */
export async function requestSandboxPump(
  queue: WebhookQueue,
  tenantId: string,
  instanceId: string,
): Promise<void> {
  const body: PumpMessage = { v: 1, kind: 'pump', tenant_id: tenantId, instance_id: instanceId };
  await queue.sendBatch(
    SANDBOX_PUMP_DELAYS_SECONDS.map((delaySeconds) => ({ body, delaySeconds })),
  );
}

/** Agenda a conferência do eco de um envio de produção: chame depois do aceite do fornecedor. */
export async function requestEchoCheck(
  queue: WebhookQueue,
  tenantId: string,
  instanceId: string,
  providerMessageId: string,
): Promise<void> {
  await queue.send(
    {
      v: 1,
      kind: 'echo_check',
      tenant_id: tenantId,
      instance_id: instanceId,
      provider_message_id: providerMessageId,
    },
    { delaySeconds: ECHO_CHECK_DELAY_SECONDS },
  );
}

export interface DispatchResult {
  /** Entregas novas enfileiradas. */
  readonly queued: number;
  /** Entregas novas guardadas sem enfileirar: o endpoint está pausado (backlog, D-93.9). */
  readonly held: number;
}

type EndpointRef = { id: string; project_id: string; mode: 'test' | 'live'; status: string };
type InsertedRow = { id: string; event_created_at: Date | string; status: string };

/**
 * Cria as entregas dos eventos de um tenant e enfileira as dos endpoints ativos. Evento sem
 * endpoint no projeto e modo dele, ou anterior à criação do endpoint, não gera entrega. A
 * mensagem é enviada dentro da transação: se a Queue falhar, nada é gravado e a próxima leitura
 * tenta de novo.
 */
export async function dispatchEvents(
  db: Db,
  queue: WebhookQueue,
  tenantId: string,
  events: readonly WebhookEvent[],
): Promise<DispatchResult> {
  if (events.length === 0) return { queued: 0, held: 0 };
  return db.withTenant(tenantId, (tx) => dispatchEventsInTx(tx, queue, tenantId, events));
}

/**
 * O mesmo que `dispatchEvents`, dentro de uma transação do tenant já aberta por quem chama (o
 * consumidor de eventos do fornecedor, F3-03, grava o estado e as entregas juntos).
 */
export async function dispatchEventsInTx(
  tx: TenantTx,
  queue: WebhookQueue,
  tenantId: string,
  events: readonly WebhookEvent[],
): Promise<DispatchResult> {
  const routed = events
    .map((event) => ({ event, projectId: fromPublicId('proj', event.project_id) }))
    .filter((e): e is { event: WebhookEvent; projectId: string } => e.projectId !== null);
  if (routed.length === 0) return { queued: 0, held: 0 };

  {
    const projectIds = [...new Set(routed.map((r) => r.projectId))];
    const endpoints = await tx.query<EndpointRef & { created_at: Date | string }>(
      `SELECT id, project_id, mode, status, created_at FROM webhook_endpoints
        WHERE tenant_id = $1 AND project_id = ANY(string_to_array($2, ',')::uuid[])`,
      [tenantId, projectIds.join(',')],
    );
    const messages: { body: WebhookQueueMessage }[] = [];
    let held = 0;
    for (const { event, projectId } of routed) {
      const mode = event.livemode ? 'live' : 'test';
      const endpoint = endpoints.find((e) => String(e.project_id) === projectId && e.mode === mode);
      if (!endpoint) continue;
      if (new Date(event.created_at).getTime() < new Date(endpoint.created_at).getTime()) continue;
      const status = endpoint.status === 'paused' ? 'paused' : 'pending';
      const [row] = await tx.query<InsertedRow>(
        `INSERT INTO webhook_deliveries
           (tenant_id, endpoint_id, event_id, event_type, event_created_at, payload, status)
         VALUES ($1, $2, $3, $4, $5, $6::json, $7)
         ON CONFLICT (endpoint_id, event_id, event_created_at) WHERE kind = 'event' DO NOTHING
         RETURNING id, event_created_at, status`,
        [
          tenantId,
          endpoint.id,
          event.id,
          event.type,
          event.created_at,
          JSON.stringify(event),
          status,
        ],
      );
      if (!row) continue;
      if (row.status === 'paused') {
        held += 1;
        continue;
      }
      messages.push({
        body: {
          v: 1,
          kind: 'deliver',
          tenant_id: tenantId,
          delivery_id: String(row.id),
          event_created_at: new Date(row.event_created_at).toISOString(),
          attempt: 0,
        },
      });
    }
    // A Queue aceita até 100 mensagens por `sendBatch`.
    for (let i = 0; i < messages.length; i += 100) {
      await queue.sendBatch(messages.slice(i, i + 100));
    }
    return { queued: messages.length, held };
  }
}
