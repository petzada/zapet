import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ANSWERS_STORAGE_KEY } from '../auth';
import { Keys } from '../keys/Keys';
import { createFakeKeys } from '../keys/testing/fakes';
import { MODE_STORAGE_KEY, PROJECT_STORAGE_KEY, shellRoutes } from '../shell';
import { createFakeSession, fakeLiveWorkspace, fakeMe } from '../shell/testing/fakes';
import { cursorInstallLink, mcpUrl, preferredTool, toolInitials } from './content';
import { TOOLS_POLL_MS } from './Ferramentas';
import { createFakeFerramentas, type FakeFerramentasOptions, fakeTools } from './testing/fakes';

const NOW = new Date('2026-12-10T14:31:00.000Z');
const now = () => NOW;
const API = 'https://api.example.test';

interface OpenOptions extends FakeFerramentasOptions {
  readonly role?: string;
  readonly project?: string;
  readonly path?: string;
}

function open(options: OpenOptions = {}) {
  const { role = 'owner', project, path = '/keys?aba=ferramentas', ...fakeOptions } = options;
  localStorage.setItem(MODE_STORAGE_KEY, 'live');
  if (project) localStorage.setItem(PROJECT_STORAGE_KEY, project);
  const tools = createFakeFerramentas({ now, ...fakeOptions });
  const me = fakeMe.account ? { ...fakeMe, account: { ...fakeMe.account, role } } : fakeMe;
  const router = createMemoryRouter(
    shellRoutes({
      services: {
        session: createFakeSession({ me }),
        loadWorkspace: async () => fakeLiveWorkspace,
      },
      pages: {
        keys: (
          <Keys api={createFakeKeys({ now })} tools={{ api: tools, apiOrigin: API }} now={now} />
        ),
      },
    }),
    { initialEntries: [path] },
  );
  render(<RouterProvider router={router} />);
  return { tools, user: userEvent.setup() };
}

const row = async (name: string): Promise<HTMLElement> => {
  const item = (await screen.findByText(name, { selector: '.nm' })).closest('li');
  if (!item) throw new Error(`A linha "${name}" não está na lista.`);
  return item;
};

