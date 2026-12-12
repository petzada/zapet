// Execução do agente de IA (F8-04, D-37, D-132, D-136, D-138): consome a fila `zapet-agent-runs`
// e responde pelo número no modelo da linha Agentes. O LLM pede, o servidor decide: tudo o que é
// regra (plano, roteamento, ferramentas, franquia, pausa, horário) é conferido aqui, a cada uso,
// contra o estado de AGORA (depois de um downgrade, vale o plano novo, D-137).
//
// Uma execução em quatro passos, cada um na sua transação curta (a chamada ao modelo e o envio ao
// fornecedor ficam fora de transação):
//
// 1. Reserva: a execução é única por mensagem recebida (`agent_runs`, `UNIQUE (instance_id,
//    trigger_key)`), com um prazo de posse (`lease_until`). A mesma mensagem nunca é respondida
//    duas vezes, nem com a fila repetindo a entrega. Na resposta, só segue a execução da última
//    mensagem recebida da conversa: as anteriores da sequência saem sem nada a fazer, e a
//    resposta cobre todas (as mensagens chegam juntas no histórico).
// 2. Decisão: plano, agente da conversa (roteamento), pausa por transbordo, horário, modelo,
//    fornecedor e a franquia de clientes atendidos (D-136, com a parada em 120%).
// 3. Modelo: até `AGENT_MAX_MODEL_CALLS` chamadas (ida e volta das ferramentas); os tokens vão
//    para o uso do mês do tenant.
// 4. Envio: confere de novo (o dono pode ter respondido pelo celular enquanto o modelo pensava),
//    marca `sending` e só então chama o fornecedor. Daí em diante nunca há reenvio (o fornecedor
//    não tem idempotência, D-122.3): falha vira `failed`.
//
// Nada de conteúdo de mensagem, instruções, telefone nem texto do modelo em log (D-40): só ids,
// contagens e códigos. Conta suspensa (kill-switch, D-142) não responde.

import type Anthropic from '@anthropic-ai/sdk';
import type { AgentRouting, AgentSchedule, AgentTool } from '@zapet/contracts';
import { type Db, loadPlan, type TenantTx } from '@zapet/db';
import { isEmailError, isRetryable, type Mailer } from '@zapet/emails';
import {
  aiAllowance,
  getPlan,
  hasFeature,
  type PlanId,
  type SelfServePlanId,
} from '@zapet/pricing';
import type { OutgoingMessage, Provider } from '@zapet/provider';
import type { KillSwitch } from '../../abuse/killswitch.js';
import { findChat, type InstanceContext } from '../../events/chats.js';
import { messageIdFor } from '../../events/ids.js';
import { registerOutgoing } from '../../events/outgoing.js';
import { toPublicId } from '../../ids.js';
import { randomId } from '../../sandbox/engine.js';
import type { CalendarApi, GoogleOAuth } from '../tools/calendar.js';
import {
  loadIntegrations,
  type RuntimeIntegrations,
  runtimeIntegrations,
} from '../tools/integrations.js';
import { hasKnowledge } from '../tools/knowledge.js';
import { readyTools, ToolRunner, toolDefinitions } from '../tools/registry.js';
import {
  type AgentModel,
  isPermanentModelError,
  type ModelChoice,
  type ModelRequest,
  modelFor,
} from './model.js';
import {
  AGENT_HISTORY_LIMIT,
  AGENT_MAX_MODEL_CALLS,
  buildRequest,
  type HistoryMessage,
  replyText,
} from './prompt.js';
import { type AgentQueueMessage, isAgentQueueMessage } from './queue.js';
import { allowedTools, inSchedule, pickAgent, type RuntimeAgent } from './routing.js';
import { AGENT_HANDOFF_PAUSE_HOURS } from './signals.js';
import {
  type ModelTokens,
  nextMonthStart,
  recordModelUsage,
  releaseClient,
  releaseWarning,
  reserveClient,
  usageMonth,
  type WarningLevel,
} from './usage.js';

/**
 * Posse de uma execução: depois disso, outra entrega da fila pode retomá-la. Cobre o pior caso
 * das chamadas ao modelo (`AGENT_MAX_MODEL_CALLS` × (1 + novas tentativas do SDK) × timeout)
 * mais as ferramentas (sistema do cliente e Google, 8 s cada, com limite de usos por execução).
 */
export const AGENT_LEASE_SECONDS = 420;
/** Tentativas de uma execução antes de desistir (`failed`). */
export const AGENT_MAX_ATTEMPTS = 5;

export interface AgentLogEntry {
  readonly level: 'info' | 'warn' | 'error';
  readonly event: string;
  readonly tenant_id?: string;
  readonly instance_id?: string;
  readonly run_id?: string;
  readonly kind?: 'reply' | 'start';
  readonly status?: string;
  readonly outcome?: string;
  readonly model_calls?: number;
  readonly input_tokens?: number;
  readonly output_tokens?: number;
  readonly warning?: WarningLevel;
  readonly error_name?: string;
  readonly error_code?: string;
  /** Ferramenta pedida pelo modelo (nome) e o código do resultado; nunca entrada nem saída. */
  readonly tool?: string;
}

