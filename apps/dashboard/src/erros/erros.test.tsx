import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { createMemoryRouter, MemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { shellRoutes } from '../shell/routes';
import type { ShellServices } from '../shell/Shell';
import {
  createFakeSession,
  type FakeSessionOptions,
  fakeLiveWorkspace,
  fakeMe,
} from '../shell/testing/fakes';
import {
  clearSessionEnded,
  DeletedInstancePage,
  formatDayMonth,
  formatHour,
  NotFoundOutsidePage,
  OtherOrgPage,
  PANEL_DOWN_RETRY_MS,
  PanelDownPage,
  type ReauthActions,
  reportSessionEnded,
  requestIdOf,
  ServerErrorPage,
} from './index';

type Pages = NonNullable<Parameters<typeof shellRoutes>[0]['pages']>;

function open(
  options: {
    at?: string;
    pages?: Pages;
    session?: FakeSessionOptions;
    reauth?: ReauthActions;
  } = {},
) {
  const session = createFakeSession(options.session);
  const services: ShellServices = { session, loadWorkspace: async () => fakeLiveWorkspace };
  const router = createMemoryRouter(
    shellRoutes({
      services,
      ...(options.pages && { pages: options.pages }),
      ...(options.reauth && { reauth: options.reauth }),
    }),
    { initialEntries: [options.at ?? '/'] },
  );
  render(<RouterProvider router={router} />);
  return { session, router, user: userEvent.setup() };
}

const sidebar = () => screen.findByRole('navigation', { name: 'Principal' });

function setOnline(online: boolean): void {
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(online);
  act(() => {
    window.dispatchEvent(new Event(online ? 'online' : 'offline'));
  });
}

/** Página que quebra enquanto `breakable.error` tiver um erro. */
const breakable: { error: unknown } = { error: null };

function Breakable() {
  if (breakable.error) throw breakable.error;
  return <p>Webhooks carregados</p>;
}

/** Formulário de fundo do quadro 06: o que a pessoa digitou tem de sobreviver ao modal. */
function Form() {
  const [url, setUrl] = useState('');
  return (
    <label>
      URL do endpoint
      <input value={url} onChange={(event) => setUrl(event.target.value)} />
    </label>
  );
}

beforeEach(() => {
  localStorage.clear();
  clearSessionEnded();
  breakable.error = null;
  // O React avisa no console de todo erro de renderização, mesmo com a rota tratando.
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('404 no painel (quadro 01)', () => {
  it('mantém a barra lateral, diz o que aconteceu e dá o caminho de volta', async () => {
    const { user, router } = open({ at: '/nao-existe' });
    await sidebar();

    expect(await screen.findByRole('heading', { name: 'Esta página não existe' })).toBeTruthy();
    expect(screen.getByText('404')).toBeTruthy();
    expect(screen.getByText(/erro de digitação, ou a página mudou de lugar/)).toBeTruthy();
    const support = screen.getByRole('link', { name: 'Falar com o suporte' });
    expect(support.getAttribute('href')).toBe('/ajuda');
    expect(support.className).toBe('btn sec');

    await user.click(screen.getByRole('link', { name: 'Voltar ao Início' }));
    expect(router.state.location.pathname).toBe('/');
    expect(screen.queryByRole('heading', { name: 'Esta página não existe' })).toBeNull();
  });
});

describe('404 específicos (quadros 02 e 03)', () => {
  it('instância excluída leva a Excluídas recentemente enquanto dá para restaurar', () => {
    render(
      <MemoryRouter>
        <DeletedInstancePage
          name="Bot de Teste do Agente de IA"
          id="inst_Qw81Zt"
          deletedBy="Rafaela"
          deletedAt={new Date(2026, 11, 9)}
          restoreUntil={new Date(2026, 11, 16)}
          recentlyDeletedTo="/instancias?excluidas=1"
        />
      </MemoryRouter>,
    );

    expect(screen.getByRole('heading', { name: 'Esta instância foi excluída' })).toBeTruthy();
    expect(screen.getByText(/foi excluída por Rafaela em 09\/12\./).textContent).toContain(
      '"Bot de Teste do Agente de IA" (inst_Qw81Zt) foi excluída por Rafaela em 09/12. Dá para restaurar até 16/12, com as conversas e o mesmo ID.',
    );
    const restore = screen.getByRole('link', { name: 'Ver em Excluídas recentemente' });
    expect(restore.className).toBe('btn pri');
    expect(restore.getAttribute('href')).toBe('/instancias?excluidas=1');
    expect(screen.getByRole('link', { name: 'Voltar para Instâncias' }).className).toBe('btn sec');
  });

  it('passado o prazo, só leva de volta para Instâncias', () => {
    render(
      <MemoryRouter>
        <DeletedInstancePage
          name="Bot"
          id="inst_a1"
          deletedBy="Rafaela"
          deletedAt={new Date(2026, 10, 1)}
        />
      </MemoryRouter>,
    );

    expect(screen.queryByRole('link', { name: 'Ver em Excluídas recentemente' })).toBeNull();
    expect(screen.getByText(/O prazo para restaurar já passou\./)).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Voltar para Instâncias' }).className).toBe('btn pri');
  });

  it('recurso de outra organização oferece a troca', async () => {
    const onSwitch = vi.fn();
    render(
      <MemoryRouter>
        <OtherOrgPage
          resource={'A instância "Suporte Pixel"'}
          orgName="Agência Pixel Marketing Digital"
          orgLabel="Agência Pixel"
          currentOrgLabel="Clínica Sorriso"
          onSwitch={onSwitch}
        />
      </MemoryRouter>,
    );

    expect(
      screen.getByRole('heading', { name: 'Isto está em Agência Pixel Marketing Digital' }),
    ).toBeTruthy();
    expect(
      screen.getByText(
        'A instância "Suporte Pixel" é de outra organização sua. Troque para abrir.',
      ),
    ).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Ficar em Clínica Sorriso' })).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Trocar para Agência Pixel' }));
    expect(onSwitch).toHaveBeenCalledTimes(1);
  });
});

