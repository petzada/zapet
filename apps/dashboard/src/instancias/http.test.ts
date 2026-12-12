import type { DashboardInstance } from '@zapet/contracts';
import { describe, expect, it } from 'vitest';
import { createInstanciasApi, InstanciasRequestError, toInstance } from './http';

const BASE = 'https://api.exemplo.test';
const PROJECT = 'proj_0123456789abcdefghijkl';
const ID = 'inst_0123456789abcdefghijkl';

const instance = (over: Partial<DashboardInstance> = {}): DashboardInstance => ({
  id: ID,
  project_id: PROJECT,
  name: 'Loja',
  mode: 'test',
  status: 'connected',
  connected_phone: '+5511900001234',
  created_at: '2026-12-10T12:00:00.000Z',
  updated_at: '2026-12-10T12:00:00.000Z',
  down_since: null,
  ...over,
});

const json = (value: unknown, status = 200) =>
  new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } });

function recorder(respond: (method: string, url: string) => Response) {
  const calls: { url: string; init: RequestInit | undefined }[] = [];
  const fetch = async (url: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(url), init });
    return respond(init?.method ?? 'GET', String(url));
  };
  return { calls, fetch: fetch as typeof globalThis.fetch };
}

describe('createInstanciasApi (F2-24)', () => {
  it('fala com /dashboard/instances pela sessão e converte a instância do contrato', async () => {
    const { calls, fetch } = recorder((method, url) => {
      if (method === 'DELETE') return new Response(null, { status: 204 });
      if (url.endsWith('/settings'))
        return json({ store_conversations: false, retention_days: 30 });
      if (method === 'GET') return json({ data: [instance()], has_more: false });
      return json(instance({ name: 'Loja nova' }), method === 'POST' ? 201 : 200);
    });
    const api = createInstanciasApi({ baseUrl: `${BASE}/`, fetch });

    expect(await api.list(PROJECT)).toEqual([
      {
        id: ID,
        projectId: PROJECT,
        name: 'Loja',
        mode: 'test',
        phone: '+55 11 90000-1234',
        status: 'connected',
        createdAt: '2026-12-10T12:00:00.000Z',
        downSince: null,
      },
    ]);
    expect((await api.create(PROJECT, 'Loja nova')).name).toBe('Loja nova');
    expect((await api.rename(ID, 'Loja nova')).name).toBe('Loja nova');
    expect(await api.settings(ID)).toEqual({ storeConversations: false, retentionDays: 30 });
    expect(await api.saveSettings(ID, { storeConversations: false })).toEqual({
      storeConversations: false,
      retentionDays: 30,
    });
    await api.remove(ID);

    expect(calls.map((c) => `${c.init?.method} ${c.url}`)).toEqual([
      `GET ${BASE}/dashboard/instances?project_id=${PROJECT}&mode=test&limit=100`,
      `POST ${BASE}/dashboard/instances`,
      `PATCH ${BASE}/dashboard/instances/${ID}`,
      `GET ${BASE}/dashboard/instances/${ID}/settings`,
      `PATCH ${BASE}/dashboard/instances/${ID}/settings`,
      `DELETE ${BASE}/dashboard/instances/${ID}`,
    ]);
    expect(calls.every((c) => c.init?.credentials === 'include')).toBe(true);
    expect(calls[1]?.init?.body).toBe(
      JSON.stringify({ project_id: PROJECT, mode: 'test', name: 'Loja nova' }),
    );
    expect(calls[2]?.init?.body).toBe(JSON.stringify({ name: 'Loja nova' }));
    expect(calls[4]?.init?.body).toBe(JSON.stringify({ store_conversations: false }));
  });

  it('erro da API vira InstanciasRequestError com o problem+json', async () => {
    const { fetch } = recorder(() =>
      json({ code: 'validation_failed', detail: 'Já são 5.', hint: 'Exclua uma.' }, 422),
    );
    const api = createInstanciasApi({ baseUrl: BASE, fetch });

    const error = await api.create(PROJECT, 'Loja').catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(InstanciasRequestError);
    expect(error).toMatchObject({
      status: 422,
      code: 'validation_failed',
      detail: 'Já são 5.',
      hint: 'Exclua uma.',
    });
  });

  it('resposta fora do contrato também é erro', async () => {
    const { fetch } = recorder(() => json({ data: [{ id: ID }] }));
    const api = createInstanciasApi({ baseUrl: BASE, fetch });

    await expect(api.list(PROJECT)).rejects.toBeInstanceOf(InstanciasRequestError);
  });

  it('sem número e com estado desconhecido: sem telefone e tratada como sem conexão', () => {
    const body = instance({
      connected_phone: null,
      status: 'paused' as DashboardInstance['status'],
    });
    expect(toInstance(body)).toMatchObject({ phone: null, status: 'disconnected' });
  });
});
