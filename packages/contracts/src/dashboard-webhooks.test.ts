import { describe, expect, it } from 'vitest';
import {
  DASHBOARD_LIVE_PATH,
  DASHBOARD_LIVE_PING,
  DASHBOARD_LIVE_PONG,
  DASHBOARD_WEBHOOKS_PATH,
} from './dashboard-webhooks.js';

describe('Webhooks do painel (F2-10 a F2-12, F2-26)', () => {
  it('mora em /dashboard/webhooks e o inspetor em /dashboard/live', () => {
    expect(DASHBOARD_WEBHOOKS_PATH).toBe('/dashboard/webhooks');
    expect(DASHBOARD_LIVE_PATH).toBe('/dashboard/live');
  });

  it('o painel mantém a conexão ao vivo com ping/pong em texto', () => {
    expect(DASHBOARD_LIVE_PING).toBe('ping');
    expect(DASHBOARD_LIVE_PONG).toBe('pong');
  });
});
