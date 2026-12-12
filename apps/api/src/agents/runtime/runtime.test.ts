// "Pronto quando" da F8-04, com modelo falso (nenhuma chamada real à Anthropic) e fornecedor
// falso: resposta, sequência juntada, transbordo (celular e ferramenta), gatilho, parada em 120%,
// avisos de 80% e 100% por e-mail, idempotência por mensagem, sem chave não responde, downgrade
// confere ferramentas e tenant B não vê A. Ponta a ponta do consumidor do fornecedor (fixtures do
// WhatsMiau) à fila do agente, no Postgres local (PGlite) na role da aplicação (RLS valendo).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import Anthropic from '@anthropic-ai/sdk';
import type { IngressEvent } from '@zapet/contracts';
import { changePlan, createDb, createSubscription, type Db } from '@zapet/db';
import { FakeEmailSender, Mailer } from '@zapet/emails';
import type { OutgoingMessage, SendResult } from '@zapet/provider';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../app.js';
import { type LocalDatabase, startLocalDatabase } from '../../auth/testing/harness.js';
import type { Env } from '../../env.js';
import { processIngressEvent } from '../../events/consumer.js';
import { chatIdForPhone } from '../../events/ids.js';
import { toPublicId } from '../../ids.js';
import { createApiKey } from '../../keys/store.js';
import { schema } from '../../test/openapi.js';
import type { AgentModel, ModelRequest } from './model.js';
import { modelFor } from './model.js';
import type { AgentQueue, AgentQueueMessage } from './queue.js';
import {
  type AgentLogEntry,
  type AgentRunResult,
  type AgentRuntimeDeps,
  processAgentMessage,
} from './run.js';
import { usageMonth } from './usage.js';

const FIXTURES = fileURLToPath(
  new URL('../../../../../packages/provider/src/testing/fixtures/whatsmiau/', import.meta.url).href,
);
const BASE = 'http://localhost:8787';
const CONTACT = '+5511900001111';
const CONTACT_JID = '5511900001111@s.whatsapp.net';

function fixture(name: string): Record<string, unknown> {
  return JSON.parse(readFileSync(join(FIXTURES, `${name}.json`), 'utf8'));
}

/** Fila em memória: guarda o que foi enfileirado. */
class MemoryQueue implements AgentQueue {
  readonly sent: { message: AgentQueueMessage; delaySeconds?: number }[] = [];
  async send(message: AgentQueueMessage, options?: { delaySeconds?: number }): Promise<void> {
    this.sent.push({ message, ...options });
  }
  take(): AgentQueueMessage[] {
    return this.sent.splice(0).map((s) => s.message);
  }
}

/** Fornecedor falso do envio: aceita qualquer `zp_...` e guarda o que saiu. */
class SendOnlyProvider {
  readonly outbox: { ref: string; message: OutgoingMessage }[] = [];
  #seq = 0;
  failNext = false;
  async send(ref: string, message: OutgoingMessage): Promise<SendResult> {
    if (this.failNext) {
      this.failNext = false;
      throw new Error('fornecedor fora');
    }
    this.#seq += 1;
    this.outbox.push({ ref, message });
    return { providerMessageId: `3EB0AGENTE${this.#seq}`, acceptedAt: new Date().toISOString() };
  }
}

/** Modelo falso: devolve as respostas programadas, em ordem, e guarda os pedidos. */
class FakeModel implements AgentModel {
  readonly requests: ModelRequest[] = [];
  readonly #script: (Anthropic.Message | Error)[] = [];
  reply(...messages: (Anthropic.Message | Error)[]): this {
    this.#script.push(...messages);
    return this;
  }
  async complete(request: ModelRequest): Promise<Anthropic.Message> {
    this.requests.push(structuredClone(request));
    const next = this.#script.shift() ?? text('Oi! Como posso ajudar?');
    if (next instanceof Error) throw next;
    return next;
  }
}