beforeEach(() => {
  localStorage.clear();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('Ferramentas de IA em API keys (ferramentas.html, quadro 01)', () => {
  it('abre na aba pelo link, com o número de conectadas e a lista do projeto', async () => {
    const { tools } = open({ tools: fakeTools(NOW) });
    const tab = await screen.findByRole('tab', { name: /Ferramentas de IA/ });
    expect(tab.getAttribute('aria-selected')).toBe('true');
    expect(await screen.findByRole('heading', { name: 'Conectadas a Meu projeto' })).toBeTruthy();
    expect(tools.calls.list).toContain('proj_fake_padrao');
    // Só as 3 de "Meu projeto"; a de Agendamentos fica de fora.
    await waitFor(() => expect(within(tab).getByText('3')).toBeTruthy());
    const cursor = await row('Cursor');
    expect(within(cursor).getByText('produção')).toBeTruthy();
    expect(within(cursor).getByText('usou há 2 min')).toBeTruthy();
    // Dono vê de quem é cada ferramenta.
    const windsurf = await row('Windsurf');
    expect(within(windsurf).getByText(/joao\.pedro@/)).toBeTruthy();
    expect(within(windsurf).getByText('sem uso há 34 dias')).toBeTruthy();
    expect(screen.queryByText('Claude')).toBeNull();
  });

  it('membro não vê o e-mail de quem conectou', async () => {
    open({ role: 'member', tools: fakeTools(NOW).slice(1, 2) });
    const claude = await row('Claude Code');
    expect(within(claude).queryByText(/joao\.pedro@/)).toBeNull();
  });

  it('com todos os projetos, a linha diz de qual projeto é', async () => {
    open({ tools: fakeTools(NOW), project: 'all' });
    expect(await screen.findByRole('heading', { name: 'Ferramentas conectadas' })).toBeTruthy();
    expect(within(await row('Claude')).getByText(/Agendamentos/)).toBeTruthy();
  });

  it('conectar: endereço do MCP, sem key, e o jeito de cada ferramenta', async () => {
    const { user } = open();
    expect(await screen.findByRole('heading', { name: 'Conectar a sua IA' })).toBeTruthy();
    const add = screen.getByRole('link', { name: /Adicionar ao Cursor/ });
    expect(add.getAttribute('href')).toBe(cursorInstallLink(`${API}/mcp`));
    expect(screen.getByText(/"url": "https:\/\/api\.example\.test\/mcp"/)).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Claude Code' }));
    expect(
      screen.getByText('claude mcp add --transport http zapet https://api.example.test/mcp'),
    ).toBeTruthy();
    expect(screen.queryByRole('link', { name: /Adicionar ao Cursor/ })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Windsurf' }));
    expect(screen.getByText(/"serverUrl"/)).toBeTruthy();
    // Nenhum jeito pede key.
    expect(document.body.textContent).not.toMatch(/zp_(test|live)_/);
  });

  it('a ferramenta das 2 perguntas vem marcada (quadro 02)', async () => {
    localStorage.setItem(
      ANSWERS_STORAGE_KEY,
      JSON.stringify({ building: 'bot', tool: 'claude_code' }),
    );
    open();
    const chip = await screen.findByRole('button', { name: 'Claude Code' });
    expect(chip.getAttribute('aria-pressed')).toBe('true');
  });
});

describe('estados da lista (ferramentas.html, quadro 02 e S2)', () => {
  it('nenhuma conectada', async () => {
    open();
    expect(
      await screen.findByRole('heading', { name: 'Nenhuma ferramenta conectada' }),
    ).toBeTruthy();
  });

  it('carregando', async () => {
    open({ holdList: true });
    expect(await screen.findByRole('status', { name: 'Carregando as ferramentas' })).toBeTruthy();
  });

  it('não carregou: erro no card e tentar de novo', async () => {
    const { tools, user } = open({ failList: true });
    expect(
      await screen.findByText('Não conseguimos carregar as ferramentas conectadas.'),
    ).toBeTruthy();
    // A coluna de conectar continua.
    expect(screen.getByRole('heading', { name: 'Conectar a sua IA' })).toBeTruthy();
    const before = tools.calls.list.length;
    await user.click(screen.getByRole('button', { name: 'Tentar de novo' }));
    await waitFor(() => expect(tools.calls.list.length).toBe(before + 1));
  });

  it('desconectar confirma o efeito, corta na hora e mostra o toast', async () => {
    const { tools, user } = open({ tools: fakeTools(NOW) });
    await user.click(
      within(await row('Windsurf')).getByRole('button', { name: 'Desconectar Windsurf' }),
    );
    const dialog = screen.getByRole('dialog', { name: 'Desconectar o Windsurf?' });
    expect(
      within(dialog).getByText(/perde acesso a Meu projeto \(modo produção\) na hora/),
    ).toBeTruthy();
    await user.click(within(dialog).getByRole('button', { name: 'Desconectar' }));
    expect(await screen.findByText('Windsurf desconectado')).toBeTruthy();
    expect(tools.calls.revoke).toEqual(['mcpa_fake_windsurf']);
    expect(screen.queryByRole('dialog')).toBeNull();
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'Desconectar Windsurf' })).toBeNull(),
    );
  });

  it('desconectar que falha avisa no modal e a ferramenta continua', async () => {
    const { user } = open({ tools: fakeTools(NOW), failRevoke: true });
    await user.click(
      within(await row('Cursor')).getByRole('button', { name: 'Desconectar Cursor' }),
    );
    await user.click(screen.getByRole('button', { name: 'Desconectar' }));
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.getByRole('dialog')).toBeTruthy();
  });

  it('conectou agora: aparece sem recarregar, com a confirmação', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { tools } = open();
    await screen.findByRole('heading', { name: 'Nenhuma ferramenta conectada' });
    const [cursor] = fakeTools(NOW);
    if (!cursor) throw new Error('fake sem ferramentas');
    tools.connect({ ...cursor, id: 'mcpa_novo', lastUsedAt: NOW.toISOString() });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(TOOLS_POLL_MS);
    });
    expect(await screen.findByText('Cursor conectado')).toBeTruthy();
    expect(await row('Cursor')).toBeTruthy();
  });
});

describe('peças de conteúdo', () => {
  it('endereço do MCP e iniciais', () => {
    expect(mcpUrl('https://api.zapet.dev/')).toBe('https://api.zapet.dev/mcp');
    expect(toolInitials('Cursor')).toBe('Cu');
    expect(toolInitials('claude code')).toBe('Cl');
    expect(toolInitials(null)).toBe('?');
    expect(preferredTool('lovable')).toBe('cursor');
    expect(preferredTool('claude_code')).toBe('claude_code');
  });

  it('o link do Cursor leva só o endereço, nunca key', () => {
    const link = new URL(cursorInstallLink('https://api.zapet.dev/mcp'));
    const config = JSON.parse(atob(String(link.searchParams.get('config'))));
    expect(config).toEqual({ url: 'https://api.zapet.dev/mcp' });
  });
});
