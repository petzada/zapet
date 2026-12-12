import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, describe, expect, it } from 'vitest';
import type { Me } from '../shell';
import { shellRoutes } from '../shell';
import { createFakeSession, fakeLiveWorkspace, fakeMe } from '../shell/testing/fakes';
import { createCliLoginApi, normalizeCliCode } from './cli';
import { placeText, Terminal } from './Terminal';
import { createFakeCliLogin, type FakeCliLoginOptions, fakeCliLogin } from './testing/fakes';

const NOW = new Date('2026-12-12T14:31:00.000Z');
const now = () => NOW;

interface OpenOptions extends FakeCliLoginOptions {
  readonly me?: Me | null;
  readonly path?: string;
  readonly framed?: boolean;
}

function open(options: OpenOptions = {}) {
  const { me = fakeMe, path = '/cli?code=WDJB-MJHT', framed = false, ...fakeOptions } = options;
  const api = createFakeCliLogin({ now, ...fakeOptions });
  const session = createFakeSession({ me });
  const router = createMemoryRouter(
    shellRoutes({
      services: { session },
      entrada: <p>Tela de entrada</p>,
      terminal: (
        <Terminal
          api={api}
          session={session}
          projects={{ list: async () => [...fakeLiveWorkspace.projects] }}
          framed={() => framed}
          now={now}
        />
      ),
    }),
    { initialEntries: [path] },
  );
  render(<RouterProvider router={router} />);
  return { api, router, user: userEvent.setup() };
}

afterEach(cleanup);

describe('autorizar o terminal (ferramentas.html, quadro 06)', () => {
  it('mostra o código e, em destaque, de onde veio o pedido', async () => {
    open();
    expect(await screen.findByRole('heading', { name: 'Autorizar o terminal' })).toBeTruthy();
    expect(screen.getByRole('img', { name: 'Código WDJB-MJHT' })).toBeTruthy();
    const origin = screen.getByRole('region', { name: 'De onde veio o pedido' });
    expect(within(origin).getByText('MacBook-da-Rafaela')).toBeTruthy();
    expect(within(origin).getByText('200.155.10.24')).toBeTruthy();
    expect(within(origin).getByText('São Paulo, Brasil')).toBeTruthy();
    expect(within(origin).getByText(/(agora)/)).toBeTruthy();
  });

  it('outra rede: aviso forte de só aprovar se foi você', async () => {
    open();
    expect(await screen.findByText(/Só aprove se foi você que rodou o comando agora/)).toBeTruthy();
    expect(screen.getByText('O pedido veio de outra rede.')).toBeTruthy();
  });

  it('mesma rede: o aviso padrão do quadro', async () => {
    open({ path: '/cli?code=bcdf-ghjk' });
    expect(await screen.findByText('Não autorize se o código for diferente')).toBeTruthy();
    expect(screen.queryByText('O pedido veio de outra rede.')).toBeNull();
  });

  it('só autoriza com a confirmação explícita marcada, no modo teste do projeto escolhido', async () => {
    const { api, user } = open();
    const button = await screen.findByRole('button', { name: 'É o mesmo, autorizar' });
    expect(button).toHaveProperty('disabled', true);
    await user.click(button);
    expect(api.calls.approve).toEqual([]);
    await user.selectOptions(screen.getByLabelText('Projeto'), 'proj_fake_agenda');
    await user.click(screen.getByRole('checkbox', { name: /fui eu que rodei/ }));
    expect(button).toHaveProperty('disabled', false);
    await user.click(button);
    expect(await screen.findByRole('heading', { name: 'Terminal autorizado' })).toBeTruthy();
    expect(screen.getByText(/Projeto Agendamentos · modo teste/)).toBeTruthy();
    expect(api.calls.approve).toEqual([['WDJB-MJHT', 'proj_fake_agenda']]);
  });

  it('cancelar recusa o pedido', async () => {
    const { api, user } = open();
    await user.click(await screen.findByRole('button', { name: 'Cancelar' }));
    expect(await screen.findByRole('heading', { name: 'Nada foi conectado' })).toBeTruthy();
    expect(api.calls.deny).toEqual(['WDJB-MJHT']);
  });

  it('venceu entre abrir e clicar', async () => {
    const { user } = open({ expireOnDecide: true });
    await user.click(await screen.findByRole('checkbox', { name: /fui eu que rodei/ }));
    await user.click(screen.getByRole('button', { name: 'É o mesmo, autorizar' }));
    expect(await screen.findByRole('heading', { name: 'Este pedido expirou' })).toBeTruthy();
  });
});