/** Erros da API como o SDK lança (sem rede). */
function apiError(status: 400 | 529): Error {
  return Anthropic.APIError.generate(
    status,
    {
      type: 'error',
      error: { type: status === 400 ? 'invalid_request_error' : 'overloaded_error' },
    },
    'erro falso',
    new Headers(),
  );
}

function message(
  content: Anthropic.ContentBlock[],
  stop: Anthropic.Message['stop_reason'],
): Anthropic.Message {
  return {
    id: 'msg_fake',
    type: 'message',
    role: 'assistant',
    model: 'modelo-falso',
    content,
    stop_reason: stop,
    stop_sequence: null,
    usage: {
      input_tokens: 120,
      output_tokens: 30,
      cache_read_input_tokens: 100,
      cache_creation_input_tokens: 0,
    },
  } as unknown as Anthropic.Message;
}

function text(value: string): Anthropic.Message {
  return message(
    [{ type: 'text', text: value, citations: null } as Anthropic.TextBlock],
    'end_turn',
  );
}

function handoffCall(): Anthropic.Message {
  return message(
    [
      {
        type: 'tool_use',
        id: 'toolu_1',
        name: 'handoff',
        input: { reason: 'cliente pediu uma pessoa' },
      } as Anthropic.ToolUseBlock,
    ],
    'tool_use',
  );
}

function lastUserText(request: ModelRequest | undefined): string {
  const last = request?.messages.at(-1);
  return typeof last?.content === 'string' ? last.content : JSON.stringify(last?.content);
}

interface Account {
  tenantId: string;
  projectId: string;
  live: string;
  ownerEmail: string;
}

interface Number {
  id: string;
  ref: string;
}

