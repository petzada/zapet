import { describe, expect, it } from 'vitest';
import { DASHBOARD_INSTANCES_PATH, isInstanceSettingsBody } from './dashboard-instances.js';

describe('Instâncias do painel (F2-24)', () => {
  it('mora em /dashboard/instances', () => {
    expect(DASHBOARD_INSTANCES_PATH).toBe('/dashboard/instances');
  });

  it('aceita as configurações do contrato', () => {
    expect(isInstanceSettingsBody({ store_conversations: true, mcp_send: false })).toBe(true);
  });

  it('recusa configurações fora do contrato', () => {
    expect(isInstanceSettingsBody(null)).toBe(false);
    expect(isInstanceSettingsBody([])).toBe(false);
    expect(isInstanceSettingsBody({ store_conversations: true })).toBe(false);
    expect(isInstanceSettingsBody({ store_conversations: 'sim', mcp_send: false })).toBe(false);
  });
});