describe('fora do caminho feliz (ferramentas.html, S1)', () => {
  it('já autorizado', async () => {
    open({ logins: [fakeCliLogin(NOW, { status: 'approved' })] });
    expect(await screen.findByRole('heading', { name: 'Já autorizado' })).toBeTruthy();
    expect(
      screen.getByRole('link', { name: 'Ver ferramentas conectadas' }).getAttribute('href'),
    ).toBe('/keys?aba=ferramentas');
  });

  it('expirado', async () => {
    open({ logins: [fakeCliLogin(NOW, { status: 'expired' })] });
    expect(await screen.findByRole('heading', { name: 'Este pedido expirou' })).toBeTruthy();
  });

  it('sem código no endereço: digita o do terminal', async () => {
    const { user, router } = open({ path: '/cli' });
    await user.type(await screen.findByLabelText('Código'), 'wdjbmjht');
    await user.click(screen.getByRole('button', { name: 'Continuar' }));
    await waitFor(() => expect(router.state.location.search).toBe('?code=WDJB-MJHT'));
    expect(await screen.findByRole('img', { name: 'Código WDJB-MJHT' })).toBeTruthy();
  });

  it('código que não existe', async () => {
    open({ path: '/cli?code=ZZZZ-ZZZZ' });
    expect(await screen.findByRole('alert')).toHaveProperty(
      'textContent',
      expect.stringContaining('Nenhum pedido com esse código.'),
    );
  });

  it('sem sessão: passa pela Entrada e volta para o mesmo código', async () => {
    const { router } = open({ me: null });
    expect(await screen.findByText('Tela de entrada')).toBeTruthy();
    expect(new URLSearchParams(router.state.location.search).get('next')).toBe(
      '/cli?code=WDJB-MJHT',
    );
  });

  it('dentro de outro site, não mostra o botão de autorizar', async () => {
    const { api } = open({ framed: true });
    expect(
      await screen.findByRole('heading', { name: 'Abra esta página direto no navegador' }),
    ).toBeTruthy();
    expect(api.calls.view).toEqual([]);
  });
});

describe('cliente e peças', () => {
  it('normaliza o código como o servidor', () => {
    expect(normalizeCliCode('wdjb mjht')).toBe('WDJB-MJHT');
    expect(normalizeCliCode('WDJB-MJHA')).toBeNull();
    expect(normalizeCliCode(null)).toBeNull();
    expect(placeText(null, null)).toBeNull();
    expect(placeText('Recife', null)).toBe('Recife');
  });

  it('aprova só o modo teste, pelas rotas /dashboard/cli-login', async () => {
    const seen: { url: string; body: unknown }[] = [];
    const api = createCliLoginApi({
      baseUrl: 'https://api.example.test',
      fetch: async (input, init) => {
        seen.push({ url: String(input), body: init?.body ? JSON.parse(String(init.body)) : null });
        return new Response(
          JSON.stringify({
            status: 'approved',
            user_code: 'WDJB-MJHT',
            device_name: null,
            created_at: NOW.toISOString(),
            expires_at: NOW.toISOString(),
            request_ip: null,
            request_country: null,
            request_city: null,
            same_network: false,
          }),
          { status: 200 },
        );
      },
    });
    const view = await api.approve('WDJB-MJHT', 'proj_1');
    expect(view.status).toBe('approved');
    expect(seen[0]).toEqual({
      url: 'https://api.example.test/dashboard/cli-login/WDJB-MJHT/approve',
      body: { project_id: 'proj_1', mode: 'test' },
    });
  });
});
