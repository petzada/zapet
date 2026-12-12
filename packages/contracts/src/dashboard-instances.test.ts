import { describe, expect, it } from 'vitest';
import {
  DASHBOARD_INSTANCES_PATH,
  isDashboardDeletedInstanceBody,
  isDashboardInstancesSummaryBody,
  isInstanceSettingsBody,
} from './dashboard-instances.js';

describe('Instâncias do painel (F2-24, F3-20)', () => {
  it('mora em /dashboard/instances', () => {
    expect(DASHBOARD_INSTANCES_PATH).toBe('/dashboard/instances');
  });

  it('aceita as configurações do contrato', () => {
    expect(isInstanceSettingsBody({ store_conversations: true, retention_days: 7 })).toBe(true);
  });

  it('recusa configurações fora do contrato (o envio pelo MCP saiu com a D-141)', () => {
    expect(isInstanceSettingsBody(null)).toBe(false);
    expect(isInstanceSettingsBody([])).toBe(false);
    expect(isInstanceSettingsBody({ store_conversations: true })).toBe(false);
    expect(isInstanceSettingsBody({ store_conversations: true, mcp_send: false })).toBe(false);
    expect(isInstanceSettingsBody({ store_conversations: 'sim', retention_days: 7 })).toBe(false);
  });

  it('aceita o resumo com e sem plano', () => {
    expect(
      isDashboardInstancesSummaryBody({
        tenant_status: 'active',
        suspension_reason: null,
        plan: null,
        live_instances: 0,
        next: 'no_plan',
      }),
    ).toBe(true);
    expect(
      isDashboardInstancesSummaryBody({
        tenant_status: 'suspended',
        suspension_reason: 'abuse',
        plan: {
          id: 'agents_10',
          name: 'Agentes 10',
          included: 10,
          extras: 2,
          extras_limit: 5,
          retention_days: 30,
        },
        live_instances: 12,
        next: 'extra_required',
      }),
    ).toBe(true);
    expect(
      isDashboardInstancesSummaryBody({
        tenant_status: 'active',
        suspension_reason: null,
        plan: null,
        live_instances: 0,
        next: 'talvez',
      }),
    ).toBe(false);
    expect(
      isDashboardInstancesSummaryBody({
        tenant_status: 'suspended',
        suspension_reason: 'fraude',
        plan: null,
        live_instances: 0,
        next: 'no_plan',
      }),
    ).toBe(false);
  });

  it('aceita a instância excluída', () => {
    expect(
      isDashboardDeletedInstanceBody({
        id: 'inst_x',
        project_id: 'proj_x',
        name: 'Bot',
        phone: null,
        deleted_by: null,
        deleted_at: '2026-12-09T10:00:00Z',
        purge_at: '2026-12-16T23:59:00Z',
        conversations: 3,
      }),
    ).toBe(true);
    expect(isDashboardDeletedInstanceBody({ id: 'inst_x' })).toBe(false);
  });
});
