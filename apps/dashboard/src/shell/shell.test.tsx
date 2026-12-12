import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { THEME_ATTRIBUTE, THEME_STORAGE_KEY } from '@zapet/ui';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MODE_STORAGE_KEY, PROJECT_STORAGE_KEY } from './prefs';
import { shellRoutes } from './routes';
import { type ShellServices, useShell } from './Shell';
import {
  createFakeSession,
  type FakeSessionOptions,
  fakeLiveWorkspace,
  fakeMe,
  fakeSandboxWorkspace,
} from './testing/fakes';
import { ALL_PROJECTS, type Workspace } from './workspace';

const TEST_STRIP = 'Modo teste · só o seu WhatsApp do cadastro recebe de verdade';

function open(
  options: {
    at?: string;
    workspace?: Workspace;
    session?: FakeSessionOptions;
    pages?: Parameters<typeof shellRoutes>[0]['pages'];
  } = {},
) {
  const session = createFakeSession(options.session);
  const workspace = options.workspace ?? fakeSandboxWorkspace;
  const services: ShellServices = { session, loadWorkspace: async () => workspace };
  const router = createMemoryRouter(
    shellRoutes({ services, ...(options.pages && { pages: options.pages }) }),
    { initialEntries: [options.at ?? '/'] },
  );
  render(<RouterProvider router={router} />);
  return { session, router, user: userEvent.setup() };
}

function Probe() {
  const shell = useShell();
  return <p>{`${shell.mode}|${shell.projectId}|${shell.me.user.email}`}</p>;
}

const whoButton = () => screen.findByRole('button', { name: /Clínica Sorriso/ });

beforeEach(() => {
  localStorage.clear();
  document.documentElement.removeAttribute(THEME_ATTRIBUTE);
});
afterEach(cleanup);

describe('barra lateral', () => {
  it('mostra wordmark, projeto, modo, navegação e a conta (inicio.html, quadro 01)', async () => {
    open();
    const who = await whoButton();

    expect(screen.getByText('zapet')).toBeTruthy();
    expect(screen.getByTitle('Trocar de projeto').textContent).toContain('Meu projeto');
    expect(who.textContent).toContain('RC');
    expect(who.textContent).toContain('Sandbox · sem plano ainda');

    const nav = screen.getByRole('navigation', { name: 'Principal' });
    const labels = within(nav)
      .getAllByRole('link')
      .map((link) => link.textContent);
    expect(labels).toEqual([
      'Início',
      'Playground',
      'Instâncias',
      'Agentes',
      'Webhooks',
      'Inbox',
      'API keys',
      'Ajuda',
      'Documentação',
    ]);
    const docs = within(nav).getByRole('link', { name: /Documentação/ });
    expect(docs.getAttribute('target')).toBe('_blank');
    expect(docs.getAttribute('href')).toBe('https://docs.example.test');
  });

  it('marca o item da rota atual e troca ao navegar', async () => {
    const { user } = open({ at: '/webhooks' });
    await whoButton();

    expect(screen.getByRole('link', { name: 'Webhooks' }).className).toBe('nav s');
    expect(screen.getByRole('link', { name: 'Início' }).className).toBe('nav');
    expect(screen.getByRole('heading', { name: 'Webhooks' })).toBeTruthy();

    await user.click(screen.getByRole('link', { name: 'Inbox' }));
    expect(screen.getByRole('link', { name: 'Inbox' }).className).toBe('nav s');
    expect(screen.getByRole('link', { name: 'Webhooks' }).className).toBe('nav');
    expect(screen.getByRole('heading', { name: 'Inbox' })).toBeTruthy();
  });

  it('mostra o número de instâncias pedindo atenção e o ponto de fatura em aberto', async () => {
    open({ workspace: fakeLiveWorkspace });
    const who = await whoButton();

    expect(screen.getByRole('img', { name: '2 instâncias pedem atenção' }).textContent).toBe('2');
    expect(who.querySelector('.avt')?.className).toBe('avt dot');
  });

  it('enquanto a conta carrega, a lateral e o seletor de modo já aparecem', () => {
    open();
    expect(screen.getByRole('radiogroup', { name: 'Modo' })).toBeTruthy();
    expect(screen.getByRole('navigation', { name: 'Principal' })).toBeTruthy();
    expect(screen.getByRole('main').getAttribute('aria-busy')).toBe('true');
  });
});

