// Consumidor da fila `zapet-ingress-events` (F3-02 → F3-03): cada mensagem é uma entrega do
// webhook do fornecedor, já aceita e guardada pelo `apps/ingress`. Aqui ela vira eventos Zapet.
//
// 1. Corpo: na própria mensagem ou, se grande, no R2 (`payload_key`).
// 2. Tenant: pela referência opaca da instância (`instance_ref`), antes de abrir a transação.
// 3. Tradução e estado (dedupe, chats, conexão, Inbox) numa transação do tenant, com a entrega ao
//    destino (`EventSink`) dentro dela: falhou, desfaz tudo e a fila tenta de novo, gerando os
//    mesmos `evt_...` (at-least-once, dedupe pelo `id`, D-93.6).
// 4. Depois do commit, os eventos vão também para o inspetor ao vivo do painel (F2-12), por
//    melhor esforço: falha ali não volta a mensagem para a fila. `instance.connected` também
//    marca como usado o link de conexão que valia e avisa a página aberta dele (F3-05).
// 5. Kill-switch (F6-05, D-142): quedas `logged_out` e trocas de número entram como sinais na
//    mesma transação (idempotentes pelo `evt_...`); havendo sinal novo, a avaliação e a pausa
//    automática rodam depois do commit, por melhor esforço.
// 6. Agente de IA (F8-04, D-138): mensagem recebida numa conversa de número com agente ligado vira
//    execução na fila `zapet-agent-runs` (com atraso, para juntar a sequência), e a resposta do
//    dono pelo celular pausa o agente naquela conversa. Na mesma transação: desfez, nada fica.
// 7. Corpo grande apagado do R2 depois do sucesso (retenção só até o consumo).
//
// Mensagem que nunca vai dar certo (formato errado, instância que não existe mais) é confirmada
// e registrada no log, para não girar na fila. Log só com metadados (D-40).
import { INGRESS_MEDIA_PREFIX, type IngressEvent, type IngressMedia } from '@zapet/contracts';
import { createDbFromEnv, type Db } from '@zapet/db';
import { describeStatusUpdate, readInboundEvents } from '@zapet/provider';
import { createKillSwitch, type KillSwitch } from '../abuse/killswitch.js';
import {
  AGENT_DEBOUNCE_SECONDS,
  type AgentQueue,
  agentQueueFromEnv,
} from '../agents/runtime/queue.js';
import { agentWorkFromEvents } from '../agents/runtime/signals.js';
import { notifyConnectLinks } from '../connect/events.js';
import type { Env } from '../env.js';
import { groupsEnabled } from '../groups/flag.js';
import { recordInbox } from '../inbox/record.js';
import type { LiveNamespace } from '../live/protocol.js';
import { publishLiveEvents } from '../live/publish.js';
import { webhookQueueFromEnv } from '../webhooks/queue.js';
import type { InstanceContext } from './chats.js';
import type { EventsLogger } from './log.js';
import { countingSink, type EventSink, webhookSink } from './sink.js';
import { translate } from './translate.js';

export const INGRESS_QUEUE_NAME = 'zapet-ingress-events';

/** O mínimo do R2 que o consumidor usa (binding `MEDIA_BUCKET`). */
export interface PayloadBucket {
  get(key: string): Promise<{ text(): Promise<string> } | null>;
  delete(key: string): Promise<void>;
}

export interface ConsumerDeps {
  readonly db: Db;
  /** R2 dos corpos grandes; `null` se o binding não existe (corpo grande vira erro e retry). */
  readonly bucket: PayloadBucket | null;
  readonly sink: EventSink;
  readonly logger: EventsLogger;
  /**
   * Inspetor ao vivo do painel (F2-12, binding `LIVE_INSPECTOR`). Recebe os eventos só depois do
   * commit: o painel nunca mostra o que a transação desfez.
   */
  readonly live?: LiveNamespace | undefined;
  /**
   * A conta tem grupos liberados (flag `groups.live`, F8-06)? Liga o `mentions_me` no
   * `message.received` de grupo. Sem a função, desligado.
   */
  readonly groupMentions?: (tenantId: string) => boolean;
  /** Kill-switch (F6-05). Sem ele, os sinais de conexão não são gravados nem avaliados. */
  readonly killSwitch?: KillSwitch | undefined;
  /** Fila do agente de IA (F8-04). Sem ela, o agente não responde nem pausa. */
  readonly agents?: AgentQueue | null | undefined;
}

