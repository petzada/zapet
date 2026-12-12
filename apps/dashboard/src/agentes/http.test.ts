import type { DashboardAgent } from '@zapet/contracts';
import { describe, expect, it } from 'vitest';
import { AgentesRequestError, createAgentesApi } from './http';

const BASE = 'https://api.exemplo.test';
const PROJECT = 'proj_0123456789abcdefghijkl';
const ID = 'agt_0123456789abcdefghijkl';
const INSTANCE = 'inst_0123456789abcdefghijkl';

const agent = (over: Partial<DashboardAgent> = {}): DashboardAgent => ({
  id: ID,
  project_id: PROJECT,
  mode: 'live',
  instance_id: INSTANCE,
  name: 'Recepção',
  template: 'support',
  instructions: 'Atenda com calma.',
  schedule: null,
  tools: ['knowledge_base', 'handoff'],
  routing: null,
  status: 'enabled',
  created_at: '2026-12-10T12:00:00.000Z',
  updated_at: '2026-12-10T12:00:00.000Z',
  instance: {
    id: INSTANCE,
    name: 'Recepção',
    phone: '+5511977771020',
    status: 'connected',
    store_conversations: true,
  },
  clients_served: 1012,
  paused_handoff: 3,
  paused_phone: 1,
  ...over,
});

const json = (value: unknown, status = 200) =>
  new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } });

function recorder(respond: (method: string, url: string) => Response) {
  const calls: { method: string; url: string; init: RequestInit | undefined }[] = [];
  const fetch = async (url: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ method: init?.method ?? 'GET', url: String(url), init });
    return respond(init?.method ?? 'GET', String(url));
  };
  return { calls, fetch: fetch as typeof globalThis.fetch };
}

describe('createAgentesApi (F8-08)', () => {
  it('fala com /dashboard/agents pela sessão e converte o agente do contrato', async () => {
    const { calls, fetch } = recorder((method, url) => {
      if (method === 'DELETE') return new Response(null, { status: 204 });
      if (url.includes('/summary')) {
        return json({
          plan: { id: 'agents_3', name: 'Agentes 3' },
          usage: {
            served: 2412,
            included: 3000,
            hard_limit: 3600,
            state: 'warning',
            percent: 80,
            period_start: '2026-12-01T03:00:00.000Z',
            resets_at: '2027-01-01T03:00:00.000Z',
          },
        });
      }
      if (method === 'GET' && url.includes('?')) return json({ data: [agent()], has_more: false });
      return json(agent({ status: 'disabled' }), method === 'POST' ? 201 : 200);
    });
    const api = createAgentesApi({ baseUrl: `${BASE}/`, fetch });

    const [listed] = await api.list(PROJECT, 'live');
    expect(listed).toMatchObject({
      id: ID,
      projectId: PROJECT,
      number: { id: INSTANCE, phone: '+55 11 97777-1020', storeConversations: true },
      clientsServed: 1012,
      pausedHandoff: 3,
      status: 'enabled',
    });
    expect((await api.summary()).usage).toEqual({
      served: 2412,
      included: 3000,
      hardLimit: 3600,
      state: 'warning',
      percent: 80,
      periodStart: '2026-12-01T03:00:00.000Z',
      resetsAt: '2027-01-01T03:00:00.000Z',
    });
    await api.create({
      projectId: PROJECT,
      mode: 'live',
      instanceId: INSTANCE,
      template: 'support',
    });
    expect((await api.update(ID, { enabled: false, instanceId: INSTANCE })).status).toBe(
      'disabled',
    );
    await api.remove(ID);

    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([
      `GET ${BASE}/dashboard/agents?project_id=${PROJECT}&mode=live`,
      `GET ${BASE}/dashboard/agents/summary`,
      `POST ${BASE}/dashboard/agents`,
      `PATCH ${BASE}/dashboard/agents/${ID}`,
      `DELETE ${BASE}/dashboard/agents/${ID}`,
    ]);
    expect(calls.every((c) => c.init?.credentials === 'include')).toBe(true);
    expect(JSON.parse(String(calls[2]?.init?.body))).toEqual({
      project_id: PROJECT,
      mode: 'live',
      instance_id: INSTANCE,
      template: 'support',
    });
    expect(JSON.parse(String(calls[3]?.init?.body))).toEqual({
      instance_id: INSTANCE,
      enabled: false,
    });
    // Nenhuma key no navegador: só o cookie da sessão.
    expect(calls.some((c) => JSON.stringify(c.init?.headers ?? {}).includes('Authorization'))).toBe(
      false,
    );
  });

  it('o 402 do degrau vira erro com o hint do servidor', async () => {
    const { fetch } = recorder(() =>
      json(
        {
          type: 'https://zapet.dev/erros/plan_upgrade_required',
          code: 'plan_upgrade_required',
          title: 'Plano',
          status: 402,
          detail: 'O seu plano não libera: Google Agenda.',
          hint: 'Vem a partir do Agentes 3.',
        },
        402,
      ),
    );
    const api = createAgentesApi({ baseUrl: BASE, fetch });
    const error = await api.update(ID, { tools: ['google_calendar'] }).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(AgentesRequestError);
    expect((error as AgentesRequestError).status).toBe(402);
    expect((error as AgentesRequestError).code).toBe('plan_upgrade_required');
    expect((error as AgentesRequestError).hint).toBe('Vem a partir do Agentes 3.');
  });

  it('resposta fora do contrato vira 502', async () => {
    const { fetch } = recorder(() => json({ data: [{ id: 1 }] }));
    const api = createAgentesApi({ baseUrl: BASE, fetch });
    await expect(api.list(PROJECT, 'test')).rejects.toMatchObject({ status: 502 });
  });
});