export type AgentLogger = (entry: AgentLogEntry) => void;

export const consoleAgentLogger: AgentLogger = (entry) => {
  // biome-ignore lint/suspicious/noConsole: os Workers Logs leem o console do Worker.
  console.log(JSON.stringify(entry));
};

export interface AgentRuntimeDeps {
  readonly db: Db;
  /** Cliente do modelo; `null` sem `ANTHROPIC_API_KEY`: o agente não responde. */
  readonly model: AgentModel | null;
  readonly models: ModelChoice;
  /** Fornecedor do número; `null` sem a configuração: o agente não responde. */
  readonly provider: Provider | null;
  /** Flag por tenant (regra 9 do PLANO): só o tenant interno até a prova real. */
  readonly enabledFor: (tenantId: string) => boolean;
  /** E-mail dos avisos de 80% e 100% da franquia; `null` sem configuração. */
  readonly mailer: Mailer | null;
  readonly killSwitch?: KillSwitch | undefined;
  /** `AGENT_SECRETS_KEY` (abre os tokens das integrações, F8-05); `null` sem ela. */
  readonly secretsKey?: string | null;
  /** `fetch` das ferramentas que saem para a internet (sistema do cliente). Padrão: global. */
  readonly fetch?: typeof fetch;
  /** Google Agenda (OAuth e API); `null` sem o cliente do Google configurado. */
  readonly calendar?: { readonly api: CalendarApi; readonly oauth: GoogleOAuth } | null;
  /** Flag `agents.google_calendar` por tenant (regra 9): só o tenant interno até a prova. */
  readonly calendarEnabledFor?: (tenantId: string) => boolean;
  readonly logger: AgentLogger;
  readonly now?: () => Date;
}

/** Falha temporária: a fila tenta de novo mais tarde. */
export class AgentRetryLater extends Error {
  override readonly name = 'AgentRetryLater';
}

export type AgentRunResult =
  | { readonly status: 'invalid' | 'superseded' | 'duplicate' }
  | {
      readonly status: 'replied' | 'skipped' | 'failed';
      readonly runId: string;
      readonly outcome: string | null;
    };

type RunRow = {
  id: string;
  agent_id: string | null;
  instance_id: string;
  chat_id: string;
  kind: 'reply' | 'start';
  trigger_key: string;
  status: string;
  lease_until: Date | string | null;
  attempts: number;
  context: string | null;
  recipient_phone: string | null;
};

type InstanceRow = {
  id: string;
  project_id: string;
  mode: 'live' | 'test';
  provider_instance_name: string | null;
  inbox_enabled: boolean;
  tenant_status: 'active' | 'suspended';
};

type Claimed = { readonly run: RunRow; readonly instance: InstanceRow };

const RUN_COLUMNS = `id, agent_id, instance_id, chat_id, kind, trigger_key, status, lease_until,
  attempts, context, recipient_phone`;

/** Uma mensagem da fila. Lança `AgentRetryLater` (ou erro de banco) quando cabe retry. */
export async function processAgentMessage(
  deps: AgentRuntimeDeps,
  body: unknown,
): Promise<AgentRunResult> {
  if (!isAgentQueueMessage(body)) {
    deps.logger({ level: 'warn', event: 'agents_invalid_message' });
    return { status: 'invalid' };
  }
  const now = deps.now?.() ?? new Date();
  const claim = await deps.db.withTenant(body.tenant_id, (tx) => claimRun(tx, body, now));
  if ('status' in claim) return claim;
  try {
    return await execute(deps, body.tenant_id, claim, now);
  } catch (error) {
    // Devolve a posse para a próxima entrega da fila retomar já.
    await deps.db
      .withTenant(body.tenant_id, (tx) =>
        tx.query(
          `UPDATE agent_runs SET lease_until = NULL
            WHERE tenant_id = $1 AND id = $2 AND status = 'queued'`,
          [body.tenant_id, claim.run.id],
        ),
      )
      .catch(() => undefined);
    throw error;
  }
}

// ---------------------------------------------------------------------------------------------
// 1. Reserva