export type ProcessOutcome =
  | 'processed'
  | 'invalid_message'
  | 'payload_missing'
  | 'unknown_instance'
  | 'test_instance';

/** Uma mensagem da fila. Lança só em falha temporária (banco, R2, destino): aí cabe retry. */
export async function processIngressEvent(
  deps: ConsumerDeps,
  message: unknown,
): Promise<ProcessOutcome> {
  if (!isIngressEvent(message)) {
    deps.logger({ level: 'warn', event: 'events_invalid_message' });
    return 'invalid_message';
  }
  const meta = {
    ingress_id: message.id,
    instance_ref: message.instance_ref,
    provider_event: message.provider_event,
  };

  let payload: unknown = message.payload;
  if (message.payload_key !== undefined) {
    if (!deps.bucket) throw new Error('events: corpo no R2 sem o binding MEDIA_BUCKET');
    const object = await deps.bucket.get(message.payload_key);
    if (!object) {
      // Já consumido numa tentativa anterior (o corpo só sai do R2 depois do sucesso).
      deps.logger({ level: 'warn', event: 'events_payload_missing', ...meta });
      return 'payload_missing';
    }
    payload = parseJson(await object.text());
  }

  const instance = await deps.db.resolveProviderInstance(message.instance_ref);
  if (!instance) {
    deps.logger({ level: 'warn', event: 'events_unknown_instance', ...meta });
    await deleteIfStored(deps, message);
    return 'unknown_instance';
  }
  if (instance.mode !== 'live') {
    // Instância de teste não tem fornecedor (D-26): nada daqui é dela.
    deps.logger({ level: 'warn', event: 'events_test_instance', ...meta });
    await deleteIfStored(deps, message);
    return 'test_instance';
  }

  const ctx: InstanceContext = {
    tenantId: instance.tenantId,
    instanceId: instance.instanceId,
    projectId: instance.projectId,
    mode: instance.mode,
  };
  const inbound = readInboundEvents(payload);
  const result = await deps.db.withTenant(ctx.tenantId, async (tx) => {
    const translated = await translate(tx, ctx, {
      seed: message.id,
      receivedAt: message.received_at,
      events: inbound,
      // Mídia recebida (F3-07): vira `media_id` com o prazo de retenção (D-140, 7 dias de base).
      media: ingressMedia(message),
      // Menção em grupo (F8-06): só para quem tem grupos liberados (D-109).
      groupMentions: deps.groupMentions?.(ctx.tenantId) ?? false,
    });
    // Inbox (F3-06): mensagens e última mensagem da conversa, na mesma transação.
    await recordInbox(tx, ctx.tenantId, translated.events);
    await deps.sink.deliver(tx, ctx.tenantId, translated.events);
    const signals = deps.killSwitch
      ? await deps.killSwitch.recordEvents(tx, ctx.tenantId, translated.events)
      : 0;
    if (deps.agents) {
      const jobs = await agentWorkFromEvents(tx, ctx, translated.events);
      for (const job of jobs) {
        await deps.agents.send(job, { delaySeconds: AGENT_DEBOUNCE_SECONDS });
      }
    }
    return { ...translated, signals };
  });

  if (deps.killSwitch && result.signals > 0) {
    try {
      await deps.killSwitch.evaluate(deps.db, ctx.tenantId);
    } catch (error) {
      // Os sinais já estão gravados: o próximo sinal avalia de novo. A entrega não volta à fila.
      deps.logger({
        level: 'error',
        event: 'events_kill_switch_failed',
        ...meta,
        error_name: error instanceof Error ? error.name : typeof error,
      });
    }
  }

  await publishLiveEvents(deps.live, ctx.tenantId, result.events);
  await notifyConnectLinks(deps.db, deps.live, ctx, result.events);

  for (const code of result.disconnectCodes) {
    deps.logger({ level: 'info', event: 'events_disconnect_code', ...meta, disconnect_code: code });
  }
  const statusHint = result.events.length === 0 ? describeStatusUpdate(payload) : null;
  deps.logger({
    level: 'info',
    event: 'events_processed',
    ...meta,
    count: result.events.length,
    ...(statusHint && { status_hint: statusHint }),
  });
  await deleteIfStored(deps, message);
  return 'processed';
}

