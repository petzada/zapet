import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FRAME_HEADERS } from '../../vite.config';
import type { Me } from '../shell';
import { shellRoutes } from '../shell';
import { createFakeSession, fakeMe } from '../shell/testing/fakes';
import { Autorizar, returnTarget, safeRedirect } from './Autorizar';
import {
  createFakeFerramentas,
  FAKE_OAUTH_QUERY,
  type FakeFerramentasOptions,
} from './testing/fakes';

interface OpenOptions extends FakeFerramentasOptions {
  readonly me?: Me | null;
  readonly search?: string;
  readonly framed?: boolean;
}

function open(options: OpenOptions = {}) {
  const { me = fakeMe, search = FAKE_OAUTH_QUERY, framed = false, ...fakeOptions } = options;
  const api = createFakeFerramentas(fakeOptions);
  const session = createFakeSession({ me });
  const redirects: string[] = [];
  const router = createMemoryRouter(
    shellRoutes({
      services: { session },
      entrada: <p>Tela de entrada</p>,
      autorizar: (
        <Autorizar
          api={api}
          session={session}
          search={search}
          framed={() => framed}
          redirect={(url) => redirects.push(url)}
        />
      ),
    }),
    { initialEntries: [`/autorizar?${search}`] },
  );
  render(<RouterProvider router={router} />);
  return { api, session, router, redirects, user: userEvent.setup() };
}

beforeEach(() => {
  localStorage.clear();
});
afterEach(cleanup);

describe('autorizar o MCP (ferramentas.html, quadros 03 a 05)', () => {
  it('mostra quem pede, com qual conta, e o teste vem marcado', async () => {
    open();
    expect(
      await screen.findByRole('heading', { name: 'O Cursor quer acessar o Zapet' }),
    ).toBeTruthy();
    expect(screen.getByText(fakeMe.user.email)).toBeTruthy();
    expect(screen.getByLabelText('Projeto')).toHaveProperty('value', 'proj_fake_padrao');
    expect(screen.getByRole('radio', { name: /Teste/ })).toHaveProperty('checked', true);
    // Diz que o nome vem da ferramenta e para onde o acesso volta.
    expect(screen.getByText(/O nome vem da própria ferramenta/)).toBeTruthy();
    expect(screen.getByText('127.0.0.1')).toBeTruthy();
    // O que pode e o que não pode, antes do clique.
    expect(screen.getByText('Ver ou criar API keys')).toBeTruthy();
    expect(screen.queryByText(/Produção mexe em instâncias reais/)).toBeNull();
  });

  it('produção mostra o aviso de instâncias e mensagens reais (quadro 04)', async () => {
    const { user } = open();
    await user.click(await screen.findByRole('radio', { name: /Produção/ }));
    expect(screen.getByText(/Produção mexe em instâncias reais/)).toBeTruthy();
  });

  it('autoriza o projeto e o modo escolhidos e volta para a ferramenta (quadro 05)', async () => {
    const { api, user, redirects } = open();
    await user.selectOptions(await screen.findByLabelText('Projeto'), 'proj_fake_agenda');
    await user.click(screen.getByRole('radio', { name: /Produção/ }));
    await user.click(screen.getByRole('button', { name: 'Autorizar' }));
    expect(await screen.findByRole('heading', { name: 'Cursor conectado' })).toBeTruthy();
    expect(screen.getByText(/Projeto Agendamentos · modo produção/)).toBeTruthy();
    expect(api.calls.authorize).toEqual([
      { oauthQuery: FAKE_OAUTH_QUERY, accept: true, projectId: 'proj_fake_agenda', mode: 'live' },
    ]);
    expect(redirects).toEqual(['http://127.0.0.1:33418/callback?code=fake_code&state=fake']);
    expect(screen.getByRole('link', { name: 'Ir para o painel' }).getAttribute('href')).toBe(
      '/keys?aba=ferramentas',
    );
    // Nada do pedido nem do código fica guardado no navegador.
    expect(JSON.stringify({ ...localStorage })).not.toContain('fake_code');
  });

  it('dois cliques em Autorizar mandam um pedido só', async () => {
    const { api, user } = open();
    const button = await screen.findByRole('button', { name: 'Autorizar' });
    await Promise.all([user.click(button), user.click(button)]);
    await screen.findByRole('heading', { name: 'Cursor conectado' });
    expect(api.calls.authorize).toHaveLength(1);
  });

  it('cancelar devolve access_denied para a ferramenta e nada fica conectado', async () => {
    const { api, user, redirects } = open();
    await user.click(await screen.findByRole('button', { name: 'Cancelar' }));
    expect(await screen.findByRole('heading', { name: 'Nada foi conectado' })).toBeTruthy();
    expect(api.calls.authorize).toEqual([{ oauthQuery: FAKE_OAUTH_QUERY, accept: false }]);
    expect(redirects[0]).toContain('error=access_denied');
    expect(await api.list(null)).toEqual([]);
  });

  it('não segue para um endereço de volta que rodaria script', async () => {
    const { user, redirects } = open({ redirectUri: 'javascript:alert(1)//' });
    await user.click(await screen.findByRole('button', { name: 'Autorizar' }));
    expect(await screen.findByRole('alert')).toHaveProperty(
      'textContent',
      'A ferramenta pediu um endereço de volta que não é seguro. Nada foi conectado.',
    );
    expect(redirects).toEqual([]);
  });
});

