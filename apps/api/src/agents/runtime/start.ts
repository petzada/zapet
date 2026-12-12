// Gatilho do agente (F8-04, D-138): `POST /v1/agents/{agent_id}/start`. Fora dele, o agente só
// responde a quem escreveu. A rota confere o que dá para conferir na hora (agente ligado, plano,
// conta, franquia para contato novo) e grava a execução; quem escreve é a fila
// (`zapet-agent-runs`), fora do caminho da requisição. O texto do gatilho (`context`) e o telefone
// ficam na execução só até ela terminar, e nunca vão para log (D-40).
import type { AgentRun } from '@zapet/contracts';
import { type Db, lockPlan } from '@zapet/db';
import { hasFeature } from '@zapet/pricing';
import { ApiError } from '../../errors.js';
import { findChat, type InstanceContext } from '../../events/chats.js';
import { chatIdForPhone } from '../../events/ids.js';
import { toPublicId } from '../../ids.js';
import type { ApiKeyAuth } from '../../keys/middleware.js';
import { normalizeRecipient } from '../../messages/recipient.js';
import { requireAgents } from '../policy.js';
import { findAgentForKey } from '../store.js';
import type { AgentQueue } from './queue.js';
import { canServe } from './usage.js';

export const START_CONTEXT_MAX_LENGTH = 2000;
const IDEMPOTENCY_KEY_MAX_LENGTH = 255;

export interface StartInput {
  readonly to: string;
  readonly context: string;
}

export function parseStart(body: Record<string, unknown>): StartInput {
  const unknown = Object.keys(body).filter((key) => key !== 'to' && key !== 'context');
  if (unknown.length > 0) {
    throw new ApiError('validation_failed', {
      detail: `Campo desconhecido: ${unknown[0]?.slice(0, 40)}.`,
      hint: 'O corpo aceita só `to` e `context`.',
    });
  }
  const context = typeof body.context === 'string' ? body.context.trim() : '';
  if (context === '' || context.length > START_CONTEXT_MAX_LENGTH) {
    throw new ApiError('validation_failed', {
      detail: `O campo \`context\` é obrigatório, com até ${START_CONTEXT_MAX_LENGTH} caracteres.`,
      hint: 'Diga ao agente por que ele vai escrever, ex.: "O pedido 123 saiu para entrega".',
    });
  }
  if (typeof body.to !== 'string' || body.to.trim() === '' || body.to.length > 64) {
    throw new ApiError('validation_failed', {
      detail: 'O campo `to` é obrigatório.',
      hint: 'Envie `to` com o telefone (ex.: "11 99999-9999") ou um `chat_id` recebido num evento.',
    });
  }
  return { to: body.to, context };
}

export interface StartOptions {
  readonly queue: AgentQueue | null;
  /** Flag `agents.runtime` do tenant (regra 9 do PLANO). */
  readonly enabled: boolean;
  readonly idempotencyKey: string | undefined;
}

type RunRow = {
  id: string;
  agent_id: string | null;
  instance_id: string;
  chat_id: string;
  status: AgentRun['status'];
  created_at: Date | string;
};