describe('500 no painel (quadro 04)', () => {
  it('erro de uma página mantém a lateral, mostra o req_ e copia para o suporte', async () => {
    const writeText = vi.fn(async () => {});
    const error = Object.assign(new Error('detalhe interno'), { requestId: 'req_9fK2mQ7xA1' });
    breakable.error = error;
    const { user } = open({ at: '/webhooks', pages: { webhooks: <Breakable /> } });
    // Depois do `userEvent.setup()`, que instala a área de transferência falsa dele.
    vi.spyOn(navigator.clipboard, 'writeText').mockImplementation(writeText);

    expect(
      await screen.findByRole('heading', { name: 'Algo deu errado do nosso lado' }),
    ).toBeTruthy();
    const nav = await sidebar();
    expect(within(nav).getByRole('link', { name: 'Webhooks' }).className).toBe('nav s');
    expect(screen.getByText('500')).toBeTruthy();
    expect(screen.getByText(/Não é nada que você fez\./).textContent).toContain(
      'o suporte encontra o problema por este código.',
    );
    expect(screen.getByText('req_9fK2mQ7xA1')).toBeTruthy();
    // A mensagem do erro nunca vai para a tela.
    expect(screen.queryByText(/detalhe interno/)).toBeNull();
    const status = screen.getByRole('link', { name: 'Ver o status do serviço' });
    expect(status.getAttribute('href')).toBe('https://status.example.test');

    await user.click(screen.getByRole('button', { name: 'Copiar código' }));
    expect(writeText).toHaveBeenCalledWith('req_9fK2mQ7xA1');
    expect(await screen.findByRole('button', { name: 'Código copiado' })).toBeTruthy();
  });

  it('"Tentar de novo" remonta a página e ela volta', async () => {
    breakable.error = new Error('falha simulada');
    const { user } = open({ at: '/webhooks', pages: { webhooks: <Breakable /> } });

    const retry = await screen.findByRole('button', { name: 'Tentar de novo' });
    expect(retry.className).toBe('btn pri');
    expect(screen.getByRole('link', { name: 'Falar com o suporte' }).className).toBe('btn sec');

    breakable.error = null;
    await user.click(retry);
    expect(await screen.findByText('Webhooks carregados')).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Algo deu errado do nosso lado' })).toBeNull();
  });

  it('na 2ª falha seguida, o suporte vira a ação principal (folha S1)', async () => {
    breakable.error = new Error('falha simulada');
    const { user } = open({ at: '/webhooks', pages: { webhooks: <Breakable /> } });

    await user.click(await screen.findByRole('button', { name: 'Tentar de novo' }));

    await waitFor(() =>
      expect(screen.getByRole('link', { name: 'Falar com o suporte' }).className).toBe('btn pri'),
    );
    expect(screen.getByRole('button', { name: 'Tentar de novo' }).className).toBe('btn sec');
    const actions = screen.getByRole('link', { name: 'Falar com o suporte' }).parentElement;
    expect(actions?.firstElementChild?.textContent).toBe('Falar com o suporte');
    // Sem req_, o texto não promete um código.
    expect(screen.queryByText(/por este código/)).toBeNull();
  });

  it('o botão carrega sem mudar de texto enquanto tenta, e a falha troca a ação principal', async () => {
    let fail: (reason: Error) => void = () => {};
    const onRetry = vi.fn(
      () =>
        new Promise<void>((_, reject) => {
          fail = reject;
        }),
    );
    render(
      <MemoryRouter>
        <ServerErrorPage onRetry={onRetry} />
      </MemoryRouter>,
    );

    const retry = screen.getByRole('button', { name: 'Tentar de novo' });
    await userEvent.click(retry);
    expect(retry.className).toBe('btn pri l');
    expect(retry.getAttribute('aria-busy')).toBe('true');
    await userEvent.click(retry);
    expect(onRetry).toHaveBeenCalledTimes(1);

    await act(async () => fail(new Error('de novo')));
    expect(screen.getByRole('button', { name: 'Tentar de novo' }).className).toBe('btn sec');
    expect(screen.getByRole('link', { name: 'Falar com o suporte' }).className).toBe('btn pri');
  });

  it('sem internet, "Tentar de novo" trava até a conexão voltar', async () => {
    const onRetry = vi.fn();
    render(
      <MemoryRouter>
        <ServerErrorPage onRetry={onRetry} />
      </MemoryRouter>,
    );
    setOnline(false);

    const retry = screen.getByRole('button', { name: 'Tentar de novo' });
    expect(retry.className).toBe('btn pri d');
    expect(retry.getAttribute('aria-disabled')).toBe('true');
    await userEvent.click(retry);
    expect(onRetry).not.toHaveBeenCalled();

    setOnline(true);
    await userEvent.click(screen.getByRole('button', { name: 'Tentar de novo' }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });
});

describe('painel inteiro fora (quadro 05)', () => {
  it('separa o painel da API, mostra hora e código e tenta de novo a cada 30 segundos', () => {
    vi.useFakeTimers();
    const onRetry = vi.fn();
    const times = [new Date(2026, 11, 10, 14, 32), new Date(2026, 11, 10, 14, 33)];
    const now = () => times.shift() ?? new Date(2026, 11, 10, 14, 34);
    render(
      <MemoryRouter>
        <PanelDownPage requestId="req_Lm40pZ" onRetry={onRetry} now={now} />
      </MemoryRouter>,
    );

    expect(screen.getByRole('heading', { name: 'O painel está fora do ar' })).toBeTruthy();
    expect(screen.getByText(/seu app não depende desta página\./)).toBeTruthy();
    expect(screen.getByText('Esta página tenta de novo sozinha a cada 30 segundos.')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Ver o status do serviço' }).getAttribute('href')).toBe(
      'https://status.example.test',
    );
    expect(screen.getByText(/Atualizado às/).textContent).toBe(
      'Atualizado às 14h32 · código req_Lm40pZ',
    );
    expect(screen.queryByRole('navigation', { name: 'Principal' })).toBeNull();

    act(() => {
      vi.advanceTimersByTime(PANEL_DOWN_RETRY_MS - 1);
    });
    expect(onRetry).not.toHaveBeenCalled();
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(onRetry).toHaveBeenCalledTimes(1);
    expect(screen.getByText(/Atualizado às/).textContent).toContain('14h33');
  });

  it('404 fora do painel não diz se o recurso existe e leva à Entrada (folha S1)', () => {
    render(
      <MemoryRouter>
        <NotFoundOutsidePage />
      </MemoryRouter>,
    );

    expect(screen.getByRole('heading', { name: 'Esta página não existe' })).toBeTruthy();
    expect(screen.getByText('Confira o endereço ou entre no painel.')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Entrar' }).getAttribute('href')).toBe('/entrar');
  });
});

describe('sessão expirada (quadro 06)', () => {
  it('abre por cima da tela, com Google e link mágico, e mantém o que foi digitado', async () => {
    const reauth = { google: vi.fn(), sendMagicLink: vi.fn(async () => {}) };
    const { user } = open({ at: '/webhooks', pages: { webhooks: <Form /> }, reauth });
    const field = await screen.findByLabelText('URL do endpoint');
    await user.type(field, 'https://app.example.test/webhook');

    act(() => reportSessionEnded('expired'));

    const dialog = await screen.findByRole('dialog', { name: 'Sua sessão expirou' });
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    expect(within(dialog).getByText(/Por segurança, entre de novo/)).toBeTruthy();
    expect(
      within(dialog).getByText(
        'O que você digitou nesta página fica guardado. Depois de entrar, você volta para cá.',
      ),
    ).toBeTruthy();
    // A página de trás continua montada, com o campo preenchido.
    expect((screen.getByLabelText('URL do endpoint') as HTMLInputElement).value).toBe(
      'https://app.example.test/webhook',
    );
    const google = within(dialog).getByRole('button', { name: 'Continuar com Google' });
    expect(document.activeElement).toBe(google);
    await user.click(google);
    expect(reauth.google).toHaveBeenCalledTimes(1);

    const email = within(dialog).getByLabelText('E-mail') as HTMLInputElement;
    expect(email.value).toBe(fakeMe.user.email);
    await user.click(within(dialog).getByRole('button', { name: 'Mandar link de acesso' }));
    expect(reauth.sendMagicLink).toHaveBeenCalledWith(fakeMe.user.email);
    expect(await within(dialog).findByText(/Mandamos o link para/)).toBeTruthy();
    expect(within(dialog).getByRole('button', { name: 'Mandar outro link' })).toBeTruthy();
  });

  it('prende o Tab dentro do modal', async () => {
    const reauth = { google: vi.fn(), sendMagicLink: vi.fn(async () => {}) };
    const { user } = open({ at: '/webhooks', reauth });
    await sidebar();
    act(() => reportSessionEnded('expired'));
    const dialog = await screen.findByRole('dialog');

    await user.tab({ shift: true });
    expect(document.activeElement).toBe(
      within(dialog).getByRole('button', { name: 'Mandar link de acesso' }),
    );
    await user.tab();
    expect(document.activeElement).toBe(
      within(dialog).getByRole('button', { name: 'Continuar com Google' }),
    );
  });

  it('diz quando o link não saiu', async () => {
    const reauth = {
      sendMagicLink: vi.fn(async () => {
        throw new Error('falha simulada');
      }),
    };
    const { user } = open({ reauth });
    await sidebar();
    act(() => reportSessionEnded('expired'));
    const dialog = await screen.findByRole('dialog');

    // Sem Google configurado, o modal fica só com o link mágico.
    expect(within(dialog).queryByRole('button', { name: 'Continuar com Google' })).toBeNull();
    await user.click(within(dialog).getByRole('button', { name: 'Mandar link de acesso' }));
    expect((await within(dialog).findByRole('alert')).textContent).toBe(
      'Não conseguimos mandar o link. Confira o e-mail e tente de novo.',
    );
    expect(within(dialog).getByLabelText('E-mail').getAttribute('aria-invalid')).toBe('true');
  });

  it('saiu em outro aparelho: o mesmo modal, com outro motivo (folha S1)', async () => {
    open();
    await sidebar();
    act(() => reportSessionEnded('signed_out_elsewhere', new Date(2026, 11, 10, 14, 10)));

    const dialog = await screen.findByRole('dialog', { name: 'Você saiu desta conta' });
    expect(
      within(dialog).getByText(
        'Alguém clicou em "Sair de todos os aparelhos" às 14h10. Entre de novo para continuar.',
      ),
    ).toBeTruthy();
    // Sem as chamadas da Entrada, o modal abre a Entrada em outra aba e a tela fica como está.
    const again = within(dialog).getByRole('link', { name: 'Entrar de novo' });
    expect(again.getAttribute('href')).toBe('/entrar');
    expect(again.getAttribute('target')).toBe('_blank');
  });

  it('ao voltar para a aba, confere a sessão: fecha o modal se ela voltou', async () => {
    let logged = false;
    const me = () => (logged ? fakeMe : null);
    // A 1ª chamada é a da casca, com sessão.
    let first = true;
    const { session } = open({
      session: {
        me: () => {
          if (first) {
            first = false;
            return fakeMe;
          }
          return me();
        },
      },
    });
    await sidebar();
    act(() => reportSessionEnded('expired'));
    await screen.findByRole('dialog');

    // Voltou para a aba sem ter entrado: o modal fica.
    await act(async () => {
      fireEvent.focus(window);
    });
    expect(session.calls.me).toBe(2);
    expect(screen.getByRole('dialog')).toBeTruthy();

    logged = true;
    await act(async () => {
      fireEvent.focus(window);
    });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('não confere a sessão a cada troca de aba enquanto está tudo certo', async () => {
    const { session } = open();
    await sidebar();

    await act(async () => {
      fireEvent.focus(window);
    });
    expect(session.calls.me).toBe(1);
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

describe('sem conexão (folha S1)', () => {
  it('mostra a faixa no topo e, quando volta, troca por um toast que some', async () => {
    open({ at: '/webhooks' });
    await sidebar();
    await screen.findByRole('heading', { name: 'Webhooks' });
    expect(screen.queryByText('Você está sem conexão.')).toBeNull();

    setOnline(false);
    const banner = screen.getByRole('alert');
    expect(banner.className).toContain('banner err');
    expect(banner.textContent).toBe(
      'Você está sem conexão. Tentamos de novo assim que a internet voltar.',
    );
    // A página continua na tela.
    expect(screen.getByRole('heading', { name: 'Webhooks' })).toBeTruthy();

    vi.useFakeTimers();
    setOnline(true);
    expect(screen.queryByText('Você está sem conexão.')).toBeNull();
    expect(screen.getByText('Conexão de volta')).toBeTruthy();
    expect(screen.getByText('Tudo sincronizado.')).toBeTruthy();

    act(() => {
      vi.advanceTimersByTime(4000);
    });
    expect(screen.queryByText('Conexão de volta')).toBeNull();
  });
});

describe('formatos', () => {
  it('hora e data curta no padrão do DESIGN.md', () => {
    expect(formatHour(new Date(2026, 11, 10, 9, 5))).toBe('09h05');
    expect(formatDayMonth(new Date(2026, 0, 3))).toBe('03/01');
  });

  it('só aceita código de requisição com cara de req_', () => {
    expect(requestIdOf({ requestId: 'req_abc123' })).toBe('req_abc123');
    expect(requestIdOf({ request_id: 'req_Lm40pZ' })).toBe('req_Lm40pZ');
    expect(requestIdOf({ requestId: '<b>oi</b>' })).toBeUndefined();
    expect(requestIdOf(new Error('x'))).toBeUndefined();
    expect(requestIdOf(null)).toBeUndefined();
  });
});