describe('fora do caminho feliz (ferramentas.html, S1)', () => {
  it('sem sessão: passa pela Entrada e volta para esta autorização', async () => {
    const { router } = open({ me: null });
    expect(await screen.findByText('Tela de entrada')).toBeTruthy();
    const next = new URLSearchParams(router.state.location.search).get('next');
    expect(next).toBe(`/autorizar?${FAKE_OAUTH_QUERY}`);
  });

  it('pedido expirado ou adulterado', async () => {
    open({ expired: true });
    expect(await screen.findByRole('heading', { name: 'Este pedido expirou' })).toBeTruthy();
  });

  it('sem pedido nenhum no endereço', async () => {
    open({ search: '' });
    expect(await screen.findByRole('heading', { name: 'Este pedido expirou' })).toBeTruthy();
  });

  it('conta suspensa: autoriza, mas avisa o que está parado', async () => {
    open({ info: { accountStatus: 'suspended' } });
    expect(await screen.findByText(/Envio e webhooks estão pausados/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Autorizar' })).toBeTruthy();
  });

  it('dentro de outro site (moldura), não mostra o botão de autorizar', async () => {
    const { api } = open({ framed: true });
    expect(
      await screen.findByRole('heading', { name: 'Abra esta página direto no navegador' }),
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Autorizar' })).toBeNull();
    expect(api.calls.authorizeInfo).toEqual([]);
  });

  it('ferramenta sem nome no registro', async () => {
    open({ info: { clientName: null } });
    expect(
      await screen.findByRole('heading', { name: 'Uma ferramenta quer acessar o Zapet' }),
    ).toBeTruthy();
  });

  it('Trocar sai da conta e volta pela Entrada', async () => {
    const { session, user, router } = open();
    await user.click(await screen.findByRole('button', { name: 'Trocar' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/entrar'));
    expect(session.calls.signOut).toBe(1);
  });
});

describe('peças da autorização', () => {
  it('safeRedirect aceita http(s) e esquema de app, nunca script', () => {
    expect(safeRedirect('http://127.0.0.1:3000/cb?code=1')).toBe('http://127.0.0.1:3000/cb?code=1');
    expect(safeRedirect('cursor://anysphere.cursor-mcp/oauth/callback?code=1')).toContain(
      'cursor://',
    );
    expect(safeRedirect('javascript:alert(1)')).toBeNull();
    expect(safeRedirect('JaVaScRiPt:alert(1)')).toBeNull();
    expect(safeRedirect('data:text/html,oi')).toBeNull();
    expect(safeRedirect(' javascript:alert(1)')).toBeNull();
    expect(safeRedirect('java\tscript:alert(1)')).toBeNull();
    expect(safeRedirect('vbscript:msgbox(1)')).toBeNull();
    expect(safeRedirect('não é endereço')).toBeNull();
  });

  it('returnTarget mostra o host ou o esquema do app', () => {
    expect(returnTarget('redirect_uri=http%3A%2F%2Flocalhost%3A1%2Fcb')).toBe('localhost');
    expect(returnTarget('redirect_uri=cursor%3A%2F%2Fx%2Fcb')).toBe('cursor');
    expect(returnTarget('client_id=x')).toBeNull();
  });
});

describe('clickjacking: o painel não pode ser emoldurado', () => {
  it('produção: public/_headers manda frame-ancestors none e X-Frame-Options DENY em tudo', () => {
    // O vitest roda na pasta do pacote (turbo) ou na raiz do monorepo.
    const path = ['public/_headers', 'apps/dashboard/public/_headers']
      .map((item) => resolve(process.cwd(), item))
      .find((item) => existsSync(item));
    const file = readFileSync(String(path), 'utf8').replaceAll('\r', '');
    const rules = file.split(/\n(?=\S)/).filter((block) => !block.startsWith('#'));
    const all = rules.find((block) => block.startsWith('/*\n'));
    expect(all).toContain("Content-Security-Policy: frame-ancestors 'none'");
    expect(all).toContain('X-Frame-Options: DENY');
  });

  it('pnpm dev e preview: os mesmos cabeçalhos', () => {
    expect(FRAME_HEADERS).toEqual({
      'Content-Security-Policy': "frame-ancestors 'none'",
      'X-Frame-Options': 'DENY',
    });
  });
});
