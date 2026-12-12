import { describe, expect, it } from 'vitest';
import { createFerramentasApi, FerramentasRequestError, toConnectedTool } from './http';

interface Seen {
  url: string;
  init: RequestInit | undefined;
}

function server(status: number, body: unknown) {
  const seen: Seen[] = [];
  const fetch: typeof globalThis.fetch = async (input, init) => {
    seen.push({ url: String(input), init });
    return new Response(JSON.stringify(body), {
      status,
      headers: { 'Content-Type': 'application/json' },
    });
  };
  return { seen, api: createFerramentasApi({ baseUrl: 'https://api.example.test/', fetch }) };
}

const authorization = {
  id: 'mcpa_1',
  project_id: 'proj_1',
  project_name: 'Loja',
  mode: 'test',
  client_name: 'Cursor',
  client_id: 'cli_1',
  user_email: 'ana@exemplo.test',
  status: 'active',
  authorized_at: '2026-12-10T10:00:00.000Z',
  last_used_at: null,
  revoked_at: null,
};

describe('createFerramentasApi (rotas /dashboard/mcp da F5-03)', () => {
  it('lista por projeto, com o cookie da sessão e sem cache', async () => {
    const { seen, api } = server(200, { data: [authorization, { id: 1 }], has_more: false });
    const tools = await api.list('proj_1');
    expect(seen[0]?.url).toBe(
      'https://api.example.test/dashboard/mcp/authorizations?project_id=proj_1',
    );
    expect(seen[0]?.init?.credentials).toBe('include');
    expect(seen[0]?.init?.cache).toBe('no-store');
    // O item fora do contrato some; o resto vira o formato da tela.
    expect(tools).toEqual([
      {
        id: 'mcpa_1',
        projectId: 'proj_1',
        projectName: 'Loja',
        mode: 'test',
        clientName: 'Cursor',
        clientId: 'cli_1',
        userEmail: 'ana@exemplo.test',
        status: 'active',
        authorizedAt: '2026-12-10T10:00:00.000Z',
        lastUsedAt: null,
        revokedAt: null,
      },
    ]);
  });

  it('sem projeto, lista todos', async () => {
    const { seen, api } = server(200, { data: [], has_more: false });
    await api.list(null);
    expect(seen[0]?.url).toBe('https://api.example.test/dashboard/mcp/authorizations');
  });

  it('desconecta pelo id', async () => {
    const { seen, api } = server(200, {
      ...authorization,
      status: 'revoked',
      revoked_at: '2026-12-10T11:00:00.000Z',
    });
    const tool = await api.revoke('mcpa_1');
    expect(seen[0]?.url).toBe(
      'https://api.example.test/dashboard/mcp/authorizations/mcpa_1/revoke',
    );
    expect(seen[0]?.init?.method).toBe('POST');
    expect(tool.status).toBe('revoked');
  });

  it('lê quem pede pela query do pedido OAuth, como veio', async () => {
    const { seen, api } = server(200, {
      client_id: 'cli_1',
      client_name: 'Claude',
      user_email: 'ana@exemplo.test',
      projects: [{ id: 'proj_1', name: 'Loja', is_default: true }],
      default_mode: 'test',
      account_status: 'suspended',
    });
    const info = await api.authorizeInfo('?client_id=cli_1&sig=abc');
    expect(seen[0]?.url).toBe(
      'https://api.example.test/dashboard/mcp/authorize?client_id=cli_1&sig=abc',
    );
    expect(info).toEqual({
      clientId: 'cli_1',
      clientName: 'Claude',
      userEmail: 'ana@exemplo.test',
      projects: [{ id: 'proj_1', name: 'Loja', isDefault: true }],
      defaultMode: 'test',
      accountStatus: 'suspended',
    });
  });

  it('autoriza com projeto e modo; cancelar manda só accept false', async () => {
    const { seen, api } = server(200, {
      redirect_url: 'http://127.0.0.1:1/cb?code=x',
      authorization_id: 'mcpa_2',
    });
    const result = await api.authorize({
      oauthQuery: 'client_id=cli_1',
      accept: true,
      projectId: 'proj_1',
      mode: 'live',
    });
    expect(result).toEqual({
      redirectUrl: 'http://127.0.0.1:1/cb?code=x',
      authorizationId: 'mcpa_2',
    });
    expect(JSON.parse(String(seen[0]?.init?.body))).toEqual({
      oauth_query: 'client_id=cli_1',
      accept: true,
      project_id: 'proj_1',
      mode: 'live',
    });
    await api.authorize({ oauthQuery: 'client_id=cli_1', accept: false });
    expect(JSON.parse(String(seen[1]?.init?.body))).toEqual({
      oauth_query: 'client_id=cli_1',
      accept: false,
    });
  });

  it('erro vira FerramentasRequestError com o texto do problem+json', async () => {
    const { api } = server(401, {
      code: 'invalid_api_key',
      detail: 'Sessão ausente ou expirada.',
      hint: 'Entre de novo.',
    });
    const error = await api.list(null).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(FerramentasRequestError);
    expect((error as FerramentasRequestError).signedOut).toBe(true);
    expect((error as FerramentasRequestError).detail).toBe('Sessão ausente ou expirada.');
  });

  it('corpo fora do contrato é erro, não tela quebrada', async () => {
    const { api } = server(200, { nada: true });
    await expect(api.authorizeInfo('client_id=x')).rejects.toBeInstanceOf(FerramentasRequestError);
    expect(toConnectedTool({ id: 'x', mode: 'outro' })).toBeNull();
  });
});