export async function startAgentRun(
  db: Db,
  auth: ApiKeyAuth,
  agentId: string,
  input: StartInput,
  options: StartOptions,
): Promise<AgentRun> {
  const key = options.idempotencyKey?.trim();
  if (key !== undefined && (key === '' || key.length > IDEMPOTENCY_KEY_MAX_LENGTH)) {
    throw new ApiError('invalid_request', {
      detail: `A Idempotency-Key precisa ter de 1 a ${IDEMPOTENCY_KEY_MAX_LENGTH} caracteres.`,
      hint: 'Use um id seu, ex.: o id do pedido que disparou o gatilho.',
    });
  }
  const to = normalizeRecipient(input.to);

  const { row, queued } = await db.withTenant(auth.tenantId, async (tx) => {
    const agent = await findAgentForKey(tx, auth, agentId);
    const snap = await lockPlan(tx, auth.tenantId);
    const plan = snap?.state.plan ?? null;
    requireAgents(plan);
    if (agent.mode !== 'live') {
      throw new ApiError('validation_failed', {
        detail: 'O agente de teste não conversa com contatos: o gatilho vale só em produção.',
        hint: 'Use um agente num número de produção, com a key zp_live_.',
      });
    }
    if (auth.tenantStatus === 'suspended') {
      // Faixa neutra (D-87), como no envio.
      throw new ApiError('account_suspended', {
        detail: 'A conta está suspensa: o envio por instâncias de produção está parado.',
        hint: 'Fale com o suporte pelo painel para revisar a conta.',
      });
    }
    if (agent.status !== 'enabled' || agent.instance_id === null) {
      throw new ApiError('validation_failed', {
        detail: `O agente precisa estar ligado num número para começar uma conversa (status: ${agent.status}).`,
        hint: 'Ligue o agente com PATCH /v1/agents/{agent_id} e {"enabled": true}.',
      });
    }
    if (!hasFeature(plan, 'multi_agent')) {
      // Sem vários agentes por número, só o agente ligado mais antigo atende (D-135, D-137).
      const [first] = await tx.query<{ id: string }>(
        `SELECT id FROM agents
          WHERE tenant_id = $1 AND instance_id = $2 AND status = 'enabled'
          ORDER BY created_at, id LIMIT 1`,
        [auth.tenantId, agent.instance_id],
      );
      if (first && first.id !== agent.id) {
        throw new ApiError('plan_upgrade_required', {
          detail: 'O seu plano tem um agente por número, e este número já é atendido por outro.',
          hint: 'Vários agentes por número vêm a partir do Agentes 3. Mude no painel, em Plano.',
        });
      }
    }
    if (!options.enabled || !options.queue) {
      throw new ApiError('provider_unavailable', {
        detail: 'A execução do agente ainda não está disponível para esta conta.',
        hint: 'Tente de novo mais tarde.',
      });
    }

    const ctx: InstanceContext = {
      tenantId: auth.tenantId,
      instanceId: agent.instance_id,
      projectId: agent.project_id,
      mode: 'live',
    };
    let chatId: string;
    let phone: string | null = null;
    if (to.kind === 'chat') {
      const chat = await findChat(tx, ctx, to.chatId);
      if (!chat) {
        throw new ApiError('not_found', {
          detail: 'Essa conversa não existe no número do agente.',
          hint: 'Use um `chat_id` de um evento desse número, ou o telefone do contato.',
        });
      }
      if (chat.chat.type !== 'user') {
        throw new ApiError('validation_failed', {
          detail: 'O agente só começa conversa individual, não em grupo.',
          hint: 'Use o telefone ou o `chat_id` de um contato.',
        });
      }
      chatId = chat.chat.chat_id;
    } else {
      phone = to.phone;
      chatId = await chatIdForPhone(agent.instance_id, phone);
    }

    const allowed = await canServe(tx, {
      tenantId: auth.tenantId,
      plan,
      instanceId: agent.instance_id,
      chatId,
      at: new Date(),
    });
    if (!allowed.ok) {
      throw new ApiError('plan_upgrade_required', {
        detail: `A franquia de clientes atendidos do mês acabou (${allowed.usage?.served ?? 0} de ${allowed.usage?.included ?? 0}, com a tolerância).`,
        hint: 'Suba de plano no painel, em Plano, ou espere o mês que vem. O número, a API e o MCP seguem funcionando.',
      });
    }

    const triggerKey = `start:${agent.id}:${key ?? crypto.randomUUID()}`;
    const [inserted] = await tx.query<RunRow>(
      `INSERT INTO agent_runs
         (tenant_id, agent_id, instance_id, chat_id, kind, trigger_key, context, recipient_phone)
       VALUES ($1, $2, $3, $4, 'start', $5, $6, $7)
       ON CONFLICT (instance_id, trigger_key) DO NOTHING
       RETURNING id, agent_id, instance_id, chat_id, status, created_at`,
      [auth.tenantId, agent.id, agent.instance_id, chatId, triggerKey, input.context, phone],
    );
    if (inserted) return { row: inserted, queued: true };
    // Repetição com a mesma Idempotency-Key: a mesma execução, sem escrever de novo.
    const [existing] = await tx.query<RunRow>(
      `SELECT id, agent_id, instance_id, chat_id, status, created_at FROM agent_runs
        WHERE tenant_id = $1 AND instance_id = $2 AND trigger_key = $3`,
      [auth.tenantId, agent.instance_id, triggerKey],
    );
    if (!existing) throw new Error('agents: execução do gatilho sumiu');
    return { row: existing, queued: existing.status === 'queued' };
  });

  if (queued && options.queue) {
    // Reenfileirar uma execução já na fila é inofensivo: ela é única no banco.
    await options.queue.send({ v: 1, kind: 'start', tenant_id: auth.tenantId, run_id: row.id });
  }
  return runBody(row);
}

function runBody(row: RunRow): AgentRun {
  return {
    id: toPublicId('arun', row.id),
    agent_id: toPublicId('agt', String(row.agent_id)),
    instance_id: toPublicId('inst', row.instance_id),
    chat_id: row.chat_id,
    status: row.status,
    created_at: new Date(row.created_at).toISOString(),
  };
}