/** O mínimo de um lote da fila (`MessageBatch` do Workers). */
export interface IngressBatch {
  readonly messages: readonly {
    readonly body: unknown;
    ack(): void;
    retry(): void;
  }[];
}

/** Handler `queue` da API: uma mensagem por vez; falha temporária volta para a fila. */
export async function handleIngressBatch(batch: IngressBatch, deps: ConsumerDeps): Promise<void> {
  for (const message of batch.messages) {
    try {
      await processIngressEvent(deps, message.body);
      message.ack();
    } catch (error) {
      deps.logger({
        level: 'error',
        event: 'events_failed',
        ...(isIngressEvent(message.body) && {
          ingress_id: message.body.id,
          instance_ref: message.body.instance_ref,
          provider_event: message.body.provider_event,
        }),
        error_name: error instanceof Error ? error.name : typeof error,
      });
      message.retry();
    }
  }
}

/**
 * Handler da fila `zapet-ingress-events` no Worker: banco do env, R2 dos corpos grandes e a
 * entrega da F2-10 (sem ela configurada, os eventos só são contados no log). Uma conexão basta:
 * as mensagens são tratadas uma a uma, e a entrega usa a mesma transação.
 */
export async function handleIngressQueue(
  batch: IngressBatch,
  env: Env,
  logger: EventsLogger,
): Promise<void> {
  const queue = webhookQueueFromEnv(env);
  const db = createDbFromEnv(env, { max: 1 });
  try {
    await handleIngressBatch(batch, {
      db,
      bucket: env.MEDIA_BUCKET ?? null,
      sink: queue ? webhookSink(queue) : countingSink(logger),
      logger,
      live: env.LIVE_INSPECTOR,
      groupMentions: (tenantId) => groupsEnabled(env, tenantId),
      killSwitch: createKillSwitch(),
      agents: agentQueueFromEnv(env),
    });
  } finally {
    await db.end();
  }
}

async function deleteIfStored(deps: ConsumerDeps, message: IngressEvent): Promise<void> {
  if (message.payload_key === undefined || !deps.bucket) return;
  try {
    await deps.bucket.delete(message.payload_key);
  } catch (error) {
    // O evento já foi tratado; o corpo esquecido sai pela regra de ciclo de vida do R2.
    deps.logger({
      level: 'warn',
      event: 'events_payload_delete_failed',
      ingress_id: message.id,
      error_name: error instanceof Error ? error.name : typeof error,
    });
  }
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/** Mídias anunciadas pelo ingress, só as bem formadas (chave em `inbound-media/`). */
function ingressMedia(message: IngressEvent): IngressMedia[] {
  if (!Array.isArray(message.media)) return [];
  return message.media.filter(
    (m): m is IngressMedia =>
      typeof m === 'object' &&
      m !== null &&
      typeof m.index === 'number' &&
      typeof m.key === 'string' &&
      m.key.startsWith(INGRESS_MEDIA_PREFIX) &&
      m.key.length <= 512 &&
      (m.mime_type === undefined || typeof m.mime_type === 'string'),
  );
}

function isIngressEvent(value: unknown): value is IngressEvent {
  if (typeof value !== 'object' || value === null) return false;
  const event = value as Partial<IngressEvent>;
  return (
    event.v === 1 &&
    event.source === 'whatsmiau' &&
    typeof event.id === 'string' &&
    typeof event.instance_ref === 'string' &&
    typeof event.provider_event === 'string' &&
    typeof event.received_at === 'string' &&
    !Number.isNaN(Date.parse(event.received_at)) &&
    (event.payload_key === undefined || typeof event.payload_key === 'string')
  );
}