describe('modo Teste/Produção', () => {
  it('começa em teste, com a faixa; produção tira a faixa e fica salvo', async () => {
    const { user } = open();
    await whoButton();
    const test = screen.getByRole('radio', { name: 'Teste' });
    const live = screen.getByRole('radio', { name: 'Produção' });

    expect(test.getAttribute('aria-checked')).toBe('true');
    expect(test.className).toBe('s test');
    expect(screen.getByText(TEST_STRIP)).toBeTruthy();

    await user.click(live);
    expect(live.getAttribute('aria-checked')).toBe('true');
    expect(live.className).toBe('s live');
    expect(test.className).toBe('');
    expect(screen.queryByText(TEST_STRIP)).toBeNull();
    expect(localStorage.getItem(MODE_STORAGE_KEY)).toBe('live');
  });

  it('abre no modo salvo e troca pelo teclado', async () => {
    localStorage.setItem(MODE_STORAGE_KEY, 'live');
    const { user } = open();
    await whoButton();
    const live = screen.getByRole('radio', { name: 'Produção' });
    expect(live.getAttribute('aria-checked')).toBe('true');

    live.focus();
    await user.keyboard('{ArrowLeft}');
    const test = screen.getByRole('radio', { name: 'Teste' });
    expect(test.getAttribute('aria-checked')).toBe('true');
    expect(document.activeElement).toBe(test);
    expect(screen.getByText(TEST_STRIP)).toBeTruthy();
  });

  it('as páginas leem modo, projeto e conta pela casca', async () => {
    const { user } = open({ pages: { inicio: <Probe /> } });
    const project = fakeSandboxWorkspace.projects[0]?.id;

    expect(await screen.findByText(`test|${project}|${fakeMe.user.email}`)).toBeTruthy();
    await user.click(screen.getByRole('radio', { name: 'Produção' }));
    expect(screen.getByText(`live|${project}|${fakeMe.user.email}`)).toBeTruthy();
  });
});

describe('seletor de projeto', () => {
  it('com vários projetos, lista todos e "Todos os projetos"; a escolha fica salva', async () => {
    const { user } = open({ workspace: fakeLiveWorkspace });
    await whoButton();
    const button = screen.getByTitle('Trocar de projeto');
    expect(button.getAttribute('aria-expanded')).toBe('false');

    await user.click(button);
    const menu = screen.getByRole('menu', { name: 'Projetos' });
    const items = within(menu).getAllByRole('menuitemradio');
    expect(items.map((item) => item.textContent)).toEqual([
      'Todos os projetos',
      'Meu projeto',
      'Agendamentos',
      'Pós-consulta',
    ]);
    expect(items[1]?.getAttribute('aria-checked')).toBe('true');

    await user.click(items[0] as HTMLElement);
    expect(screen.queryByRole('menu', { name: 'Projetos' })).toBeNull();
    expect(button.textContent).toContain('Todos os projetos');
    expect(localStorage.getItem(PROJECT_STORAGE_KEY)).toBe(ALL_PROJECTS);
    expect(document.activeElement).toBe(button);
  });

  it('com um projeto só, não oferece "Todos os projetos"', async () => {
    const { user } = open();
    await whoButton();
    await user.click(screen.getByTitle('Trocar de projeto'));
    const items = screen.getAllByRole('menuitemradio');
    expect(items.map((item) => item.textContent)).toEqual(['Meu projeto']);
  });

  it('Esc fecha e devolve o foco ao botão', async () => {
    const { user } = open({ workspace: fakeLiveWorkspace });
    await whoButton();
    const button = screen.getByTitle('Trocar de projeto');
    await user.click(button);
    await user.keyboard('{ArrowDown}{Escape}');
    expect(screen.queryByRole('menu', { name: 'Projetos' })).toBeNull();
    expect(document.activeElement).toBe(button);
  });
});

describe('menu do avatar', () => {
  it('abre pelo card do rodapé, na ordem do desenho (conta.html, quadro 08)', async () => {
    const { user } = open();
    const who = await whoButton();
    expect(who.getAttribute('aria-expanded')).toBe('false');

    await user.click(who);
    expect(who.getAttribute('aria-expanded')).toBe('true');
    expect(who.className).toBe('who o');

    const menu = screen.getByRole('menu', { name: 'Conta' });
    expect(menu.className).toBe('menu amenu');
    expect(within(menu).getByText('Rafaela Cristina Albuquerque')).toBeTruthy();
    expect(within(menu).getByText(fakeMe.user.email)).toBeTruthy();
    const items = within(menu)
      .getAllByRole('menuitem')
      .map((item) => item.textContent);
    expect(items).toEqual([
      'Conta e faturas',
      'Perfil',
      'Notificações',
      'Time e marca',
      'Ajuda e suporte',
      'Documentação',
      'Status do serviço',
      'Sair',
    ]);
    const theme = within(menu).getByRole('radiogroup', { name: 'Tema' });
    expect(
      within(theme)
        .getAllByRole('radio')
        .map((radio) => radio.textContent),
    ).toEqual(['Claro', 'Escuro', 'Sistema']);
    expect(within(menu).queryByRole('img', { name: 'Fatura em aberto' })).toBeNull();
  });

  it('com fatura em aberto, a linha Conta ganha o ponto vermelho', async () => {
    const { user } = open({ workspace: fakeLiveWorkspace });
    await user.click(await whoButton());
    expect(screen.getByRole('img', { name: 'Fatura em aberto' })).toBeTruthy();
  });

  it('setas navegam, Esc fecha e devolve o foco ao card', async () => {
    const { user } = open();
    const who = await whoButton();
    await user.click(who);

    const items = screen.getAllByRole('menuitem');
    expect(document.activeElement).toBe(items[0]);
    await user.keyboard('{ArrowDown}');
    expect(document.activeElement).toBe(items[1]);
    await user.keyboard('{ArrowUp}{ArrowUp}');
    expect(document.activeElement).toBe(items.at(-1));

    await user.keyboard('{Escape}');
    expect(screen.queryByRole('menu', { name: 'Conta' })).toBeNull();
    expect(document.activeElement).toBe(who);
  });

  it('clicar fora fecha', async () => {
    const { user } = open();
    await user.click(await whoButton());
    await user.click(screen.getByText(TEST_STRIP));
    expect(screen.queryByRole('menu', { name: 'Conta' })).toBeNull();
  });

  it('um item leva para a rota e fecha o menu', async () => {
    const { user, router } = open();
    await user.click(await whoButton());
    await user.click(screen.getByRole('menuitem', { name: 'Notificações' }));

    expect(router.state.location.pathname).toBe('/conta/notificacoes');
    expect(screen.queryByRole('menu', { name: 'Conta' })).toBeNull();
    expect(screen.getByRole('heading', { name: 'Notificações' })).toBeTruthy();
  });
});

