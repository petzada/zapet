import { describe, expect, it } from 'vitest';
import { getMode, MODE_STORAGE_KEY, PROJECT_STORAGE_KEY, resolveProjectId } from './prefs';
import { createProjectsApi, workspaceFromProjects } from './projects';
import { createSessionApi, SessionRequestError } from './session';
import { fakeMe } from './testing/fakes';
import { ALL_PROJECTS, DEFAULT_PROJECT_NAME, defaultWorkspace, initials } from './workspace';

interface Call {
  readonly url: string;
  readonly init: RequestInit | undefined;
}

function fakeFetch(respond: (url: string) => Response): { fetch: typeof fetch; calls: Call[] } {
  const calls: Call[] = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, init });
    return respond(url);
  }) as typeof fetch;
  return { fetch: fetchImpl, calls };
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

describe('createSessionApi', () => {
  it('lê a sessão em GET /auth/me, com o cookie', async () => {
    const { fetch, calls } = fakeFetch(() => json(fakeMe));
    const api = createSessionApi({ baseUrl: 'https://api.test/', fetch });

    expect(await api.me()).toEqual(fakeMe);
    expect(calls[0]?.url).toBe('https://api.test/auth/me');
    expect(calls[0]?.init?.credentials).toBe('include');
  });

  it('devolve null sem sessão (401)', async () => {
    const { fetch } = fakeFetch(() => json({ code: 'invalid_api_key' }, 401));
    expect(await createSessionApi({ baseUrl: 'https://api.test', fetch }).me()).toBeNull();
  });

  it('falha com o status quando a API falha', async () => {
    const { fetch } = fakeFetch(() => json({}, 500));
    const api = createSessionApi({ baseUrl: 'https://api.test', fetch });
    await expect(api.me()).rejects.toMatchObject({ status: 500 });
    await expect(api.me()).rejects.toBeInstanceOf(SessionRequestError);
  });

  it('sai com POST /auth/sign-out', async () => {
    const { fetch, calls } = fakeFetch(() => json({ success: true }));
    await createSessionApi({ baseUrl: 'https://api.test', fetch }).signOut();

    expect(calls[0]?.url).toBe('https://api.test/auth/sign-out');
    expect(calls[0]?.init?.method).toBe('POST');
    expect(calls[0]?.init?.credentials).toBe('include');
  });

  it('sair falha quando a API falha', async () => {
    const { fetch } = fakeFetch(() => json({}, 503));
    const api = createSessionApi({ baseUrl: 'https://api.test', fetch });
    await expect(api.signOut()).rejects.toBeInstanceOf(SessionRequestError);
  });
});

describe('createProjectsApi', () => {
  it('lista os projetos em GET /dashboard/projects, com o cookie', async () => {
    const { fetch, calls } = fakeFetch(() =>
      json({
        data: [
          { id: 'p1', name: 'Meu projeto', is_default: true, instance_count: 1 },
          { id: 'p2', name: 'Agendamentos', is_default: false, instance_count: 0 },
        ],
        has_more: false,
      }),
    );
    const list = await createProjectsApi({ baseUrl: 'https://api.test', fetch }).list();

    expect(list).toEqual([
      { id: 'p1', name: 'Meu projeto' },
      { id: 'p2', name: 'Agendamentos' },
    ]);
    expect(calls[0]?.url).toBe('https://api.test/dashboard/projects');
    expect(calls[0]?.init?.credentials).toBe('include');
    expect(calls[0]?.init?.method).toBeUndefined();
  });

  it('falha com o status quando a API falha', async () => {
    const { fetch } = fakeFetch(() => json({}, 500));
    await expect(
      createProjectsApi({ baseUrl: 'https://api.test', fetch }).list(),
    ).rejects.toMatchObject({ status: 500 });
  });

  it('monta a área de trabalho com os projetos da conta', async () => {
    const loader = workspaceFromProjects({ list: async () => [{ id: 'p9', name: 'Loja' }] });
    const workspace = await loader(fakeMe);
    expect(workspace.projects).toEqual([{ id: 'p9', name: 'Loja' }]);
    expect(workspace.orgName).toBe(fakeMe.user.name);
  });

  it('sem projeto na resposta, fica o projeto padrão da sessão', async () => {
    const workspace = await workspaceFromProjects({ list: async () => [] })(fakeMe);
    expect(workspace.projects).toEqual([
      { id: fakeMe.account?.default_project_id, name: DEFAULT_PROJECT_NAME },
    ]);
  });
});

describe('padrões da casca', () => {
  it('quem acabou de entrar tem "Meu projeto" e o sandbox sem plano', () => {
    const workspace = defaultWorkspace(fakeMe);
    expect(workspace.projects[0]?.name).toBe('Meu projeto');
    expect(workspace.planLabel).toBe('Sandbox · sem plano ainda');
    expect(workspace.instanceAlerts).toBe(0);
  });

  it('sem nome, a organização aparece pelo e-mail', () => {
    const me = { ...fakeMe, user: { ...fakeMe.user, name: ' ' } };
    expect(defaultWorkspace(me).orgName).toBe(fakeMe.user.email);
  });

  it('iniciais vêm dos dois primeiros nomes', () => {
    expect(initials('Rafaela Cristina Albuquerque')).toBe('RC');
    expect(initials('ana')).toBe('A');
    expect(initials('  ')).toBe('');
  });

  it('o modo começa em teste e ignora valor estranho salvo', () => {
    localStorage.clear();
    expect(getMode()).toBe('test');
    localStorage.setItem(MODE_STORAGE_KEY, 'live');
    expect(getMode()).toBe('live');
    localStorage.setItem(MODE_STORAGE_KEY, 'xpto');
    expect(getMode()).toBe('test');
  });

  it('o projeto salvo só vale se ainda existe; "todos" só com mais de um', () => {
    const one = [{ id: 'a', name: 'A' }];
    const two = [...one, { id: 'b', name: 'B' }];
    localStorage.clear();
    expect(resolveProjectId(two)).toBe('a');
    localStorage.setItem(PROJECT_STORAGE_KEY, 'b');
    expect(resolveProjectId(two)).toBe('b');
    expect(resolveProjectId(one)).toBe('a');
    localStorage.setItem(PROJECT_STORAGE_KEY, ALL_PROJECTS);
    expect(resolveProjectId(two)).toBe(ALL_PROJECTS);
    expect(resolveProjectId(one)).toBe('a');
  });
});
