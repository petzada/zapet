// "Pronto quando" da F6-05: sinais sintéticos (inclusive `source: mcp` e aviso em grupo) pausam
// sozinhos e alertam; despausar volta o envio; gatilho abaixo de 300 não pausa. Postgres local
// (PGlite) migrado, sessão na role da aplicação (RLS valendo) e relógio controlado.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { IngressEvent, WebhookEvent } from '@zapet/contracts';
import { createDb, type Db, type TenantTx } from '@zapet/db';
import type { OutgoingContent } from '@zapet/provider';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { type LocalDatabase, startLocalDatabase } from '../auth/testing/harness.js';
import { processIngressEvent } from '../events/consumer.js';
import type { EventSink } from '../events/sink.js';
import { toPublicId } from '../ids.js';
import { memoryAlerter, pauseTitle, sentryAlerter } from './alert.js';
import { KILL_SWITCH_CONFIG, type KillSwitchConfig } from './config.js';
import {
  type AbuseLogEntry,
  createKillSwitch,
  type KillSwitch,
  openPause,
  resumeTenant,
} from './killswitch.js';
import { contentHash } from './signals.js';

const FIXTURES = fileURLToPath(
  new URL('../../../../packages/provider/src/testing/fixtures/whatsmiau/', import.meta.url).href,
);
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const TEXT = 'Promoção imperdível só hoje!';

interface Owner {
  readonly tenantId: string;
  readonly projectId: string;
}

let chatCounter = 0;
let refCounter = 0;
let ingressCounter = 0;

/** `chat_...` novo (22 caracteres), como os da tradução de eventos. */
function newChatId(): string {
  chatCounter += 1;
  return `chat_KS${String(chatCounter).padStart(20, '0')}`;
}

