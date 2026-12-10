import type { ApiKeyBody } from '@zapet/contracts';
import { describe, expect, it } from 'vitest';
import { createKeysApi, KeysRequestError, toApiKeyItem } from './http';

const API = 'https://api.exemplo.test';

const body: ApiKeyBody = {
  id: 'key_7Kx2aP9',
  project_id: 'proj_abc',
  mode: 'live',
  name: 'Produção · Vercel',
  prefix: 'zp_live_7Kx2',
  status: 'active',
  last_used_at: '2026-12-10T14:28:00.000Z',
  revoked_at: null,
  created_at: '2026-06-02T12:00:00.000Z',
};

interface Call {
  readonly url: string;
  readonly init: RequestInit;
}

function server(status: number, response: unknown) {
  const calls: Call[] = [];
  const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), init: init ?? {} });
    return new Response(JSON.stringify(response), {
      status,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as typeof globalThis.fetch;
  return { calls, api: createKeysApi({ baseUrl: `${API}/`, fetch }) };
}

describe('createKeysApi', () => {
  it('lista pelas rotas de sessão do painel, com o cookie e os filtros', async () => {
    const { api, calls } = server(200, { data: [body, { id: 'quebrada' }], has_more: false });

    const keys = await api.list({ projectId: 'all', mode: 'live' });

    expect(calls[0]?.url).toBe(`${API}/dashboard/keys?project_id=all&mode=live`);
    expect(calls[0]?.init.method).toBe('GET');
    expect(calls[0]?.init.credentials).toBe('include');
    expect(keys).toEqual([
      {
        id: 'key_7Kx2aP9',
        projectId: 'proj_abc',
        mode: 'live',
        name: 'Produção · Vercel',
        prefix: 'zp_live_7Kx2',
        status: 'active',
        createdAt: '2026-06-02T12:00:00.000Z',
        lastUsedAt: '2026-12-10T14:28:00.000Z',
        revokedAt: null,
      },
    ]);
  });

  it('cria e devolve a key inteira só nessa resposta, sem cache', async () => {
    const secret = 'zp_live_exemploDeTesteSemValor00';
    const { api, calls } = server(201, { ...body, last_used_at: null, key: secret });

    const created = await api.create({ projectId: 'proj_abc', mode: 'live', name: 'Produção' });

    expect(calls[0]?.url).toBe(`${API}/dashboard/keys`);
    expect(calls[0]?.init.method).toBe('POST');
    expect(calls[0]?.init.cache).toBe('no-store');
    expect(JSON.parse(String(calls[0]?.init.body))).toEqual({
      project_id: 'proj_abc',
      mode: 'live',
      name: 'Produção',
    });
    expect(created.secret).toBe(secret);
    expect(JSON.stringify(created.key)).not.toContain(secret);
  });

  it('recusa uma criação que não trouxe a key', async () => {
    const { api } = server(201, body);
    await expect(
      api.create({ projectId: 'proj_abc', mode: 'live', name: 'Produção' }),
    ).rejects.toBeInstanceOf(KeysRequestError);
  });

  it('revoga pelo id público', async () => {
    const { api, calls } = server(200, {
      ...body,
      status: 'revoked',
      revoked_at: '2026-12-10T14:31:00.000Z',
    });

    const revoked = await api.revoke('key_7Kx2aP9');

    expect(calls[0]?.url).toBe(`${API}/dashboard/keys/key_7Kx2aP9/revoke`);
    expect(calls[0]?.init.method).toBe('POST');
    expect(revoked.status).toBe('revoked');
    expect(revoked.revokedAt).toBe('2026-12-10T14:31:00.000Z');
  });

  it('erro da API vira KeysRequestError com o texto pronto', async () => {
    const { api } = server(422, {
      code: 'validation_failed',
      detail: 'O projeto já tem 20 keys ativas, o máximo permitido.',
      hint: 'Revogue as keys sem uso deste projeto antes de criar outra.',
    });

    const error = await api.list({ projectId: 'proj_abc', mode: 'test' }).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(KeysRequestError);
    expect(error).toMatchObject({
      status: 422,
      code: 'validation_failed',
      detail: 'O projeto já tem 20 keys ativas, o máximo permitido.',
    });
  });

  it('não oferece renomear nem trocar enquanto a API não tem essas rotas', () => {
    const { api } = server(200, {});
    expect(api.rename).toBeUndefined();
    expect(api.rotate).toBeUndefined();
  });
});

describe('toApiKeyItem', () => {
  it('recusa o que não tem o formato de uma key', () => {
    expect(toApiKeyItem(null)).toBeNull();
    expect(toApiKeyItem({ ...body, mode: 'prod' })).toBeNull();
    expect(toApiKeyItem({ ...body, prefix: undefined })).toBeNull();
  });

  it('key sem nome e revogada', () => {
    expect(
      toApiKeyItem({ ...body, name: null, status: 'revoked', revoked_at: '2026-12-01T00:00:00Z' }),
    ).toMatchObject({ name: null, status: 'revoked', revokedAt: '2026-12-01T00:00:00Z' });
  });
});
