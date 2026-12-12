import { describe, expect, it } from 'vitest';
import { type InicioSnapshotBody, isInicioSnapshotBody } from './dashboard.js';

const valid: InicioSnapshotBody = {
  project_id: 'proj_0123456789abcdefghijkl',
  started_at: '2026-12-10T12:00:00.000Z',
  steps: {
    instance: { at: '2026-12-10T12:01:00.000Z', via: 'panel' },
    first_message: { at: '2026-12-10T12:02:00.000Z', via: 'mcp', agent: 'Cursor' },
  },
  instances: [
    { id: 'inst_0123456789abcdefghijkl', name: 'Loja', phone: '+5511900001234', connected: true },
  ],
  instance_limit: 5,
  webhook_url: null,
  first_message_delivery: 'simulated',
  production: { instance_id: null, key_prefix: null, webhook_url: null },
};

describe('Início do painel (F2-15)', () => {
  it('aceita o retrato do contrato', () => {
    expect(isInicioSnapshotBody(valid)).toBe(true);
    expect(isInicioSnapshotBody({ ...valid, webhook_secret: 'whsec_x' })).toBe(true);
  });

  it('recusa campos fora do contrato', () => {
    expect(isInicioSnapshotBody(null)).toBe(false);
    expect(isInicioSnapshotBody({ ...valid, project_id: 'inst_x' })).toBe(false);
    expect(isInicioSnapshotBody({ ...valid, started_at: 'ontem' })).toBe(false);
    expect(isInicioSnapshotBody({ ...valid, steps: { outro: { at: valid.started_at } } })).toBe(
      false,
    );
    expect(
      isInicioSnapshotBody({
        ...valid,
        steps: { instance: { at: valid.started_at, via: 'api', agent: 'Cursor' } },
      }),
    ).toBe(false);
    expect(isInicioSnapshotBody({ ...valid, instances: [{ id: 'x' }] })).toBe(false);
    expect(isInicioSnapshotBody({ ...valid, first_message_delivery: 'talvez' })).toBe(false);
  });

  it('passo 5 (F3-22): instância, key e webhook de produção; a key em claro só como zp_live_', () => {
    const production = {
      instance_id: 'inst_0123456789abcdefghijkl',
      key_prefix: 'zp_live_7Kx2',
      webhook_url: 'https://app.exemplo.com/hook',
    };
    expect(isInicioSnapshotBody({ ...valid, production })).toBe(true);
    expect(
      isInicioSnapshotBody({
        ...valid,
        production,
        live_key: 'zp_live_qualquer',
        live_webhook_secret: 'whsec_x',
      }),
    ).toBe(true);
    const { production: _, ...without } = valid;
    expect(isInicioSnapshotBody(without)).toBe(false);
    expect(
      isInicioSnapshotBody({ ...valid, production: { ...production, key_prefix: 'zp_test_7Kx2' } }),
    ).toBe(false);
    expect(
      isInicioSnapshotBody({ ...valid, production: { ...production, instance_id: 'proj_x' } }),
    ).toBe(false);
    expect(isInicioSnapshotBody({ ...valid, live_key: 'zp_test_x' })).toBe(false);
  });
});