describe('kill-switch automático (F6-05, D-142)', () => {
  let local: LocalDatabase;
  let db: Db;
  let clock: Date;
  let alerter: ReturnType<typeof memoryAlerter>;
  let logs: AbuseLogEntry[];
  let ks: KillSwitch;

  const make = (config: KillSwitchConfig = KILL_SWITCH_CONFIG) =>
    createKillSwitch({ config, alerter, logger: (e) => logs.push(e), now: () => clock });

  async function seedTenant(name: string): Promise<Owner> {
    const tenantId = crypto.randomUUID();
    return db.withTenant(tenantId, async (tx) => {
      await tx.query('INSERT INTO tenants (id, name) VALUES ($1, $2)', [tenantId, name]);
      const [project] = await tx.query<{ id: string }>(
        'INSERT INTO projects (tenant_id, name, is_default) VALUES ($1, $2, true) RETURNING id',
        [tenantId, 'Projeto padrão'],
      );
      return { tenantId, projectId: String(project?.id) };
    });
  }

  async function newInstance(owner: Owner): Promise<{ id: string; ref: string }> {
    refCounter += 1;
    const ref = `zp_01JZKILLSW${String(refCounter).padStart(15, '0')}`;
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

  const status = async (owner: Owner) => {
    const [row] = await db.withTenant(owner.tenantId, (tx) =>
      tx.query<{ status: string }>('SELECT status FROM tenants WHERE id = $1', [owner.tenantId]),
    );
    return row?.status;
  };

  const sendTo = (
    owner: Owner,
    instanceId: string,
    chat: { chat_id: string; type: 'user' | 'group' },
    options: { content?: OutgoingContent; source?: 'api' | 'mcp' | 'phone' | 'playground' } = {},
    killSwitch: KillSwitch = ks,
  ) =>
    killSwitch.afterSend(db, {
      tenantId: owner.tenantId,
      instanceId,
      chat,
      content: options.content ?? { type: 'text', text: 'Oi' },
      source: options.source ?? 'api',
    });

  /** Envia a `count` números novos; devolve as pausas que aconteceram. */
  async function sendToNewNumbers(
    owner: Owner,
    instanceId: string,
    count: number,
    source: 'api' | 'mcp' = 'api',
  ) {
    const pauses = [];
    for (let i = 0; i < count; i++) {
      const paused = await sendTo(
        owner,
        instanceId,
        { chat_id: newChatId(), type: 'user' },
        {
          source,
        },
      );
      if (paused) pauses.push(paused);
    }
    return pauses;
  }

  /** Mensagem recebida do contato: ele já falou com a instância. */
  async function receivedFrom(owner: Owner, instanceId: string, chatId: string) {
    const messageId = `msg_${chatId.slice(5)}`;
    await db.withTenant(owner.tenantId, (tx) =>
      tx.query(
        `INSERT INTO inbox_messages (tenant_id, instance_id, id, chat_id, from_me, source, type, created_at)
         VALUES ($1, $2, $3, $4, false, 'phone', 'text', $5)`,
        [owner.tenantId, instanceId, messageId, chatId, clock.toISOString()],
      ),
    );
  }

  function connectionEvent(
    instanceId: string,
    type: 'instance.disconnected' | 'instance.phone_changed',
    data: Record<string, unknown>,
    id = `evt_KS${crypto.randomUUID().replaceAll('-', '').slice(0, 20)}`,
  ): WebhookEvent {
    return {
      id,
      type,
      created_at: clock.toISOString(),
      livemode: true,
      project_id: 'proj_x',
      instance_id: toPublicId('inst', instanceId),
      connected_phone: null,
      api_version: '2026-12-01',
      from_me: null,
      source: null,
      redelivered: false,
      data,
    } as unknown as WebhookEvent;
  }

  /** Sinais de conexão como o consumidor grava, e a avaliação depois do commit. */
  async function deliver(owner: Owner, events: WebhookEvent[], killSwitch: KillSwitch = ks) {
    const recorded = await db.withTenant(owner.tenantId, (tx) =>
      killSwitch.recordEvents(tx, owner.tenantId, events),
    );
    return {
      recorded,
      paused: recorded > 0 ? await killSwitch.evaluate(db, owner.tenantId) : null,
    };
  }

  beforeAll(async () => {
    local = await startLocalDatabase();
    db = createDb({ connectionString: local.url, max: 1 });
  }, 60_000);

  afterAll(async () => {
    await db?.end();
    await local?.stop();
  });

  beforeEach(() => {
    clock = new Date('2026-12-12T12:00:00.000Z');
    alerter = memoryAlerter();
    logs = [];
    ks = make();
  });

  describe('números novos (mais de 300 em 24 h)', () => {
    it('300 números novos não pausam; o 301º pausa sozinho e alerta uma vez', async () => {
      const owner = await seedTenant('Disparo');
      const a = await newInstance(owner);
      const b = await newInstance(owner);
      // Somados por conta: 150 numa instância e 150 na outra.
      expect(await sendToNewNumbers(owner, a.id, 150)).toEqual([]);
      expect(await sendToNewNumbers(owner, b.id, 150)).toEqual([]);
      expect(await status(owner)).toBe('active');
      expect(alerter.sent).toEqual([]);

      const [pause] = await sendToNewNumbers(owner, a.id, 1);
      expect(pause).toMatchObject({ signal: 'new_number', observed: 301, threshold: 301 });
      expect(await status(owner)).toBe('suspended');
      expect(alerter.sent).toHaveLength(1);
      expect(alerter.sent[0]).toMatchObject({ tenantId: owner.tenantId, signal: 'new_number' });
      expect(logs).toContainEqual(
        expect.objectContaining({ event: 'abuse_tenant_paused', tenant_id: owner.tenantId }),
      );

      // Já pausada: mais sinais não pausam de novo nem repetem o alerta.
      expect(await sendToNewNumbers(owner, a.id, 3)).toEqual([]);
      expect(alerter.sent).toHaveLength(1);
      expect(await openPause(db, owner.tenantId)).toMatchObject({
        signal: 'new_number',
        observed: 301,
        threshold: 301,
        windowSeconds: 24 * 60 * 60,
      });
    }, 60_000);

    it('quem já falou com a instância não conta, e repetir o mesmo número conta uma vez', async () => {
      const owner = await seedTenant('Clientes de verdade');
      const inst = await newInstance(owner);
      const small = make({ ...KILL_SWITCH_CONFIG, newNumbers: { windowMs: DAY, pauseAt: 3 } });
      const known = [newChatId(), newChatId(), newChatId()];
      for (const chatId of known) await receivedFrom(owner, inst.id, chatId);
      for (const chatId of known) {
        expect(
          await sendTo(owner, inst.id, { chat_id: chatId, type: 'user' }, {}, small),
        ).toBeNull();
      }
      const fresh = newChatId();
      for (let i = 0; i < 5; i++) {
        await sendTo(owner, inst.id, { chat_id: fresh, type: 'user' }, {}, small);
      }
      await sendTo(owner, inst.id, { chat_id: newChatId(), type: 'user' }, {}, small);
      expect(await status(owner)).toBe('active');
    });

    it('fora da janela de 24 h o número não conta mais', async () => {
      const owner = await seedTenant('Devagar');
      const inst = await newInstance(owner);
      const small = make({ ...KILL_SWITCH_CONFIG, newNumbers: { windowMs: DAY, pauseAt: 3 } });
      await sendTo(owner, inst.id, { chat_id: newChatId(), type: 'user' }, {}, small);
      await sendTo(owner, inst.id, { chat_id: newChatId(), type: 'user' }, {}, small);
      clock = new Date(clock.getTime() + DAY + 1);
      expect(
        await sendTo(owner, inst.id, { chat_id: newChatId(), type: 'user' }, {}, small),
      ).toBeNull();
      expect(await status(owner)).toBe('active');
    });

    it('envio com source: mcp conta como sinal; source: phone não conta', async () => {
      const owner = await seedTenant('Agente MCP');
      const inst = await newInstance(owner);
      const small = make({ ...KILL_SWITCH_CONFIG, newNumbers: { windowMs: DAY, pauseAt: 3 } });
      for (let i = 0; i < 5; i++) {
        await sendTo(
          owner,
          inst.id,
          { chat_id: newChatId(), type: 'user' },
          { source: 'phone' },
          small,
        );
      }
      expect(await status(owner)).toBe('active');
      await sendTo(
        owner,
        inst.id,
        { chat_id: newChatId(), type: 'user' },
        { source: 'mcp' },
        small,
      );
      await sendTo(
        owner,
        inst.id,
        { chat_id: newChatId(), type: 'user' },
        { source: 'mcp' },
        small,
      );
      const paused = await sendTo(
        owner,
        inst.id,
        { chat_id: newChatId(), type: 'user' },
        { source: 'mcp' },
        small,
      );
      expect(paused).toMatchObject({ signal: 'new_number', observed: 3 });
      expect(await status(owner)).toBe('suspended');
      const sources = await db.withTenant(owner.tenantId, (tx) =>
        tx.query<{ source: string }>(
          'SELECT DISTINCT source FROM abuse_signals WHERE tenant_id = $1',
          [owner.tenantId],
        ),
      );
      expect(sources.map((r) => r.source)).toEqual(['mcp']);
    });

    it('300 envios por MCP não pausam; o 301º pausa (limiar padrão)', async () => {
      const owner = await seedTenant('Agente em massa');
      const inst = await newInstance(owner);
      expect(await sendToNewNumbers(owner, inst.id, 300, 'mcp')).toEqual([]);
      expect(await status(owner)).toBe('active');
      const [pause] = await sendToNewNumbers(owner, inst.id, 1, 'mcp');
      expect(pause).toMatchObject({ signal: 'new_number', observed: 301 });
      expect(alerter.sent).toHaveLength(1);
    }, 60_000);
  });

  describe('aviso em massa em grupo (mesmo texto a 20+ grupos em 1 h)', () => {
    it('19 grupos não pausam; o 20º pausa e alerta', async () => {
      const owner = await seedTenant('Grupos');
      const inst = await newInstance(owner);
      const groups = Array.from({ length: 20 }, () => newChatId());
      for (const [i, group] of groups.slice(0, 19).entries()) {
        // Variação de maiúsculas e espaços ainda é o mesmo texto.
        const text = i % 2 === 0 ? TEXT : `  ${TEXT.toUpperCase()}  `;
        expect(
          await sendTo(
            owner,
            inst.id,
            { chat_id: group, type: 'group' },
            {
              content: { type: 'text', text },
            },
          ),
        ).toBeNull();
      }
      // O mesmo grupo de novo não é grupo novo.
      await sendTo(
        owner,
        inst.id,
        { chat_id: groups[0] as string, type: 'group' },
        {
          content: { type: 'text', text: TEXT },
        },
      );
      expect(await status(owner)).toBe('active');

      const paused = await sendTo(
        owner,
        inst.id,
        { chat_id: groups[19] as string, type: 'group' },
        {
          content: { type: 'image', media: { url: 'https://exemplo.com/a.jpg' }, caption: TEXT },
          source: 'mcp',
        },
      );
      expect(paused).toMatchObject({ signal: 'group_broadcast', observed: 20, threshold: 20 });
      expect(await status(owner)).toBe('suspended');
      expect(alerter.sent.map((a) => a.signal)).toEqual(['group_broadcast']);
    });

    it('textos diferentes, ou espalhados por mais de 1 h, não pausam', async () => {
      const owner = await seedTenant('Grupos variados');
      const inst = await newInstance(owner);
      for (let i = 0; i < 25; i++) {
        await sendTo(
          owner,
          inst.id,
          { chat_id: newChatId(), type: 'group' },
          {
            content: { type: 'text', text: `Aviso número ${i}` },
          },
        );
      }
      for (let i = 0; i < 25; i++) {
        clock = new Date(clock.getTime() + 5 * 60 * 1000);
        await sendTo(
          owner,
          inst.id,
          { chat_id: newChatId(), type: 'group' },
          {
            content: { type: 'text', text: TEXT },
          },
        );
      }
      // 12 envios por hora no máximo: nunca 20 na mesma janela.
      expect(await status(owner)).toBe('active');
    });

    it('o texto nunca vai para o banco: só o hash com o tenant', async () => {
      const owner = await seedTenant('Hash');
      const inst = await newInstance(owner);
      await sendTo(
        owner,
        inst.id,
        { chat_id: newChatId(), type: 'group' },
        {
          content: { type: 'text', text: TEXT },
        },
      );
      const rows = await db.withTenant(owner.tenantId, (tx) =>
        tx.query<Record<string, unknown>>('SELECT * FROM abuse_signals WHERE tenant_id = $1', [
          owner.tenantId,
        ]),
      );
      expect(rows).toHaveLength(1);
      expect(JSON.stringify(rows)).not.toContain('romo');
      expect(rows[0]?.content_hash).toBe(await contentHash(owner.tenantId, TEXT.toLowerCase()));
      expect(await contentHash(crypto.randomUUID(), TEXT.toLowerCase())).not.toBe(
        rows[0]?.content_hash,
      );
    });
  });

  describe('sinais de conexão (3 em 7 dias)', () => {
    it('3 quedas logged_out pausam; outros motivos e repetições do mesmo evento não contam', async () => {
      const owner = await seedTenant('Quedas');
      const inst = await newInstance(owner);
      const first = connectionEvent(inst.id, 'instance.disconnected', { reason: 'logged_out' });
      expect((await deliver(owner, [first])).recorded).toBe(1);
      // Reprocessamento da mesma entrega (fila at-least-once): mesmo `evt_...`.
      expect((await deliver(owner, [first])).recorded).toBe(0);
      await deliver(owner, [
        connectionEvent(inst.id, 'instance.disconnected', { reason: 'unknown' }),
      ]);
      clock = new Date(clock.getTime() + 3 * DAY);
      const second = await deliver(owner, [
        connectionEvent(inst.id, 'instance.disconnected', { reason: 'logged_out' }),
      ]);
      expect(second.paused).toBeNull();
      expect(await status(owner)).toBe('active');

      clock = new Date(clock.getTime() + 3 * DAY);
      const third = await deliver(owner, [
        connectionEvent(inst.id, 'instance.disconnected', { reason: 'logged_out' }),
      ]);
      expect(third.paused).toMatchObject({ signal: 'logged_out', observed: 3, threshold: 3 });
      expect(await status(owner)).toBe('suspended');
      expect(alerter.sent.map((a) => a.signal)).toEqual(['logged_out']);
    });

    it('quedas mais velhas que 7 dias não contam', async () => {
      const owner = await seedTenant('Quedas espaçadas');
      const inst = await newInstance(owner);
      for (let i = 0; i < 4; i++) {
        await deliver(owner, [
          connectionEvent(inst.id, 'instance.disconnected', { reason: 'logged_out' }),
        ]);
        clock = new Date(clock.getTime() + 4 * DAY);
      }
      expect(await status(owner)).toBe('active');
    });

    it('3 trocas de número pelo consumidor da fila pausam sozinhas', async () => {
      const owner = await seedTenant('Troca número');
      const inst = await newInstance(owner);
      const sink: EventSink = { deliver: async () => {} };
      const ingest = (name: string) => {
        ingressCounter += 1;
        const payload = JSON.parse(readFileSync(join(FIXTURES, `${name}.json`), 'utf8'));
        const message: IngressEvent = {
          v: 1,
          id: `ing_KS${String(ingressCounter).padStart(24, '0')}`,
          received_at: clock.toISOString(),
          source: 'whatsmiau',
          instance_ref: inst.ref,
          provider_event: String(payload.event),
          payload,
          media: [],
        };
        return processIngressEvent(
          { db, bucket: null, sink, logger: () => {}, killSwitch: ks },
          message,
        );
      };
      // 9999 → 8888 → 9999 → 8888: três trocas.
      for (const name of [
        'connection.update.open',
        'connection.update.close',
        'connection.update.open-other-number',
        'connection.update.close',
        'connection.update.open',
        'connection.update.close',
      ]) {
        await ingest(name);
      }
      expect(await status(owner)).toBe('active');
      await ingest('connection.update.open-other-number');
      expect(await status(owner)).toBe('suspended');
      expect(alerter.sent).toEqual([
        expect.objectContaining({ signal: 'phone_changed', observed: 3, threshold: 3 }),
      ]);
    });
  });

  describe('despausar (caminho do admin, F6-06)', () => {
    it('despausa: a conta volta a active, os sinais antigos não pausam de novo e novos sinais contam', async () => {
      const owner = await seedTenant('Despausa');
      const inst = await newInstance(owner);
      const small = make({ ...KILL_SWITCH_CONFIG, newNumbers: { windowMs: DAY, pauseAt: 3 } });
      for (let i = 0; i < 3; i++) {
        await sendTo(owner, inst.id, { chat_id: newChatId(), type: 'user' }, {}, small);
      }
      expect(await status(owner)).toBe('suspended');

      clock = new Date(clock.getTime() + HOUR);
      expect(
        await resumeTenant(db, owner.tenantId, { resumedBy: 'admin:fundador', now: clock }),
      ).toEqual({
        resumed: true,
      });
      expect(await status(owner)).toBe('active');
      expect(await openPause(db, owner.tenantId)).toBeNull();
      const [closed] = await db.withTenant(owner.tenantId, (tx) =>
        tx.query<{ resumed_by: string }>(
          'SELECT resumed_by FROM abuse_pauses WHERE tenant_id = $1',
          [owner.tenantId],
        ),
      );
      expect(closed?.resumed_by).toBe('admin:fundador');

      // Um número novo depois da despausa: os 3 de antes não contam mais.
      clock = new Date(clock.getTime() + 1000);
      expect(
        await sendTo(owner, inst.id, { chat_id: newChatId(), type: 'user' }, {}, small),
      ).toBeNull();
      expect(await status(owner)).toBe('active');
      await sendTo(owner, inst.id, { chat_id: newChatId(), type: 'user' }, {}, small);
      await sendTo(owner, inst.id, { chat_id: newChatId(), type: 'user' }, {}, small);
      expect(await status(owner)).toBe('suspended');
      expect(alerter.sent).toHaveLength(2);
    });

    it('sem pausa do kill-switch aberta, despausar não mexe na conta', async () => {
      const owner = await seedTenant('Suspensa por outro motivo');
      await db.withTenant(owner.tenantId, (tx) =>
        tx.query("UPDATE tenants SET status = 'suspended' WHERE id = $1", [owner.tenantId]),
      );
      expect(await resumeTenant(db, owner.tenantId, { resumedBy: 'admin:fundador' })).toEqual({
        resumed: false,
      });
      expect(await status(owner)).toBe('suspended');
      await expect(resumeTenant(db, owner.tenantId, { resumedBy: '  ' })).rejects.toThrow(
        /resumedBy/,
      );
    });
  });

  describe('tenant em tudo', () => {
    it('os sinais do tenant A não pausam o B, e o B não vê os sinais nem as pausas do A', async () => {
      const a = await seedTenant('Conta A');
      const b = await seedTenant('Conta B');
      const instA = await newInstance(a);
      await newInstance(b);
      const small = make({ ...KILL_SWITCH_CONFIG, newNumbers: { windowMs: DAY, pauseAt: 2 } });
      await sendTo(a, instA.id, { chat_id: newChatId(), type: 'user' }, {}, small);
      await sendTo(a, instA.id, { chat_id: newChatId(), type: 'user' }, {}, small);
      expect(await status(a)).toBe('suspended');
      expect(await status(b)).toBe('active');
      expect(await small.evaluate(db, b.tenantId)).toBeNull();

      const seen = await db.withTenant(b.tenantId, async (tx: TenantTx) => [
        ...(await tx.query('SELECT tenant_id FROM abuse_signals')),
        ...(await tx.query('SELECT tenant_id FROM abuse_pauses')),
      ]);
      expect(seen).toEqual([]);
      // Despausar pelo tenant errado não despausa o A.
      expect(await resumeTenant(db, b.tenantId, { resumedBy: 'admin:fundador' })).toEqual({
        resumed: false,
      });
      expect(await status(a)).toBe('suspended');
    });
  });

  describe('alerta', () => {
    it('alerta que falha não desfaz a pausa e fica no log', async () => {
      const owner = await seedTenant('Alerta fora');
      const inst = await newInstance(owner);
      const failing = createKillSwitch({
        config: { ...KILL_SWITCH_CONFIG, newNumbers: { windowMs: DAY, pauseAt: 1 } },
        alerter: {
          paused: () => {
            throw new Error('telegram fora');
          },
        },
        logger: (e) => logs.push(e),
        now: () => clock,
      });
      const paused = await sendTo(
        owner,
        inst.id,
        { chat_id: newChatId(), type: 'user' },
        {},
        failing,
      );
      expect(paused).toMatchObject({ signal: 'new_number' });
      expect(await status(owner)).toBe('suspended');
      expect(logs).toContainEqual(
        expect.objectContaining({ event: 'abuse_alert_failed', error_name: 'Error' }),
      );
    });

    it('o alerta do Sentry não quebra sem DSN e só leva metadados', () => {
      const alert = {
        tenantId: crypto.randomUUID(),
        signal: 'group_broadcast' as const,
        observed: 20,
        threshold: 20,
        windowMs: HOUR,
        pausedAt: clock,
      };
      expect(() => sentryAlerter.paused(alert)).not.toThrow();
      expect(pauseTitle(alert)).toBe(
        `Kill-switch: conta ${alert.tenantId} pausada (aviso em massa em grupos: 20 em 1 h, limiar 20)`,
      );
    });

    it('falha ao gravar o sinal não lança (o envio já aconteceu)', async () => {
      const owner = await seedTenant('Banco fora');
      const broken = createKillSwitch({ alerter, logger: (e) => logs.push(e), now: () => clock });
      // Instância que não existe é aceita (sem FK); tenant inválido derruba o `withTenant`.
      const result = await broken.afterSend(db, {
        tenantId: 'nao-e-uuid',
        instanceId: crypto.randomUUID(),
        chat: { chat_id: newChatId(), type: 'user' },
        content: { type: 'text', text: 'x' },
        source: 'api',
      });
      expect(result).toBeNull();
      expect(logs).toContainEqual(
        expect.objectContaining({ event: 'abuse_send_signal_failed', tenant_id: 'nao-e-uuid' }),
      );
      expect(await status(owner)).toBe('active');
    });
  });
});