describe('agente: execução (F8-04)', { timeout: 120_000 }, () => {
  let local: LocalDatabase;
  let db: Db;
  let refCounter = 0;
  let ingressCounter = 0;
  let providerIdCounter = 0;
  const logs: AgentLogEntry[] = [];
  const validateRun = schema('AgentRun');
  const validateProblem = schema('Problem');
  const app = createApp({
    reporter: { bindRequest: () => {}, capture: () => {} },
    logger: () => {},
  });

  async function account(name: string, plan: 'api' | 'agents_1' | 'agents_3'): Promise<Account> {
    const tenantId = crypto.randomUUID();
    const ownerEmail = `dona+${tenantId.slice(0, 8)}@petfeliz.test`;
    const projectId = await db.withTenant(tenantId, async (tx) => {
      await tx.query('INSERT INTO tenants (id, name) VALUES ($1, $2)', [tenantId, name]);
      await tx.query('INSERT INTO users (tenant_id, email, role) VALUES ($1, $2, $3)', [
        tenantId,
        ownerEmail,
        'owner',
      ]);
      const [project] = await tx.query<{ id: string }>(
        'INSERT INTO projects (tenant_id, name, is_default) VALUES ($1, $2, true) RETURNING id',
        [tenantId, 'Projeto padrão'],
      );
      return String(project?.id);
    });
    await createSubscription(db, tenantId, { plan, ...(plan === 'api' && { quantity: 2 }) });
    const live = (await createApiKey(db, tenantId, { mode: 'live' })).secret;
    return { tenantId, projectId, live, ownerEmail };
  }

  async function number(owner: Account): Promise<Number> {
    refCounter += 1;
    const ref = `zp_01JZRUNTIME${String(refCounter).padStart(15, '0')}`;
    const id = await db.withTenant(owner.tenantId, async (tx) => {
      const [row] = await tx.query<{ id: string }>(
        `INSERT INTO instances (tenant_id, project_id, mode, name, provider_instance_name, status)
         VALUES ($1, $2, 'live', 'Loja', $3, 'connected') RETURNING id`,
        [owner.tenantId, owner.projectId, ref],
      );
      return String(row?.id);
    });
    return { id, ref };
  }

  async function agent(
    owner: Account,
    num: Number,
    extra: { tools?: string[]; status?: string; schedule?: unknown } = {},
  ): Promise<string> {
    return db.withTenant(owner.tenantId, async (tx) => {
      const [row] = await tx.query<{ id: string }>(
        `INSERT INTO agents (tenant_id, project_id, mode, instance_id, name, template, instructions,
                             schedule, tools, status)
         VALUES ($1, $2, 'live', $3, 'Atendente', 'support', $4, $5::text::jsonb, $6, $7)
         RETURNING id`,
        [
          owner.tenantId,
          owner.projectId,
          num.id,
          'Você atende a loja de rações. Seja breve.',
          extra.schedule ? JSON.stringify(extra.schedule) : null,
          extra.tools ?? ['handoff'],
          extra.status ?? 'enabled',
        ],
      );
      return String(row?.id);
    });
  }

  /** Entrega do fornecedor: mensagem recebida (ou do celular) com texto, pelo consumidor real. */
  /** Entrega de uma fixture do fornecedor como está (grupos, conexão), com a flag de grupos. */
  async function ingestFixture(
    num: Number,
    queue: MemoryQueue,
    name: string,
    messageId?: string,
  ): Promise<void> {
    ingressCounter += 1;
    providerIdCounter += 1;
    const payload = JSON.parse(
      readFileSync(join(FIXTURES, `${name}.json`), 'utf8'),
      (key, value) => {
        if (key === 'messageTimestamp')
          return Math.floor(Date.now() / 1000) - 3600 + providerIdCounter;
        if (key === 'id' && messageId && typeof value === 'string' && value.startsWith('3EB0')) {
          return messageId;
        }
        return value;
      },
    ) as Record<string, unknown>;
    await processIngressEvent(
      {
        db,
        bucket: null,
        sink: { deliver: async () => {} },
        logger: () => {},
        agents: queue,
        groupMentions: () => true,
      },
      {
        v: 1,
        id: `ing_AGENT${String(ingressCounter).padStart(21, '0')}`,
        received_at: new Date().toISOString(),
        source: 'whatsmiau',
        instance_ref: num.ref,
        provider_event: String(payload.event),
        payload,
        media: [],
      },
    );
  }

  async function deliver(
    num: Number,
    queue: MemoryQueue,
    body: string,
    options: { fromPhone?: boolean; jid?: string } = {},
  ): Promise<void> {
    providerIdCounter += 1;
    ingressCounter += 1;
    const payload = fixture(
      options.fromPhone ? 'messages.upsert.from-phone' : 'messages.upsert.text',
    );
    const data = payload.data as Record<string, Record<string, unknown>>;
    payload.instance = num.ref;
    (data as Record<string, unknown>).instanceId = num.ref;
    (data as Record<string, unknown>).messageTimestamp =
      Math.floor(Date.now() / 1000) - 3600 + providerIdCounter;
    data.key = {
      ...data.key,
      remoteJid: options.jid ?? CONTACT_JID,
      id: `3EB0RUNTIME${String(providerIdCounter).padStart(10, '0')}`,
    };
    data.message = { conversation: body };
    const event: IngressEvent = {
      v: 1,
      id: `ing_AGENT${String(ingressCounter).padStart(21, '0')}`,
      received_at: new Date().toISOString(),
      source: 'whatsmiau',
      instance_ref: num.ref,
      provider_event: 'messages.upsert',
      payload,
      media: [],
    };
    await processIngressEvent(
      { db, bucket: null, sink: { deliver: async () => {} }, logger: () => {}, agents: queue },
      event,
    );
  }

  function deps(overrides: Partial<AgentRuntimeDeps> = {}): AgentRuntimeDeps & {
    provider: SendOnlyProvider;
    model: FakeModel;
  } {
    return {
      db,
      model: new FakeModel(),
      models: { standard: 'modelo-agentes-teste', premium: null },
      provider: new SendOnlyProvider(),
      enabledFor: () => true,
      mailer: null,
      logger: (entry) => logs.push(entry),
      ...overrides,
    } as AgentRuntimeDeps & { provider: SendOnlyProvider; model: FakeModel };
  }

  async function runAll(d: AgentRuntimeDeps, queue: MemoryQueue): Promise<AgentRunResult[]> {
    const out: AgentRunResult[] = [];
    for (const job of queue.take()) out.push(await processAgentMessage(d, job));
    return out;
  }

  beforeAll(async () => {
    local = await startLocalDatabase();
    db = createDb({ connectionString: local.url, max: 1 });
  }, 60_000);

  afterAll(async () => {
    await db?.end();
    await local?.stop();
  });

  it('responde no número: modelo da linha Agentes, Inbox, tokens do mês e log sem conteúdo', async () => {
    const owner = await account('Pet Feliz', 'agents_1');
    const num = await number(owner);
    await agent(owner, num);
    const queue = new MemoryQueue();
    const d = deps();
    d.model.reply(text('Oi! O seu pedido sai hoje.'));

    await deliver(num, queue, 'Qual o status do meu pedido 4821?');
    expect(queue.sent).toHaveLength(1);
    expect(queue.sent[0]?.delaySeconds).toBeGreaterThan(0);
    const [result] = await runAll(d, queue);
    expect(result).toMatchObject({ status: 'replied' });

    expect(d.provider.outbox).toHaveLength(1);
    expect(d.provider.outbox[0]).toMatchObject({
      ref: num.ref,
      message: { content: { type: 'text', text: 'Oi! O seu pedido sai hoje.' } },
    });
    const request = d.model.requests[0];
    expect(request?.model).toBe('modelo-agentes-teste');
    expect(lastUserText(request)).toContain('Qual o status do meu pedido 4821?');
    // Instruções do cliente no system, com cache; esforço baixo para chat.
    expect(JSON.stringify(request?.system)).toContain('loja de rações');
    expect(request?.output_config).toEqual({ effort: 'low' });
    expect(request?.tools?.map((t) => (t as { name: string }).name)).toEqual(['handoff']);

    const chatId = await chatIdForPhone(num.id, CONTACT);
    const rows = await db.withTenant(owner.tenantId, (tx) =>
      tx.query<{ from_me: boolean; source: string; content: { text?: string } | null }>(
        `SELECT from_me, source, content FROM inbox_messages
          WHERE instance_id = $1 AND chat_id = $2 ORDER BY created_at, id`,
        [num.id, chatId],
      ),
    );
    expect(rows.at(-1)).toMatchObject({ from_me: true, source: 'api' });
    expect(rows.at(-1)?.content?.text).toBe('Oi! O seu pedido sai hoje.');

    const [usage] = await db.withTenant(owner.tenantId, (tx) =>
      tx.query<{ clients_served: number; model_calls: number; input_tokens: string }>(
        'SELECT clients_served, model_calls, input_tokens FROM agent_usage_monthly WHERE month = $1',
        [usageMonth(new Date())],
      ),
    );
    expect(usage).toMatchObject({ clients_served: 1, model_calls: 1 });
    expect(Number(usage?.input_tokens)).toBe(120);

    const logText = JSON.stringify(logs);
    expect(logText).not.toContain('4821');
    expect(logText).not.toContain('sai hoje');
    expect(logText).not.toContain('5511900001111');
  });

  it('não responde duas vezes à mesma mensagem (fila repetindo a entrega)', async () => {
    const owner = await account('Pet Idem', 'agents_1');
    const num = await number(owner);
    await agent(owner, num);
    const queue = new MemoryQueue();
    const d = deps();
    await deliver(num, queue, 'Oi');
    const [job] = queue.take();
    if (!job) throw new Error('sem job');
    expect(await processAgentMessage(d, job)).toMatchObject({ status: 'replied' });
    expect(await processAgentMessage(d, job)).toEqual({ status: 'duplicate' });
    expect(d.provider.outbox).toHaveLength(1);
    expect(d.model.requests).toHaveLength(1);
  });

  it('junta a sequência: três mensagens seguidas, uma resposta só', async () => {
    const owner = await account('Pet Sequência', 'agents_1');
    const num = await number(owner);
    await agent(owner, num);
    const queue = new MemoryQueue();
    const d = deps();
    await deliver(num, queue, 'oi');
    await deliver(num, queue, 'tudo bem?');
    await deliver(num, queue, 'vocês entregam no sábado?');
    expect(queue.sent).toHaveLength(3);
    const results = await runAll(d, queue);
    expect(results.map((r) => r.status)).toEqual(['superseded', 'superseded', 'replied']);
    expect(d.provider.outbox).toHaveLength(1);
    expect(d.model.requests).toHaveLength(1);
    const user = lastUserText(d.model.requests[0]);
    expect(user).toContain('oi');
    expect(user).toContain('tudo bem?');
    expect(user).toContain('vocês entregam no sábado?');
  });

  it('transbordo: o dono respondeu pelo celular, o agente pausa na conversa', async () => {
    const owner = await account('Pet Celular', 'agents_1');
    const num = await number(owner);
    await agent(owner, num);
    const queue = new MemoryQueue();
    const d = deps();
    await deliver(num, queue, 'preciso falar com alguém');
    await deliver(num, queue, 'Oi, aqui é a dona, já te ajudo.', { fromPhone: true });
    // A resposta pelo celular descarta a execução da mesma entrega e pausa a conversa.
    const results = await runAll(d, queue);
    expect(results.map((r) => ('outcome' in r ? r.outcome : r.status))).toEqual(['paused']);

    await deliver(num, queue, 'obrigado!');
    const [later] = await runAll(d, queue);
    expect(later).toMatchObject({ status: 'skipped', outcome: 'paused' });
    expect(d.provider.outbox).toHaveLength(0);
    expect(d.model.requests).toHaveLength(0);

    // Em outra conversa do mesmo número o agente segue respondendo.
    await deliver(num, queue, 'oi', { jid: '5511900002222@s.whatsapp.net' });
    const [other] = await runAll(d, queue);
    expect(other).toMatchObject({ status: 'replied' });
  });

  it('transbordo pela ferramenta: o modelo pede, o servidor pausa e avisa o contato', async () => {
    const owner = await account('Pet Handoff', 'agents_1');
    const num = await number(owner);
    await agent(owner, num);
    const queue = new MemoryQueue();
    const d = deps();
    d.model.reply(handoffCall(), text('Vou chamar alguém da equipe, só um instante.'));
    await deliver(num, queue, 'quero falar com uma pessoa');
    const [first] = await runAll(d, queue);
    expect(first).toMatchObject({ status: 'replied', outcome: 'handoff' });
    expect(d.model.requests).toHaveLength(2);
    expect(JSON.stringify(d.model.requests[1]?.messages.at(-1))).toContain('tool_result');
    expect(d.provider.outbox[0]?.message.content).toEqual({
      type: 'text',
      text: 'Vou chamar alguém da equipe, só um instante.',
    });

    await deliver(num, queue, 'alô?');
    const [second] = await runAll(d, queue);
    expect(second).toMatchObject({ status: 'skipped', outcome: 'paused' });
  });

  it('downgrade: confere o plano a cada uso (ferramentas e plano sem agente)', async () => {
    const owner = await account('Pet Downgrade', 'agents_3');
    const num = await number(owner);
    await agent(owner, num, { tools: ['handoff', 'save_lead'] });
    const queue = new MemoryQueue();
    const d = deps();
    await deliver(num, queue, 'oi');
    await runAll(d, queue);
    // Agentes 3: salvar lead já executa (F8-05).
    expect(d.model.requests[0]?.tools?.map((t) => (t as { name: string }).name)).toEqual([
      'save_lead',
      'handoff',
    ]);

    // Downgrade para o API: o agente fica guardado e o número não agenda mais execução.
    await changePlan(db, owner.tenantId, { plan: 'api', quantity: 2 });
    await deliver(num, queue, 'ainda aí?');
    expect(queue.sent).toHaveLength(0);
    // Mesmo com uma execução já na fila (ou o agente ainda ligado), vale o plano de agora.
    await db.withTenant(owner.tenantId, (tx) =>
      tx.query("UPDATE agents SET status = 'enabled', kept_at = NULL"),
    );
    await deliver(num, queue, 'alô?');
    const [result] = await runAll(d, queue);
    expect(result).toMatchObject({ status: 'skipped', outcome: 'plan' });
    expect(d.model.requests).toHaveLength(1);
    expect(d.provider.outbox).toHaveLength(1);
  });

  it('sem a chave da Anthropic, não responde e só avisa no log (sem dado pessoal)', async () => {
    const owner = await account('Pet Sem Chave', 'agents_1');
    const num = await number(owner);
    await agent(owner, num);
    const queue = new MemoryQueue();
    const d = deps({ model: null });
    await deliver(num, queue, 'meu CPF é 123');
    const [result] = await runAll(d, queue);
    expect(result).toMatchObject({ status: 'skipped', outcome: 'model_unconfigured' });
    expect(d.provider.outbox).toHaveLength(0);
    const warn = logs.find(
      (l) => l.event === 'agents_model_unconfigured' && l.tenant_id === owner.tenantId,
    );
    expect(warn).toBeDefined();
    expect(JSON.stringify(warn)).not.toContain('123');
  });

  it('franquia: avisos de 80% e 100% por e-mail e parada em 120% (número segue)', async () => {
    const owner = await account('Pet Franquia', 'agents_1');
    const num = await number(owner);
    await agent(owner, num);
    const queue = new MemoryQueue();
    const sender = new FakeEmailSender();
    const mailer = new Mailer({
      sender,
      config: { from: 'Zapet <avisos@zapet.test>', appUrl: 'https://app.zapet.test' },
    });
    const d = deps({ mailer });
    const month = usageMonth(new Date());
    const setServed = (served: number) =>
      db.withTenant(owner.tenantId, (tx) =>
        tx.query(
          `INSERT INTO agent_usage_monthly (tenant_id, month, clients_served) VALUES ($1, $2, $3)
           ON CONFLICT (tenant_id, month) DO UPDATE SET clients_served = EXCLUDED.clients_served`,
          [owner.tenantId, month, served],
        ),
      );
    let phone = 3000;
    const nextJid = () => {
      phone += 1;
      return `55119000${phone}@s.whatsapp.net`;
    };

    await setServed(799);
    await deliver(num, queue, 'oi', { jid: nextJid() });
    await runAll(d, queue);
    expect(sender.outbox).toHaveLength(1);
    expect(sender.outbox[0]?.to).toBe(owner.ownerEmail);
    expect(sender.outbox[0]?.subject).toContain('80%');

    await setServed(999);
    await deliver(num, queue, 'oi', { jid: nextJid() });
    await runAll(d, queue);
    expect(sender.outbox).toHaveLength(2);
    expect(sender.outbox[1]?.subject).toContain('franquia do mês');

    // Na tolerância ainda atende; o 1200º cliente é o último.
    await setServed(1199);
    const lastJid = nextJid();
    await deliver(num, queue, 'oi', { jid: lastJid });
    expect((await runAll(d, queue))[0]).toMatchObject({ status: 'replied' });

    const sentBefore = d.provider.outbox.length;
    const callsBefore = d.model.requests.length;
    await deliver(num, queue, 'oi', { jid: nextJid() });
    expect((await runAll(d, queue))[0]).toMatchObject({
      status: 'skipped',
      outcome: 'allowance_exhausted',
    });
    expect(d.provider.outbox).toHaveLength(sentBefore);
    expect(d.model.requests).toHaveLength(callsBefore);

    // Quem já foi atendido no mês segue sendo atendido.
    await deliver(num, queue, 'e o frete?', { jid: lastJid });
    expect((await runAll(d, queue))[0]).toMatchObject({ status: 'replied' });
    // Nenhum aviso repetido.
    expect(sender.outbox).toHaveLength(2);
  });

  it('gatilho: POST /v1/agents/{id}/start escreve primeiro, com Idempotency-Key', async () => {
    const owner = await account('Pet Gatilho', 'agents_1');
    const num = await number(owner);
    const agentId = await agent(owner, num);
    const queue = new MemoryQueue();
    const env = {
      DATABASE_URL: local.url,
      AGENT_RUNS: queue,
      INTERNAL_TENANT_IDS: owner.tenantId,
    } as unknown as Env;
    const start = (body: unknown, headers: Record<string, string> = {}, key = owner.live) =>
      app.request(
        new Request(new URL(`/v1/agents/${toPublicId('agt', agentId)}/start`, BASE), {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${key}`,
            'Content-Type': 'application/json',
            ...headers,
          },
          body: JSON.stringify(body),
        }),
        undefined,
        env,
      );
    const body = { to: '11 90000-1111', context: 'O pedido 123 saiu para entrega.' };
    const res = await start(body, { 'Idempotency-Key': 'pedido-123' });
    const run = (await res.json()) as { id: string; status: string; chat_id: string };
    expect(res.status, JSON.stringify(run)).toBe(202);
    expect(validateRun(run), JSON.stringify(validateRun.errors)).toBe(true);
    expect(run).toMatchObject({ status: 'queued', chat_id: await chatIdForPhone(num.id, CONTACT) });

    const again = await start(body, { 'Idempotency-Key': 'pedido-123' });
    expect(((await again.json()) as { id: string }).id).toBe(run.id);

    const d = deps();
    const results = await runAll(d, queue);
    expect(results[0]).toMatchObject({ status: 'replied' });
    // A segunda entrega (repetição) não escreve de novo.
    expect(results.slice(1).every((r) => r.status === 'duplicate')).toBe(true);
    expect(d.provider.outbox).toHaveLength(1);
    expect(d.provider.outbox[0]?.message.to).toEqual({ phone: CONTACT });
    expect(lastUserText(d.model.requests[0])).toContain('O pedido 123 saiu para entrega.');
    // O texto do gatilho e o telefone saem da execução ao terminar.
    const [row] = await db.withTenant(owner.tenantId, (tx) =>
      tx.query<{ context: string | null; recipient_phone: string | null; status: string }>(
        "SELECT context, recipient_phone, status FROM agent_runs WHERE kind = 'start'",
      ),
    );
    expect(row).toEqual({ context: null, recipient_phone: null, status: 'replied' });

    // Agente desligado: 422.
    await db.withTenant(owner.tenantId, (tx) =>
      tx.query("UPDATE agents SET status = 'disabled' WHERE id = $1", [agentId]),
    );
    const off = await start(body);
    const problem = (await off.json()) as { code: string };
    expect(off.status).toBe(422);
    expect(validateProblem(problem)).toBe(true);
    expect(problem.code).toBe('validation_failed');

    // Plano sem agente: 402.
    await changePlan(db, owner.tenantId, { plan: 'api', quantity: 2 });
    const api = await start(body);
    expect(api.status).toBe(402);
    expect(((await api.json()) as { code: string }).code).toBe('plan_upgrade_required');
  });

  it('grupo: responde só quando o número é mencionado (mentions_me), no endereço do grupo', async () => {
    const owner = await account('Pet Grupo', 'agents_1');
    const num = await number(owner);
    await agent(owner, num);
    const queue = new MemoryQueue();
    const d = deps();
    await ingestFixture(num, queue, 'connection.update.open');

    // Sem menção: nada na fila.
    await ingestFixture(num, queue, 'messages.upsert.group', '3EB0GRUPOSEMMENCAO001');
    await ingestFixture(num, queue, 'messages.upsert.group-mention-other', '3EB0GRUPOOUTRO000001');
    expect(queue.sent).toHaveLength(0);

    // Com menção: uma execução; outra mensagem do grupo depois não cancela a resposta.
    await ingestFixture(num, queue, 'messages.upsert.group-mention', '3EB0GRUPOMENCAO00001');
    expect(queue.sent).toHaveLength(1);
    await ingestFixture(num, queue, 'messages.upsert.group', '3EB0GRUPOSEMMENCAO002');
    expect(queue.sent).toHaveLength(1);
    d.model.reply(text('Hoje abrimos das 9h às 18h.'));
    const [result] = await runAll(d, queue);
    expect(result).toMatchObject({ status: 'replied' });
    expect(d.provider.outbox).toHaveLength(1);
    const to = d.provider.outbox[0]?.message.to as { address?: string };
    expect(to.address).toMatch(/@g\.us$/);
  });

  it('kill-switch: conta suspensa não chama o modelo nem envia', async () => {
    const owner = await account('Pet Suspensa', 'agents_1');
    const num = await number(owner);
    await agent(owner, num);
    const queue = new MemoryQueue();
    const d = deps();
    await deliver(num, queue, 'oi');
    await db.withTenant(owner.tenantId, (tx) =>
      tx.query("UPDATE tenants SET status = 'suspended' WHERE id = $1", [owner.tenantId]),
    );
    const [result] = await runAll(d, queue);
    expect(result).toMatchObject({ status: 'skipped', outcome: 'account_suspended' });
    expect(d.model.requests).toHaveLength(0);
    expect(d.provider.outbox).toHaveLength(0);
  });

  it('modelo fora (overloaded): volta para a fila e responde uma vez só; erro definitivo devolve a franquia', async () => {
    const owner = await account('Pet Modelo Fora', 'agents_1');
    const num = await number(owner);
    await agent(owner, num);
    const queue = new MemoryQueue();
    const d = deps();
    const month = usageMonth(new Date());
    const served = async () =>
      Number(
        (
          await db.withTenant(owner.tenantId, (tx) =>
            tx.query<{ clients_served: number }>(
              'SELECT clients_served FROM agent_usage_monthly WHERE month = $1',
              [month],
            ),
          )
        )[0]?.clients_served ?? 0,
      );

    // 529: a execução lança para a fila tentar de novo, sem enviar; a posse é devolvida.
    d.model.reply(apiError(529), text('Agora sim.'));
    await deliver(num, queue, 'oi');
    const [job] = queue.take();
    if (!job) throw new Error('sem job');
    await expect(processAgentMessage(d, job)).rejects.toThrow();
    expect(d.provider.outbox).toHaveLength(0);
    expect(await processAgentMessage(d, job)).toMatchObject({ status: 'replied' });
    expect(await processAgentMessage(d, job)).toEqual({ status: 'duplicate' });
    expect(d.provider.outbox).toHaveLength(1);
    expect(await served()).toBe(1);

    // 400 (definitivo) num contato novo: falha sem enviar e não consome a franquia.
    d.model.reply(apiError(400));
    await deliver(num, queue, 'oi', { jid: '5511900007777@s.whatsapp.net' });
    const [failed] = await runAll(d, queue);
    expect(failed).toMatchObject({ status: 'failed', outcome: 'model_error' });
    expect(d.provider.outbox).toHaveLength(1);
    expect(await served()).toBe(1);
  });

  it('tenant B não executa nada do tenant A', async () => {
    const a = await account('Conta A', 'agents_1');
    const b = await account('Conta B', 'agents_1');
    const num = await number(a);
    await agent(a, num);
    const queue = new MemoryQueue();
    await deliver(num, queue, 'oi');
    const [job] = queue.take();
    if (job?.kind !== 'reply') throw new Error('sem job');
    const d = deps();
    expect(await processAgentMessage(d, { ...job, tenant_id: b.tenantId })).toEqual({
      status: 'invalid',
    });
    expect(d.provider.outbox).toHaveLength(0);
    const runs = await db.withTenant(b.tenantId, (tx) => tx.query('SELECT 1 FROM agent_runs'));
    expect(runs).toHaveLength(0);
  });

  it('Agência usa o modelo de ponta só pela variável; sem ela, o da linha Agentes', () => {
    expect(modelFor({ standard: 'padrao', premium: 'ponta' }, 'agency')).toEqual({
      model: 'ponta',
      premiumMissing: false,
    });
    expect(modelFor({ standard: 'padrao', premium: null }, 'agency')).toEqual({
      model: 'padrao',
      premiumMissing: true,
    });
    expect(modelFor({ standard: 'padrao', premium: 'ponta' }, 'agents_10').model).toBe('padrao');
  });
});
