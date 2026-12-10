import { describe, expect, it } from 'vitest';
import { type DisconnectionEvent, planDisconnectionNotices } from './grouping.js';

const at = (hhmm: string) => new Date(`2026-12-10T${hhmm}:00-03:00`);
const fell = (
  tenantId: string,
  instanceId: string,
  hhmm: string,
  extra: Partial<DisconnectionEvent> = {},
): DisconnectionEvent => ({
  tenantId,
  instanceId,
  name: instanceId,
  phone: '5511900000000',
  disconnectedAt: at(hhmm),
  ...extra,
});

describe('agrupamento de números desconectados (D-83)', () => {
  it('espera 10 minutos antes de avisar', () => {
    const events = [fell('t1', 'a', '14:30')];
    expect(planDisconnectionNotices(events, at('14:39'))).toEqual([]);
    expect(planDisconnectionNotices(events, at('14:40'))).toHaveLength(1);
  });

  it('quedas em cascata da mesma organização viram um e-mail só (quadro 06)', () => {
    const events = [fell('t1', 'a', '14:30'), fell('t1', 'b', '14:31'), fell('t1', 'c', '14:31')];
    const [batch, ...rest] = planDisconnectionNotices(events, at('14:41'));
    expect(rest).toEqual([]);
    expect(batch?.instanceIds).toEqual(['a', 'b', 'c']);
    expect(batch?.instances.map((i) => i.name)).toEqual(['a', 'b', 'c']);
  });

  it('número que voltou não entra; queda bem depois fica para o próximo lote', () => {
    const events = [
      fell('t1', 'a', '14:30'),
      fell('t1', 'b', '14:31', { reconnectedAt: at('14:33') }),
      fell('t1', 'c', '14:38'),
    ];
    const batches = planDisconnectionNotices(events, at('14:41'));
    expect(batches.map((b) => b.instanceIds)).toEqual([['a']]);
    expect(
      planDisconnectionNotices([fell('t1', 'c', '14:38')], at('14:48'))[0]?.instanceIds,
    ).toEqual(['c']);
  });

  it('uma organização não entra no e-mail da outra', () => {
    const batches = planDisconnectionNotices(
      [fell('t2', 'x', '14:30'), fell('t1', 'a', '14:30')],
      at('14:45'),
    );
    expect(batches.map((b) => [b.tenantId, b.instanceIds])).toEqual([
      ['t1', ['a']],
      ['t2', ['x']],
    ]);
  });

  it('mesma instância uma vez só; chave estável para o cron repetir sem duplicar', () => {
    const events = [fell('t1', 'a', '14:20'), fell('t1', 'a', '14:30'), fell('t1', 'b', '14:31')];
    const first = planDisconnectionNotices(events, at('14:45'));
    const again = planDisconnectionNotices([...events].reverse(), at('14:50'));
    expect(first[0]?.instanceIds).toEqual(['a', 'b']);
    expect(first[0]?.instances[0]?.disconnectedAt).toEqual(at('14:30'));
    expect(again[0]?.idempotencyKey).toBe(first[0]?.idempotencyKey);
    const other = planDisconnectionNotices([fell('t1', 'a', '15:30')], at('15:45'));
    expect(other[0]?.idempotencyKey).not.toBe(first[0]?.idempotencyKey);
  });
});
