// Ponto de entrada do Cron para a manutenção do log de entregas (F2-11). A função do banco tem
// teste próprio em packages/db; aqui, só o que o Worker faz em volta dela.
import type { Db } from '@zapet/db';
import { describe, expect, it } from 'vitest';
import { runScheduled } from '../cron/index.js';
import type { LogEntry } from '../log.js';
import { runWebhookMaintenance, WEBHOOK_MAINTENANCE_CRON } from './maintenance.js';

function fakeDb(run: () => Promise<unknown>) {
  const state = { ended: false };
  const db = {
    maintainWebhookDeliveries: run,
    // A Inbox (F3-06) roda no mesmo Cron diário; aqui ela não tem o que fazer.
    maintainInbox: async () => ({
      createdPartitions: 0,
      droppedPartitions: 0,
      purgedMessages: 0,
      purgedProviderMessages: 0,
    }),
    purgeInboxRetention: async () => 0,
    end: async () => {
      state.ended = true;
    },
  } as unknown as Db;
  return { db, state };
}

describe('runWebhookMaintenance (F2-11)', () => {
  it('roda a manutenção, registra só metadados e fecha a conexão', async () => {
    const result = { createdPartitions: 1, droppedPartitions: 0, purgedRows: 2, expiredRows: 3 };
    const { db, state } = fakeDb(async () => result);
    const logs: LogEntry[] = [];
    await expect(
      runWebhookMaintenance(
        {},
        (e) => logs.push(e),
        () => db,
      ),
    ).resolves.toEqual(result);
    expect(state.ended).toBe(true);
    expect(logs.map((l) => [l.level, l.event])).toEqual([['info', 'webhook_maintenance_done']]);
    expect(WEBHOOK_MAINTENANCE_CRON).toBe('17 3 * * *');
  });

  it('falha: loga só o nome do erro, relança e fecha a conexão', async () => {
    const { db, state } = fakeDb(async () => {
      throw new TypeError('connection to postgres://segredo@host failed');
    });
    const logs: LogEntry[] = [];
    await expect(
      runWebhookMaintenance(
        {},
        (e) => logs.push(e),
        () => db,
      ),
    ).rejects.toThrow(TypeError);
    expect(state.ended).toBe(true);
    expect(logs).toEqual([
      expect.objectContaining({ event: 'webhook_maintenance_failed', error_name: 'TypeError' }),
    ]);
    expect(JSON.stringify(logs)).not.toContain('segredo');
  });

  it('o Cron despacha a expressão diária para a manutenção, sem fechar o banco de quem chamou', async () => {
    let runs = 0;
    const { db, state } = fakeDb(async () => {
      runs += 1;
      return { createdPartitions: 0, droppedPartitions: 1, purgedRows: 0, expiredRows: 4 };
    });
    const logs: Record<string, unknown>[] = [];
    await runScheduled(WEBHOOK_MAINTENANCE_CRON, {}, { db, log: (e) => logs.push(e) });
    expect(runs).toBe(1);
    expect(state.ended).toBe(false);
    expect(logs).toEqual([
      expect.objectContaining({
        event: 'cron.webhook_maintenance.done',
        dropped_partitions: 1,
        expired_rows: 4,
      }),
      expect.objectContaining({ event: 'cron.inbox_maintenance.done' }),
    ]);
  });

  it('o Cron sem banco configurado só avisa', async () => {
    const logs: Record<string, unknown>[] = [];
    await runScheduled(WEBHOOK_MAINTENANCE_CRON, {}, { log: (e) => logs.push(e) });
    expect(logs).toEqual([
      expect.objectContaining({ event: 'cron.webhook_maintenance.db_unconfigured' }),
      expect.objectContaining({ event: 'cron.inbox_maintenance.db_unconfigured' }),
    ]);
  });
});