async function claimRun(
  tx: TenantTx,
  message: AgentQueueMessage,
  now: Date,
): Promise<Claimed | AgentRunResult> {
  let run: RunRow | undefined;
  if (message.kind === 'reply') {
    const [own] = await tx.query('SELECT 1 FROM instances WHERE tenant_id = $1 AND id = $2', [
      message.tenant_id,
      message.instance_id,
    ]);
    if (!own) return { status: 'invalid' };
    let latest: { id: string } | undefined;
    if (await isGroupChat(tx, message.tenant_id, message.instance_id, message.chat_id)) {
      // Grupo: responde à menção que agendou a execução. As outras mensagens do grupo (de outras
      // pessoas, sem menção) não juntam nem cancelam a resposta.
      [latest] = await tx.query<{ id: string }>(
        `SELECT id FROM inbox_messages
          WHERE tenant_id = $1 AND instance_id = $2 AND chat_id = $3 AND id = $4 AND NOT from_me
          LIMIT 1`,
        [message.tenant_id, message.instance_id, message.chat_id, message.message_id],
      );
    } else {
      // Só a última mensagem recebida da conversa responde (a sequência junta numa resposta).
      [latest] = await tx.query<{ id: string }>(
        `SELECT id FROM inbox_messages
          WHERE tenant_id = $1 AND instance_id = $2 AND chat_id = $3 AND NOT from_me
          ORDER BY created_at DESC, id DESC
          LIMIT 1`,
        [message.tenant_id, message.instance_id, message.chat_id],
      );
      if (latest && latest.id !== message.message_id) return { status: 'superseded' };
    }
    await tx.query(
      `INSERT INTO agent_runs (tenant_id, instance_id, chat_id, kind, trigger_key)
       VALUES ($1, $2, $3, 'reply', $4)
       ON CONFLICT (instance_id, trigger_key) DO NOTHING`,
      [message.tenant_id, message.instance_id, message.chat_id, message.message_id],
    );
    [run] = await tx.query<RunRow>(
      `SELECT ${RUN_COLUMNS} FROM agent_runs
        WHERE tenant_id = $1 AND instance_id = $2 AND trigger_key = $3
        FOR UPDATE`,
      [message.tenant_id, message.instance_id, message.message_id],
    );
    if (run && !latest) {
      // Sem a mensagem na Inbox (desligada no número, ou fora dela): não há o que responder.
      await finish(tx, message.tenant_id, run.id, 'skipped', 'inbox_unavailable');
      return { status: 'skipped', runId: run.id, outcome: 'inbox_unavailable' };
    }
  } else {
    [run] = await tx.query<RunRow>(
      `SELECT ${RUN_COLUMNS} FROM agent_runs WHERE tenant_id = $1 AND id = $2 FOR UPDATE`,
      [message.tenant_id, message.run_id],
    );
  }
  if (run?.status !== 'queued') return { status: 'duplicate' };
  if (run.lease_until !== null && new Date(run.lease_until).getTime() > now.getTime()) {
    // Outra entrega está com ela agora; se morrer, a posse vence e a fila tenta de novo.
    throw new AgentRetryLater('agents: execução em andamento');
  }
  if (run.attempts >= AGENT_MAX_ATTEMPTS) {
    await finish(tx, message.tenant_id, run.id, 'failed', 'too_many_attempts');
    // Nada saiu: o contato não conta na franquia (se nenhuma outra execução respondeu a ele).
    await releaseClient(tx, {
      tenantId: message.tenant_id,
      instanceId: run.instance_id,
      chatId: run.chat_id,
      runId: run.id,
      at: now,
    });
    return { status: 'failed', runId: run.id, outcome: 'too_many_attempts' };
  }
  await tx.query(
    `UPDATE agent_runs
        SET lease_until = $3::timestamptz + make_interval(secs => $4), attempts = attempts + 1
      WHERE tenant_id = $1 AND id = $2`,
    [message.tenant_id, run.id, now, AGENT_LEASE_SECONDS],
  );
  const [instance] = await tx.query<InstanceRow>(
    `SELECT i.id, i.project_id, i.mode, i.provider_instance_name, i.inbox_enabled,
            t.status AS tenant_status
       FROM instances i JOIN tenants t ON t.id = i.tenant_id
      WHERE i.tenant_id = $1 AND i.id = $2`,
    [message.tenant_id, run.instance_id],
  );
  if (!instance) {
    await finish(tx, message.tenant_id, run.id, 'skipped', 'instance_gone');
    return { status: 'skipped', runId: run.id, outcome: 'instance_gone' };
  }
  return { run, instance };
}

// ---------------------------------------------------------------------------------------------
// 2 a 4

type Decision =
  | { readonly skip: string }
  | {
      readonly skip: null;
      readonly agent: RuntimeAgent;
      readonly plan: PlanId;
      readonly model: string;
      readonly tools: AgentTool[];
      readonly integrations: RuntimeIntegrations;
      readonly contactPhone: string | null;
      readonly history: HistoryMessage[];
      readonly warnings: readonly WarningLevel[];
    };