describe('tema', () => {
  it('começa em Sistema; Escuro troca na hora, sem recarregar, e fica salvo', async () => {
    const { user } = open();
    await user.click(await whoButton());

    expect(screen.getByRole('radio', { name: 'Sistema' }).getAttribute('aria-checked')).toBe(
      'true',
    );
    await user.click(screen.getByRole('radio', { name: 'Escuro' }));
    expect(document.documentElement.getAttribute(THEME_ATTRIBUTE)).toBe('dark');
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe('dark');
    expect(screen.getByRole('radio', { name: 'Escuro' }).className).toBe('s');
    expect(screen.getByRole('menu', { name: 'Conta' })).toBeTruthy();

    await user.click(screen.getByRole('radio', { name: 'Claro' }));
    expect(document.documentElement.getAttribute(THEME_ATTRIBUTE)).toBe('light');
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe('light');
  });

  it('o menu abre mostrando o tema salvo', async () => {
    localStorage.setItem(THEME_STORAGE_KEY, 'dark');
    const { user } = open();
    await user.click(await whoButton());
    expect(screen.getByRole('radio', { name: 'Escuro' }).getAttribute('aria-checked')).toBe('true');
  });
});

describe('sessão', () => {
  it('Sair encerra a sessão sem confirmar e cai na Entrada', async () => {
    const { user, session, router } = open();
    await user.click(await whoButton());
    await user.click(screen.getByRole('menuitem', { name: 'Sair' }));

    await waitFor(() => expect(router.state.location.pathname).toBe('/entrar'));
    expect(session.calls.signOut).toBe(1);
    expect(router.state.location.state).toEqual({ signedOut: true });
    expect(screen.queryByRole('navigation', { name: 'Principal' })).toBeNull();
  });

  it('se sair falha, a pessoa continua no painel e é avisada', async () => {
    const { user, router } = open({ session: { signOutFails: true } });
    await user.click(await whoButton());
    await user.click(screen.getByRole('menuitem', { name: 'Sair' }));

    expect((await screen.findByRole('alert')).textContent).toContain('Não conseguimos sair.');
    expect(router.state.location.pathname).toBe('/');
    expect(screen.queryByText(TEST_STRIP)).toBeNull();
  });

  it('sem sessão, vai para a Entrada', async () => {
    const { router } = open({ at: '/instancias', session: { me: null } });
    await waitFor(() => expect(router.state.location.pathname).toBe('/entrar'));
  });

  it('sem conta (falta aceitar os termos), vai para a Entrada', async () => {
    const me = { ...fakeMe, account: null, terms: { ...fakeMe.terms, needs_acceptance: true } };
    const { router } = open({ session: { me } });
    await waitFor(() => expect(router.state.location.pathname).toBe('/entrar'));
  });

  it('falha ao carregar mostra a faixa de erro; "Tentar de novo" recarrega', async () => {
    let fail = true;
    const { user } = open({
      session: {
        me: () => {
          if (fail) throw new Error('falha simulada');
          return fakeMe;
        },
      },
    });

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Não conseguimos carregar sua conta.');
    expect(screen.queryByText(TEST_STRIP)).toBeNull();

    fail = false;
    await user.click(within(alert).getByRole('button', { name: 'Tentar de novo' }));
    expect(await whoButton()).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByText(TEST_STRIP)).toBeTruthy();
  });

  it('rota desconhecida continua dentro da casca', async () => {
    open({ at: '/nao-existe' });
    await whoButton();
    expect(screen.getByRole('heading', { name: 'Esta página não existe' })).toBeTruthy();
    expect(screen.getByRole('navigation', { name: 'Principal' })).toBeTruthy();
  });
});
