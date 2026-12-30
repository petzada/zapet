// Handler `queue` do Worker para a fila `zapet-webhook-deliveries` (D-55): entrega (`deliver`),
// releitura do sandbox (`pump`) e conferência do eco do envio de produção (`echo_check`). Cada mensagem é confirmada uma a uma; erro inesperado numa
// delas devolve só ela para a fila (`retry`), sem derrubar o lote.
import { createDbFromEnv, type Db } from '@zapet/db';
import type { Env } from '../env.js';
import { settleWithoutEcho } from '../events/outgoing.js';
import { webhookSink } from '../events/sink.js';
import { recordInbox } from '../inbox/record.js';
import { sandboxPhone } from '../instances/store.js';
import type { Logger } from '../log.js';
import { type SandboxClient, sandboxFromEnv } from '../sandbox/client.js';
import { usableSecretsKey } from './crypto.js';
import { type DeliverDeps, deliverWebhook, STALE_CLAIM_SECONDS } from './deliver.js';
import {
  type DispatchResult,
  dispatchEvents,
  type EchoCheckMessage,
  type PumpMessage,
  type WebhookQueue,
  type WebhookQueueMessage,
} from './queue.js';

/** Mensagem `deliver` cuja entrega ainda não apareceu (corrida com o commit): espera e repete. */
export const MISSING_RETRY_DELAY_SECONDS = 5;
export const MISSING_MAX_RETRIES = 3;
/** Espera para retomar uma tentativa interrompida (a reserva vence em `STALE_CLAIM_SECONDS`). */
export const RESUME_DELAY_SECONDS = STALE_CLAIM_SECONDS + 10;
/** Conexões por lote: o pool de verdade é o Hyperdrive. */
const MAX_CONNECTIONS = 2;

export interface WebhookConsumerDeps extends Omit<DeliverDeps, 'db' | 'queue' | 'secretsKey'> {
  readonly db: Db;
  readonly queue: WebhookQueue;
  readonly secretsKey: string;
  /** Sandbox das instâncias de teste (binding `SANDBOX`); sem ele, `pump` não faz nada. */
  readonly sandbox: SandboxClient | null;
}

/** O que o handler usa de cada `Message` da Queue (e o fake dos testes). */
export interface QueueMessageLike {
  readonly body: unknown;
  readonly attempts: number;
  ack(): void;
  retry(options?: { delaySeconds?: number }): void;
}

export async function processWebhookMessages(
  deps: WebhookConsumerDeps,
  messages: readonly QueueMessageLike[],
): Promise<void> {
  for (const message of messages) {
    const body = message.body as WebhookQueueMessage;
    try {
      if (body?.v !== 1) {
        message.ack();
        continue;
      }
      if (body.kind === 'pump') {
        await pumpSandbox(deps, body);
        message.ack();
        continue;
      }
      if (body.kind === 'echo_check') {
        await checkEcho(deps, body);
        message.ack();
        continue;
      }
      const outcome = await deliverWebhook(deps, body);
      if (outcome === 'missing' && message.attempts <= MISSING_MAX_RETRIES) {
        message.retry({ delaySeconds: MISSING_RETRY_DELAY_SECONDS });
      } else if (outcome === 'busy') {
        message.retry({ delaySeconds: RESUME_DELAY_SECONDS });
      } else {
        message.ack();
      }
    } catch (error) {
      deps.logger({
        level: 'error',
        event: 'webhook_queue_failed',
        request_id: 'none',
        method: 'QUEUE',
        route: `webhooks/${body?.kind ?? 'deliver'}`,
        status: 0,
        error_name: error instanceof Error ? error.name : typeof error,
      });
      // Depois do prazo da reserva: a tentativa interrompida pode ser retomada.
      message.retry({ delaySeconds: RESUME_DELAY_SECONDS });
    }
  }
}

/**
 * Lê os eventos guardados no sandbox da instância de teste e cria as entregas que faltam. A
 * instância é conferida no banco do tenant (é de teste e existe): o alvo do DO sai daqui, nunca
 * da mensagem.
 */
export async function pumpSandbox(
  deps: Pick<WebhookConsumerDeps, 'db' | 'queue' | 'sandbox'>,
  message: PumpMessage,
): Promise<DispatchResult> {
  if (!deps.sandbox) return { queued: 0, held: 0 };
  const [instance] = await deps.db.withTenant(message.tenant_id, (tx) =>
    tx.query<{ id: string; project_id: string }>(
      `SELECT id, project_id FROM instances
        WHERE tenant_id = $1 AND id = $2 AND mode = 'test'`,
      [message.tenant_id, message.instance_id],
    ),
  );
  if (!instance) return { queued: 0, held: 0 };
  const id = String(instance.id);
  const events = await deps.sandbox.events({
    tenantId: message.tenant_id,
    projectId: String(instance.project_id),
    instanceId: id,
    phone: sandboxPhone(id),
  });
  return dispatchEvents(deps.db, deps.queue, message.tenant_id, events);
}

/** Envio de produção sem confirmação no prazo: resultado para o cliente e para a Inbox. */
export async function checkEcho(
  deps: Pick<WebhookConsumerDeps, 'db' | 'queue'>,
  message: EchoCheckMessage,
  now: Date = new Date(),
): Promise<boolean> {
  const [instance] = await deps.db.withTenant(message.tenant_id, (tx) =>
    tx.query<{ project_id: string }>(
      `SELECT project_id FROM instances WHERE tenant_id = $1 AND id = $2 AND mode = 'live'`,
      [message.tenant_id, message.instance_id],
    ),
  );
  if (!instance) return false;
  const webhooks = webhookSink(deps.queue);
  return settleWithoutEcho(
    deps.db,
    {
      async deliver(tx, tenantId, events) {
        await recordInbox(tx, tenantId, events);
        await webhooks.deliver(tx, tenantId, events);
      },
    },
    {
      tenantId: message.tenant_id,
      instanceId: message.instance_id,
      projectId: String(instance.project_id),
      mode: 'live',
    },
    message.provider_message_id,
    now,
  );
}

/**
 * Handler `queue` do Worker. Sem `WEBHOOK_SECRETS_KEY` ou sem a fila configurada, as mensagens
 * voltam para a fila (nada é perdido enquanto o secret não é gravado).
 */
export async function handleWebhookQueue(
  batch: { readonly messages: readonly QueueMessageLike[] },
  env: Env,
  logger: Logger,
  /** Só para o E2E local: `fetch` que leva a entrega a um receptor na máquina do teste. */
  overrides: Pick<DeliverDeps, 'fetch'> = {},
): Promise<void> {
  const secretsKey = usableSecretsKey(env.WEBHOOK_SECRETS_KEY);
  const queue = env.WEBHOOK_DELIVERIES;
  if (!secretsKey || !queue) {
    logger({
      level: 'error',
      event: 'webhook_queue_unconfigured',
      request_id: 'none',
      method: 'QUEUE',
      route: 'webhooks',
      status: 0,
    });
    for (const message of batch.messages) message.retry({ delaySeconds: 60 });
    return;
  }
  const db = createDbFromEnv(env, { max: MAX_CONNECTIONS });
  try {
    await processWebhookMessages(
      { db, queue, secretsKey, logger, sandbox: sandboxFromEnv(env), ...overrides },
      batch.messages,
    );
  } finally {
    await db.end();
  }
}