async function execute(
  deps: AgentRuntimeDeps,
  tenantId: string,
  { run, instance }: Claimed,
  now: Date,
): Promise<AgentRunResult> {
  const ctx: InstanceContext = {
    tenantId,
    instanceId: instance.id,
    projectId: instance.project_id,
    mode: instance.mode,
  };
  const base = {
    tenant_id: tenantId,
    instance_id: instance.id,
    run_id: toPublicId('arun', run.id),
    kind: run.kind,
  };
  const skip = async (outcome: string): Promise<AgentRunResult> => {
    await deps.db.withTenant(tenantId, (tx) => finish(tx, tenantId, run.id, 'skipped', outcome));
    deps.logger({
      level: 'info',
      event: 'agents_run_finished',
      ...base,
      status: 'skipped',
      outcome,
    });
    return { status: 'skipped', runId: run.id, outcome };
  };

  // Configuração antes de tudo: sem ela, nem a franquia é tocada.
  if (instance.mode !== 'live' || !instance.provider_instance_name) return skip('not_live');
  if (instance.tenant_status === 'suspended') return skip('account_suspended');
  if (!deps.enabledFor(tenantId)) return skip('runtime_disabled');
  if (!deps.provider) {
    deps.logger({ level: 'warn', event: 'agents_provider_unconfigured', ...base });
    return skip('provider_unavailable');
  }
  const snapshot = await loadPlan(deps.db, tenantId);
  const plan = snapshot?.state.plan ?? null;
  const chosen = plan ? modelFor(deps.models, plan) : { model: null, premiumMissing: false };
  if (!deps.model || (plan !== null && !chosen.model)) {
    // Sem a chave ou o modelo, o agente não responde; o fluxo de mensagens segue igual.
    deps.logger({ level: 'warn', event: 'agents_model_unconfigured', ...base });
    return skip('model_unconfigured');
  }
  if (chosen.premiumMissing) {
    deps.logger({ level: 'warn', event: 'agents_premium_model_unconfigured', ...base });
  }

  const decision = await deps.db.withTenant(tenantId, (tx) =>
    decide(tx, {
      tenantId,
      run,
      plan,
      model: chosen.model,
      now,
      secretsKey: Boolean(deps.secretsKey),
      calendarEnabled: Boolean(deps.calendar) && (deps.calendarEnabledFor?.(tenantId) ?? false),
    }),
  );
  if (decision.skip !== null) return skip(decision.skip);
  if (decision.warnings.length > 0) {
    await sendWarnings(deps, tenantId, decision.plan, usageMonth(now), decision.warnings);
  }

  // 3. Modelo, fora de transação.
  const request = buildRequest({
    model: decision.model,
    instructions: decision.agent.instructions,
    tools: toolDefinitions(decision.tools, decision.integrations),
    history: decision.history,
    trigger: run.kind === 'start' ? (run.context ?? '') : null,
  });
  const tokens = emptyTokens();
  const model = deps.model as AgentModel;
  const runner = new ToolRunner({
    db: deps.db,
    tenantId,
    instanceId: instance.id,
    chatId: run.chat_id,
    agentId: decision.agent.id,
    plan: decision.plan,
    offered: decision.tools,
    integrations: decision.integrations,
    contactPhone: decision.contactPhone,
    secretsKey: deps.secretsKey ?? null,
    fetch: deps.fetch ?? ((input, init) => fetch(input, init)),
    calendar: deps.calendar ?? null,
    now: () => deps.now?.() ?? new Date(),
    log: (tool, outcome) =>
      deps.logger({ level: 'info', event: 'agents_tool_used', ...base, tool, outcome }),
  });
  let loop: ModelLoopResult;
  try {
    loop = await runModelLoop(model, request, runner, tokens);
  } catch (error) {
    await saveUsage(deps, tenantId, now, tokens);
    deps.logger({
      level: 'error',
      event: 'agents_model_failed',
      ...base,
      error_name: errorName(error),
    });
    if (isPermanentModelError(error)) {
      await deps.db.withTenant(tenantId, async (tx) => {
        await finish(tx, tenantId, run.id, 'failed', 'model_error');
        // Nada saiu: a falha definitiva não consome a franquia.
        await releaseClient(tx, {
          tenantId,
          instanceId: run.instance_id,
          chatId: run.chat_id,
          runId: run.id,
          at: now,
        });
      });
      return { status: 'failed', runId: run.id, outcome: 'model_error' };
    }
    throw new AgentRetryLater('agents: modelo indisponível');
  }
  const { text, handoff, refused, truncated } = loop;
  await saveUsage(deps, tenantId, now, tokens);
  const metrics = {
    model_calls: tokens.calls,
    input_tokens: tokens.input,
    output_tokens: tokens.output,
  };

  // 4. Envio.
  const prepared = await deps.db.withTenant(tenantId, (tx) =>
    prepareSend(tx, { ctx, run, text, handoff, refused, truncated, now }),
  );
  if ('outcome' in prepared) {
    deps.logger({
      level: 'info',
      event: 'agents_run_finished',
      ...base,
      ...metrics,
      status: 'skipped',
      outcome: prepared.outcome,
    });
    return { status: 'skipped', runId: run.id, outcome: prepared.outcome };
  }

  const outgoing: OutgoingMessage = {
    to: prepared.to,
    content: { type: 'text', text },
  };
  let sent: Awaited<ReturnType<Provider['send']>>;
  try {
    sent = await deps.provider.send(instance.provider_instance_name, outgoing);
  } catch (error) {
    await deps.db.withTenant(tenantId, (tx) =>
      finish(tx, tenantId, run.id, 'failed', 'send_failed'),
    );
    deps.logger({
      level: 'error',
      event: 'agents_send_failed',
      ...base,
      ...metrics,
      error_name: errorName(error),
    });
    return { status: 'failed', runId: run.id, outcome: 'send_failed' };
  }

  await deps.db.withTenant(tenantId, (tx) =>
    recordReply(tx, {
      ctx,
      run,
      messageId: prepared.messageId,
      providerMessageId: sent.providerMessageId,
      text,
      inbox: instance.inbox_enabled,
      tokens,
      at: new Date(sent.acceptedAt),
    }),
  );
  if (deps.killSwitch) {
    // Nunca lança (D-142): o sinal do envio entra como o de qualquer envio de produção.
    await deps.killSwitch.afterSend(deps.db, {
      tenantId,
      instanceId: instance.id,
      chat: { chat_id: run.chat_id, type: prepared.chatType },
      content: outgoing.content,
      source: 'api',
    });
  }
  deps.logger({
    level: 'info',
    event: 'agents_run_finished',
    ...base,
    ...metrics,
    status: 'replied',
    ...(handoff && { outcome: 'handoff' }),
  });
  return { status: 'replied', runId: run.id, outcome: handoff ? 'handoff' : null };
}

