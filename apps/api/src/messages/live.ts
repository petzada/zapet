// Envio de produção (F2-07 sobre a F3): o `LiveSender` real da rota de envio, usado pela API
// pública, pelo Playground e pelo MCP.
//
// - Flag `instances.live` (D-109) e secrets do fornecedor; faltando um, `503` como antes.
// - `chat_id` de grupo só com a flag `groups.live`, a mesma das rotas de grupos (F8-06).
// - Depois do aceite do fornecedor: grava o envio à espera do eco, o conteúdo na Inbox e agenda a
//   conferência dos 60 s (D-122.3). Com conexão própria e curta: o envio lento termina depois da
//   resposta `202`, quando a conexão da requisição já fechou.
//
// Nada aqui loga telefone ou conteúdo (D-40).
import { connectionStringFromEnv, createDb, type Db, openSql } from '@zapet/db';
import type { ProviderAlert } from '@zapet/provider';
import type { Env } from '../env.js';
import { ApiError } from '../errors.js';
import { findChat, type InstanceContext } from '../events/chats.js';
import { outgoingRecorder } from '../events/outgoing.js';
import { groupsEnabled } from '../groups/flag.js';
import {
  type LiveProviderFactory,
  liveInstancesEnabled,
  whatsMiauFromEnv,
} from '../instances/live.js';
import { consoleLogger } from '../log.js';
import { requestEchoCheck, type WebhookQueue, webhookQueueFromEnv } from '../webhooks/queue.js';
import { findLiveMessage } from './operations.js';
import type { LiveSender } from './send.js';

export interface LiveSenderOptions {
  /** Banco da requisição, para resolver `chat_id` e `message_id` antes do envio. */
  readonly db: Db;
  readonly provider?: LiveProviderFactory | undefined;
  readonly onProviderAlert?: ((alert: ProviderAlert) => void) | undefined;
  /** Fila da conferência do eco. Padrão: a do Worker; `null` desliga. */
  readonly queue?: WebhookQueue | null | undefined;
}

export function liveSenderFromEnv(env: Env, options: LiveSenderOptions): LiveSender {
  const { db } = options;
  return {
    provider: (_instance, auth) =>
      liveInstancesEnabled(env, auth.tenantId)
        ? (options.provider ?? whatsMiauFromEnv)(env, options.onProviderAlert ?? logAlert)
        : null,

    async resolveChat(auth, instance, chatId) {
      const ctx: InstanceContext = {
        tenantId: auth.tenantId,
        instanceId: instance.id,
        projectId: instance.projectId,
        mode: instance.mode,
      };
      const found = await db.withTenant(auth.tenantId, (tx) => findChat(tx, ctx, chatId));
      if (!found) return null;
      if (found.chat.type === 'group' && !groupsEnabled(env, auth.tenantId)) {
        throw new ApiError('provider_unavailable', {
          detail: 'O envio para grupos ainda não está disponível nesta conta.',
          hint: 'Envie para um número, ou fale com o suporte para liberar grupos.',
        });
      }
      return { recipient: { address: found.address }, chat: found.chat };
    },

    async resolveMessage(auth, instance, messageId) {
      const found = await findLiveMessage(db, auth, instance, messageId);
      return found && !found.deleted ? found.key.providerMessageId : null;
    },

    async registerOutgoing(auth, instance, registration) {
      try {
        const own = createDb({ sql: openSql(connectionStringFromEnv(env), 1) });
        try {
          await outgoingRecorder(() => own)(auth, instance, registration);
        } finally {
          await own.end().catch(() => undefined);
        }
        const queue = options.queue === undefined ? webhookQueueFromEnv(env) : options.queue;
        if (queue) {
          await requestEchoCheck(queue, auth.tenantId, instance.id, registration.providerMessageId);
        }
      } catch (error) {
        // O envio já aconteceu: a resposta não muda, mas a falha precisa aparecer no log.
        consoleLogger({
          level: 'error',
          event: 'message_register_failed',
          request_id: 'none',
          method: 'POST',
          route: '/v1/instances/:id/messages',
          status: 0,
          error_name: error instanceof Error ? error.name : typeof error,
        });
      }
    },
  };
}

function logAlert(alert: ProviderAlert): void {
  consoleLogger({
    level: 'error',
    event: `provider_${alert.kind}`,
    request_id: 'none',
    method: 'POST',
    route: '/v1/instances/:id/messages',
    status: 0,
  });
}