/** Contagem de chamadas e tokens de uma execução (vai para o uso do mês). */
export interface TokenCount {
  calls: number;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

export function emptyTokens(): TokenCount {
  return { calls: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
}

export interface ModelLoopResult {
  /** Texto final para o contato; vazio em recusa ou resposta cortada. */
  readonly text: string;
  readonly handoff: boolean;
  readonly refused: boolean;
  readonly truncated: boolean;
}

/**
 * Conversa com o modelo: até `AGENT_MAX_MODEL_CALLS` chamadas, com a ida e volta das ferramentas
 * pelo `runner` (o servidor decide cada uma). Soma o uso em `tokens` a cada resposta, inclusive
 * quando uma chamada falha no meio (quem chama grava o que foi gasto). Usada pela execução da
 * fila e pelo teste do agente no sandbox (MCP, F8-07), que nada envia.
 */
export async function runModelLoop(
  model: AgentModel,
  request: ModelRequest,
  runner: Pick<ToolRunner, 'run'>,
  tokens: TokenCount,
): Promise<ModelLoopResult> {
  let text = '';
  let handoff = false;
  let messages = request.messages;
  for (let call = 0; call < AGENT_MAX_MODEL_CALLS; call += 1) {
    const response = await model.complete({ ...request, messages });
    addUsage(tokens, response.usage);
    if (response.stop_reason === 'refusal') {
      return { text: '', handoff, refused: true, truncated: false };
    }
    if (response.stop_reason === 'max_tokens') {
      // Resposta cortada no meio: melhor não mandar meia frase ao contato.
      return { text: '', handoff, refused: false, truncated: true };
    }
    text = replyText(response);
    if (response.stop_reason !== 'tool_use') break;
    // Todos os resultados numa mensagem só (chamadas em paralelo), na ordem dos pedidos.
    // O servidor decide cada uma (tools/registry.ts): ferramenta não oferecida não roda.
    const results: Anthropic.ToolResultBlockParam[] = [];
    for (const block of response.content) {
      if (block.type !== 'tool_use') continue;
      const outcome = await runner.run(block);
      if (outcome.handoff) handoff = true;
      results.push(outcome.result);
    }
    messages = [
      ...messages,
      { role: 'assistant', content: response.content },
      { role: 'user', content: results },
    ];
  }
  return { text, handoff, refused: false, truncated: false };
}

async function decide(
  tx: TenantTx,
  input: {
    readonly tenantId: string;
    readonly run: RunRow;
    readonly plan: PlanId | null;
    readonly model: string | null;
    readonly now: Date;
    readonly secretsKey: boolean;
    readonly calendarEnabled: boolean;
  },
): Promise<Decision> {
  const { tenantId, run, plan, now } = input;
  if (plan === null || !hasFeature(plan, 'agent') || !input.model) return { skip: 'plan' };
  const enabled = (
    await tx.query<{
      id: string;
      name: string;
      instructions: string;
      schedule: AgentSchedule | null;
      tools: AgentTool[];
      routing: AgentRouting | null;
      created_at: Date | string;
    }>(
      `SELECT id, name, instructions, schedule, tools, routing, created_at FROM agents
        WHERE tenant_id = $1 AND instance_id = $2 AND mode = 'live' AND status = 'enabled'
        ORDER BY created_at, id`,
      [tenantId, run.instance_id],
    )
  ).map(
    (row): RuntimeAgent => ({
      id: row.id,
      name: row.name,
      instructions: row.instructions,
      schedule: row.schedule,
      tools: row.tools,
      routing: row.routing,
      createdAt: new Date(row.created_at),
    }),
  );
  const [conversation] = await tx.query<{
    agent_id: string | null;
    paused_until: Date | string | null;
  }>(
    `SELECT agent_id, paused_until FROM agent_conversations
      WHERE tenant_id = $1 AND instance_id = $2 AND chat_id = $3
      FOR UPDATE`,
    [tenantId, run.instance_id, run.chat_id],
  );
  if (isPaused(conversation?.paused_until ?? null, now)) return { skip: 'paused' };

  const history = (
    await tx.query<{ from_me: boolean; type: string; content: Record<string, unknown> | null }>(
      `SELECT from_me, type, content FROM inbox_messages
        WHERE tenant_id = $1 AND instance_id = $2 AND chat_id = $3 AND deleted_at IS NULL
        ORDER BY created_at DESC, id DESC
        LIMIT $4`,
      [tenantId, run.instance_id, run.chat_id, AGENT_HISTORY_LIMIT],
    )
  )
    .reverse()
    .map((row) => ({ fromMe: row.from_me, type: row.type, content: row.content }));

  let agent: RuntimeAgent | null;
  if (run.kind === 'start') {
    // Gatilho: o agente pedido, se ainda ligado e se o plano de hoje deixa ele atender sozinho
    // no número (sem vários agentes, só o mais antigo responde).
    agent = enabled.find((a) => a.id === run.agent_id) ?? null;
    if (!agent) return { skip: 'agent_disabled' };
    if (!hasFeature(plan, 'multi_agent') && enabled[0]?.id !== agent.id) return { skip: 'plan' };
  } else {
    const lastText = [...history].reverse().find((m) => !m.fromMe && m.type === 'text');
    agent = pickAgent({
      plan,
      enabled,
      stickyId: conversation?.agent_id ?? null,
      text: typeof lastText?.content?.text === 'string' ? lastText.content.text : '',
      at: now,
    });
    if (!agent) return { skip: 'no_agent' };
    if (agent.schedule !== null && !inSchedule(agent.schedule, now)) return { skip: 'off_hours' };
  }

  const reservation = await reserveClient(tx, {
    tenantId,
    plan,
    instanceId: run.instance_id,
    chatId: run.chat_id,
    at: now,
  });
  if (!reservation.ok) return { skip: 'allowance_exhausted' };

  await tx.query(
    `INSERT INTO agent_conversations (tenant_id, instance_id, chat_id, agent_id)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (instance_id, chat_id) DO UPDATE
       SET agent_id = EXCLUDED.agent_id, updated_at = now()`,
    [tenantId, run.instance_id, run.chat_id, agent.id],
  );
  await tx.query('UPDATE agent_runs SET agent_id = $3 WHERE tenant_id = $1 AND id = $2', [
    tenantId,
    run.id,
    agent.id,
  ]);
  // Ferramentas (F8-05): ligadas no agente, liberadas pelo plano de agora e prontas.
  const integrations = runtimeIntegrations(await loadIntegrations(tx, tenantId, agent.id));
  const allowed = allowedTools(plan, agent.tools);
  const tools = readyTools(allowed, {
    hasKnowledge:
      allowed.includes('knowledge_base') && (await hasKnowledge(tx, tenantId, agent.id)),
    integrations,
    secretsKey: input.secretsKey,
    calendarEnabled: input.calendarEnabled,
  });
  const [chat] = await tx.query<{ phone: string | null }>(
    'SELECT phone FROM chats WHERE tenant_id = $1 AND instance_id = $2 AND id = $3',
    [tenantId, run.instance_id, run.chat_id],
  );
  return {
    skip: null,
    agent,
    plan,
    model: input.model,
    tools,
    integrations,
    contactPhone: chat?.phone ?? run.recipient_phone ?? null,
    history,
    warnings: reservation.warnings,
  };
}

type Prepared =
  | { readonly outcome: string }
  | {
      readonly to: OutgoingMessage['to'];
      readonly messageId: string;
      readonly chatType: 'user' | 'group';
    };

async function prepareSend(
  tx: TenantTx,
  input: {
    readonly ctx: InstanceContext;
    readonly run: RunRow;
    readonly text: string;
    readonly handoff: boolean;
    readonly refused: boolean;
    readonly truncated: boolean;
    readonly now: Date;
  },
): Promise<Prepared> {
  const { ctx, run } = input;
  const done = async (outcome: string, unserved = false): Promise<Prepared> => {
    await finish(tx, ctx.tenantId, run.id, 'skipped', outcome);
    if (unserved) {
      // Nada saiu para o contato: não conta na franquia.
      await releaseClient(tx, {
        tenantId: ctx.tenantId,
        instanceId: ctx.instanceId,
        chatId: run.chat_id,
        runId: run.id,
        at: input.now,
      });
    }
    return { outcome };
  };
  const [current] = await tx.query<{ status: string }>(
    'SELECT status FROM agent_runs WHERE tenant_id = $1 AND id = $2 FOR UPDATE',
    [ctx.tenantId, run.id],
  );
  if (current?.status !== 'queued') return { outcome: 'duplicate' };
  // Kill-switch (D-142): a conta pode ter sido suspensa enquanto o modelo pensava.
  const [tenant] = await tx.query<{ status: string }>('SELECT status FROM tenants WHERE id = $1', [
    ctx.tenantId,
  ]);
  if (tenant?.status === 'suspended') return done('account_suspended', true);
  const [conversation] = await tx.query<{ paused_until: Date | string | null }>(
    `SELECT paused_until FROM agent_conversations
      WHERE tenant_id = $1 AND instance_id = $2 AND chat_id = $3
      FOR UPDATE`,
    [ctx.tenantId, ctx.instanceId, run.chat_id],
  );
  // O dono respondeu pelo celular enquanto o modelo pensava: o agente fica quieto.
  if (isPaused(conversation?.paused_until ?? null, input.now)) return done('paused');
  const group = await isGroupChat(tx, ctx.tenantId, ctx.instanceId, run.chat_id);
  if (run.kind === 'reply' && !group) {
    const [latest] = await tx.query<{ id: string }>(
      `SELECT id FROM inbox_messages
        WHERE tenant_id = $1 AND instance_id = $2 AND chat_id = $3 AND NOT from_me
        ORDER BY created_at DESC, id DESC
        LIMIT 1`,
      [ctx.tenantId, ctx.instanceId, run.chat_id],
    );
    // Chegou mensagem nova no meio: a execução dela responde a sequência inteira.
    if (latest && latest.id !== run.trigger_key) return done('superseded');
  }
  if (input.handoff) {
    await tx.query(
      `INSERT INTO agent_conversations
         (tenant_id, instance_id, chat_id, paused_until, paused_reason)
       VALUES ($1, $2, $3, now() + make_interval(hours => $4), 'handoff')
       ON CONFLICT (instance_id, chat_id) DO UPDATE
         SET paused_until = EXCLUDED.paused_until, paused_reason = 'handoff',
             paused_message_id = NULL, updated_at = now()`,
      [ctx.tenantId, ctx.instanceId, run.chat_id, AGENT_HANDOFF_PAUSE_HOURS],
    );
  }
  if (input.refused) return done('refusal', !input.handoff);
  if (input.truncated) return done('max_tokens', !input.handoff);
  if (input.text === '') return done(input.handoff ? 'handoff' : 'empty_reply', !input.handoff);

  const chat = await findChat(tx, ctx, run.chat_id);
  let to: OutgoingMessage['to'];
  let chatType: 'user' | 'group' = 'user';
  if (chat) {
    // Grupo só chega aqui por menção (D-138); outro tipo de chat nunca recebe do agente.
    if (chat.chat.type === 'group') {
      if (run.kind !== 'reply') return done('group_chat', true);
      chatType = 'group';
    } else if (chat.chat.type !== 'user') {
      return done('group_chat', true);
    }
    to = { address: chat.address };
  } else if (run.recipient_phone) {
    to = { phone: run.recipient_phone };
  } else {
    return done('chat_not_found', true);
  }
  const messageId = randomId('msg');
  await tx.query(
    `UPDATE agent_runs SET status = 'sending', reply_message_id = $3
      WHERE tenant_id = $1 AND id = $2`,
    [ctx.tenantId, run.id, messageId],
  );
  return { to, messageId, chatType };
}

async function recordReply(
  tx: TenantTx,
  input: {
    readonly ctx: InstanceContext;
    readonly run: RunRow;
    readonly messageId: string;
    readonly providerMessageId: string;
    readonly text: string;
    readonly inbox: boolean;
    readonly tokens: ModelTokens;
    readonly at: Date;
  },
): Promise<void> {
  const { ctx, run } = input;
  const { echoed } = await registerOutgoing(tx, ctx, {
    messageId: input.messageId,
    providerMessageId: input.providerMessageId,
    chatId: run.chat_id,
    source: 'api',
  });
  if (echoed) {
    // O eco chegou antes e foi lido como resposta do celular: não é transbordo, desfaz a pausa.
    await tx.query(
      `UPDATE agent_conversations
          SET paused_until = NULL, paused_reason = NULL, paused_message_id = NULL,
              updated_at = now()
        WHERE tenant_id = $1 AND instance_id = $2 AND chat_id = $3
          AND paused_reason = 'phone' AND paused_message_id = $4`,
      [
        ctx.tenantId,
        ctx.instanceId,
        run.chat_id,
        await messageIdFor(ctx.instanceId, input.providerMessageId),
      ],
    );
  }
  if (input.inbox) {
    // O eco do envio da API chega sem o conteúdo: quem envia grava (inbox/record.ts).
    const at = Number.isNaN(input.at.getTime()) ? new Date() : input.at;
    await tx.query(
      `INSERT INTO inbox_messages
         (tenant_id, instance_id, id, chat_id, from_me, source, type, status, content, created_at)
       VALUES ($1, $2, $3, $4, true, 'api', 'text', $5, $6::text::jsonb, $7)
       ON CONFLICT (instance_id, id, created_at) DO NOTHING`,
      [
        ctx.tenantId,
        ctx.instanceId,
        input.messageId,
        run.chat_id,
        echoed ? 'sent' : 'queued',
        JSON.stringify({ type: 'text', text: input.text }),
        at,
      ],
    );
    await tx.query(
      `UPDATE chats
          SET last_message_at = GREATEST(COALESCE(last_message_at, $4::timestamptz), $4::timestamptz)
        WHERE tenant_id = $1 AND instance_id = $2 AND id = $3`,
      [ctx.tenantId, ctx.instanceId, run.chat_id, at],
    );
  }
  await tx.query(
    `UPDATE agent_runs
        SET status = 'replied', outcome = NULL, finished_at = now(), lease_until = NULL,
            context = NULL, recipient_phone = NULL, input_tokens = $3, output_tokens = $4
      WHERE tenant_id = $1 AND id = $2`,
    [ctx.tenantId, run.id, input.tokens.input, input.tokens.output],
  );
}

/** Fecha a execução. O texto do gatilho e o telefone saem junto (D-40). */
async function finish(
  tx: TenantTx,
  tenantId: string,
  runId: string,
  status: 'skipped' | 'failed',
  outcome: string,
): Promise<void> {
  await tx.query(
    `UPDATE agent_runs
        SET status = $3, outcome = $4, finished_at = now(), lease_until = NULL,
            context = NULL, recipient_phone = NULL
      WHERE tenant_id = $1 AND id = $2 AND status IN ('queued', 'sending')`,
    [tenantId, runId, status, outcome],
  );
}

/** A conversa é um grupo? (A menção de grupo responde à mensagem dela, sem juntar sequência.) */
async function isGroupChat(
  tx: TenantTx,
  tenantId: string,
  instanceId: string,
  chatId: string,
): Promise<boolean> {
  const [row] = await tx.query<{ type: string }>(
    'SELECT type FROM chats WHERE tenant_id = $1 AND instance_id = $2 AND id = $3',
    [tenantId, instanceId, chatId],
  );
  return row?.type === 'group';
}

function isPaused(until: Date | string | null, now: Date): boolean {
  return until !== null && new Date(until).getTime() > now.getTime();
}

function addUsage(tokens: TokenCount, usage: Anthropic.Usage | undefined): void {
  tokens.calls += 1;
  if (!usage) return;
  tokens.input += usage.input_tokens ?? 0;
  tokens.output += usage.output_tokens ?? 0;
  tokens.cacheRead += usage.cache_read_input_tokens ?? 0;
  tokens.cacheWrite += usage.cache_creation_input_tokens ?? 0;
}

async function saveUsage(
  deps: AgentRuntimeDeps,
  tenantId: string,
  at: Date,
  tokens: ModelTokens,
): Promise<void> {
  if (tokens.calls === 0) return;
  await deps.db.withTenant(tenantId, (tx) => recordModelUsage(tx, tenantId, at, tokens));
}

// ---------------------------------------------------------------------------------------------
// Avisos de 80% e 100% da franquia (D-136, D-95): e-mail para donos e admins. O banner do
// painel lê o mesmo estado (`agent_usage_monthly`).

async function sendWarnings(
  deps: AgentRuntimeDeps,
  tenantId: string,
  plan: PlanId,
  month: string,
  levels: readonly WarningLevel[],
): Promise<void> {
  const allowance = aiAllowance(plan);
  if (!allowance) return;
  const mailer = deps.mailer;
  if (!mailer) {
    deps.logger({ level: 'warn', event: 'agents_mailer_unconfigured', tenant_id: tenantId });
    await deps.db.withTenant(tenantId, async (tx) => {
      for (const level of levels) await releaseWarning(tx, tenantId, month, level);
    });
    return;
  }
  const { organization, recipients, served } = await deps.db.withTenant(tenantId, async (tx) => {
    const [tenant] = await tx.query<{ name: string }>('SELECT name FROM tenants WHERE id = $1', [
      tenantId,
    ]);
    const users = await tx.query<{ id: string; email: string }>(
      `SELECT id, email FROM users
        WHERE tenant_id = $1 AND role IN ('owner', 'admin')
        ORDER BY created_at, id`,
      [tenantId],
    );
    const [usage] = await tx.query<{ clients_served: number }>(
      'SELECT clients_served FROM agent_usage_monthly WHERE tenant_id = $1 AND month = $2',
      [tenantId, month],
    );
    return {
      organization: tenant?.name ?? '',
      recipients: users,
      served: Number(usage?.clients_served ?? 0),
    };
  });
  for (const level of levels) {
    let retry = false;
    for (const user of recipients) {
      try {
        await mailer.send(
          'ai_allowance',
          user.email,
          {
            organization,
            level,
            planName: getPlan(plan as SelfServePlanId).name,
            served,
            included: allowance.included,
            hardLimit: allowance.hardLimit,
            resetsAt: nextMonthStart(month),
          },
          { idempotencyKey: `ai-allowance-${tenantId}-${month}-${level}-${user.id}` },
        );
        deps.logger({
          level: 'info',
          event: 'agents_allowance_warning',
          tenant_id: tenantId,
          warning: level,
        });
      } catch (error) {
        deps.logger({
          level: 'error',
          event: 'agents_allowance_warning_failed',
          tenant_id: tenantId,
          warning: level,
          error_name: errorName(error),
          ...(isEmailError(error) ? { error_code: error.kind } : {}),
        });
        // Erro definitivo (endereço suprimido, recusado) vale só para essa pessoa: segue.
        if (isRetryable(error) || !isEmailError(error)) {
          retry = true;
          break;
        }
      }
    }
    if (retry) {
      // Devolve a reserva: o próximo cliente atendido tenta de novo (quem já recebeu está
      // protegido pela chave de idempotência).
      await deps.db.withTenant(tenantId, (tx) => releaseWarning(tx, tenantId, month, level));
    }
  }
}

function errorName(error: unknown): string {
  return error instanceof Error ? error.name : typeof error;
}
