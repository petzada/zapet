import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MODE_STORAGE_KEY, type Mode, shellRoutes } from '../shell';
import {
  createFakeSession,
  fakeLiveWorkspace,
  fakeMe,
  fakeSandboxWorkspace,
} from '../shell/testing/fakes';
import { MAX_TEXT_LENGTH } from './compose';
import { Playground } from './Playground';
import {
  createFakePlayground,
  type FakePlayground,
  type FakePlaygroundOptions,
  fakeDisconnectedInstance,
  fakeHistory,
  fakeTestInstance,
} from './testing/fakes';

const NOW = new Date('2026-12-10T14:31:00.000Z');
const now = () => NOW;
const API_ORIGIN = 'https://api.zapet.dev';

interface OpenOptions extends FakePlaygroundOptions {
  readonly mode?: Mode;
  readonly suspended?: boolean;
  readonly slowMs?: number;
  readonly pollMs?: number;
}

function open(options: OpenOptions = {}) {
  const { mode = 'test', suspended, slowMs, pollMs, ...fakeOptions } = options;
  localStorage.setItem(MODE_STORAGE_KEY, mode);
  const api: FakePlayground = createFakePlayground({ now, ...fakeOptions });
  const me =
    suspended && fakeMe.account
      ? { ...fakeMe, account: { ...fakeMe.account, tenant_status: 'suspended' } }
      : fakeMe;
  const router = createMemoryRouter(
    shellRoutes({
      services: {
        session: createFakeSession({ me }),
        loadWorkspace: async () => (mode === 'live' ? fakeLiveWorkspace : fakeSandboxWorkspace),
      },
      pages: {
        playground: (
          <Playground
            api={api}
            apiOrigin={API_ORIGIN}
            now={now}
            {...(slowMs !== undefined && { slowMs })}
            {...(pollMs !== undefined && { pollMs })}
          />
        ),
      },
    }),
    { initialEntries: ['/playground'] },
  );
  render(<RouterProvider router={router} />);
  return { api, user: userEvent.setup() };
}

/** Já mandou a 1ª mensagem e tem conversa (quadro 01). */
const used = (): FakePlaygroundOptions => ({
  firstMessageAt: '2026-12-10T12:10:00.000Z',
  history: { [fakeTestInstance.id]: fakeHistory(NOW) },
});

const sendButton = (name: RegExp | string = /^Enviar/): Promise<HTMLElement> =>
  screen.findByRole('button', { name });
const codePanel = (): HTMLElement => screen.getByRole('tabpanel');
const responseCard = (): HTMLElement => screen.getByRole('region', { name: 'Resposta da API' });
const conversationCard = (): HTMLElement => screen.getByRole('region', { name: 'Conversa' });

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('carregando (quadro 05)', () => {
  it('mostra esqueletos até o setup chegar', async () => {
    const { api } = open({ holdLoad: true });
    expect(await screen.findByRole('status', { name: 'Carregando o Playground' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Enviar/ })).toBeNull();
    act(() => api.release());
    expect(await sendButton()).toBeTruthy();
  });

  it('avisa quando a carga falha', async () => {
    open({ failLoad: true });
    expect(await screen.findByText('Não conseguimos abrir o Playground.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Tentar de novo' })).toBeTruthy();
  });
});

describe('primeira vez (quadro 02)', () => {
  it('conversa vazia, destinatário do cadastro e texto sugerido', async () => {
    open();
    expect(await sendButton('Enviar minha 1ª mensagem')).toBeTruthy();
    expect(
      screen.getByText('Mande sua primeira mensagem. Depois copie o código para o seu app.'),
    ).toBeTruthy();
    expect((screen.getByLabelText('Para') as HTMLInputElement).value).toBe('+55 11 99999-0000');
    expect(screen.getByText('você')).toBeTruthy();
    expect(screen.getByText(/No modo teste, só ele recebe de verdade/)).toBeTruthy();
    expect(
      (screen.getByLabelText('Mensagem', { selector: 'textarea' }) as HTMLTextAreaElement).value,
    ).toBe('Oi! Esta é minha primeira mensagem pelo Zapet 🎉');
    expect(screen.getByText('Nenhuma mensagem ainda')).toBeTruthy();
    expect(within(responseCard()).getByText(/a resposta da API aparece aqui/)).toBeTruthy();
    expect(
      screen.getByText('Modo teste · só o seu WhatsApp do cadastro recebe de verdade'),
    ).toBeTruthy();
  });

  it('PRONTO QUANDO: envio no sandbox mostra 201 e o código', async () => {
    const { api, user } = open();
    await user.click(await sendButton('Enviar minha 1ª mensagem'));

    const response = responseCard();
    expect(await within(response).findByText('201 Created')).toBeTruthy();
    expect(within(response).getByText('POST /v1/instances/inst_7Kx2aP9/messages')).toBeTruthy();
    expect(within(response).getByText('"msg_fake1"')).toBeTruthy();
    expect(within(response).getByText('184 ms')).toBeTruthy();
    expect(api.sent).toEqual([
      { to: '+55 11 99999-0000', text: 'Oi! Esta é minha primeira mensagem pelo Zapet 🎉' },
    ]);

    // O código equivalente com a instância do envio.
    expect(codePanel().textContent).toContain('await zapet.messages.send("inst_7Kx2aP9", {');
    await user.click(screen.getByRole('tab', { name: 'curl' }));
    expect(codePanel().textContent).toContain(
      'curl https://api.zapet.dev/v1/instances/inst_7Kx2aP9/messages',
    );
    await user.click(screen.getByRole('tab', { name: 'Python' }));
    expect(codePanel().textContent).toContain('requests.post(');

    // A bolha entra na conversa e a 1ª mensagem é comemorada (folha S3).
    expect(
      await within(conversationCard()).findByText(
        'Oi! Esta é minha primeira mensagem pelo Zapet 🎉',
      ),
    ).toBeTruthy();
    expect(screen.getByText('Primeira mensagem enviada em 1 min 48 s!')).toBeTruthy();
  });
});

describe('padrão (quadro 01)', () => {
  it('conversa com enviadas e simuladas, e o código acompanha a digitação', async () => {
    const { user } = open(used());
    expect(await sendButton('Enviar')).toBeTruthy();
    expect(
      screen.getByText('Monte uma mensagem, envie e veja o código que faz a mesma coisa.'),
    ).toBeTruthy();
    const chat = conversationCard();
    expect(await within(chat).findByText('Funcionando! Recebi aqui.')).toBeTruthy();
    expect(within(chat).getByText('Rafaela Cristina Albuquerque')).toBeTruthy();
    expect(within(chat).getByText('Você · +55 11 99999-0000')).toBeTruthy();
    expect(within(chat).getByText('lida')).toBeTruthy();
    expect(within(chat).getByText('Hoje')).toBeTruthy();

    const text = screen.getByLabelText('Mensagem', { selector: 'textarea' });
    await user.clear(text);
    await user.type(text, 'Seu horário está confirmado');
    expect(codePanel().textContent).toContain('text: "Seu horário está confirmado",');
    expect(screen.getByText('27 / 4.096')).toBeTruthy();
  });

  it('texto no limite: contador vermelho e Enviar liberado (folha S3)', async () => {
    const { user } = open(used());
    const text = (await screen.findByLabelText('Mensagem', {
      selector: 'textarea',
    })) as HTMLTextAreaElement;
    await user.clear(text);
    await user.click(text);
    await user.paste('a'.repeat(MAX_TEXT_LENGTH + 10));
    const count = screen.getByText('4.096 / 4.096');
    expect(count.className).toContain('max');
    expect((screen.getByRole('button', { name: 'Enviar' }) as HTMLButtonElement).disabled).toBe(
      false,
    );
  });
});

describe('número inválido (quadro 03)', () => {
  it('422 marca o campo, mostra o hint e nada entra na conversa', async () => {
    const { user } = open(used());
    const to = await screen.findByLabelText('Para');
    await user.clear(to);
    await user.type(to, '9999-000');
    await user.click(screen.getByRole('button', { name: 'Enviar' }));

    expect(await within(responseCard()).findByText('422 Unprocessable')).toBeTruthy();
    expect(to.getAttribute('aria-invalid')).toBe('true');
    expect(
      screen.getAllByText(/Use DDD \+ número, ex\.: 11 99999-9999, ou \+DDI/).length,
    ).toBeGreaterThan(0);
    expect(
      within(conversationCard()).queryByText('Oi! Teste do Zapet funcionando? 🚀', {
        selector: '.bub',
      }),
    ).toBeTruthy();
    expect(conversationCard().querySelectorAll('.bub').length).toBe(3);

    // O prompt da IA vira o prompt de erro, com a resposta.
    await user.click(screen.getByRole('tab', { name: 'Prompt do erro' }));
    expect(codePanel().textContent).toContain('Response: HTTP 422');
    expect(codePanel().textContent).toContain('"code": "invalid_phone"');
  });
});

describe('produção (quadro 04)', () => {
  it('"Enviar de verdade", sem faixa de teste, sem simular e sem key no código', async () => {
    const { user } = open({ mode: 'live', firstMessageAt: '2026-12-01T10:00:00.000Z' });
    expect(await sendButton('Enviar de verdade')).toBeTruthy();
    expect(screen.getByText('Sai do número +55 11 98765-4321')).toBeTruthy();
    expect(
      screen.getByText('Mensagens enviadas daqui são reais e chegam no WhatsApp do destinatário.'),
    ).toBeTruthy();
    expect(
      screen.getByText('Seu WhatsApp do cadastro. A mensagem chega no seu celular.'),
    ).toBeTruthy();
    expect(screen.queryByText(/Modo teste/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Simular mensagem recebida' })).toBeNull();
    await user.click(screen.getByRole('tab', { name: 'curl' }));
    expect(codePanel().textContent).toContain('/v1/instances/inst_Lc4n7R/messages');
    expect(codePanel().textContent).toContain('$ZAPET_API_KEY');
    expect(codePanel().textContent).not.toMatch(/zp_live_/);
  });
});

describe('erros e avisos (folha S2)', () => {
  it('instância desconectada: estado no seletor, Reconectar e Enviar travado', async () => {
    open({ ...used(), testInstances: [fakeDisconnectedInstance] });
    const button = (await sendButton('Enviar')) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    const alert = screen.getByText(/Desconectou às/);
    expect(within(alert).getByRole('link', { name: 'Reconectar' }).getAttribute('href')).toBe(
      '/instancias',
    );
  });

  it('409 no envio marca a instância como desconectada', async () => {
    const { user } = open(used());
    const to = await screen.findByLabelText('Para');
    await user.clear(to);
    await user.type(to, '11 98888-0409');
    await user.click(screen.getByRole('button', { name: 'Enviar' }));
    expect(await screen.findByText(/Desconectou às/)).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Enviar' }) as HTMLButtonElement).disabled).toBe(
      true,
    );
  });

  it('503 e 429 mostram o problem+json com Retry-After', async () => {
    const { api, user } = open(used());
    api.respondNext(503, {
      code: 'provider_unavailable',
      retry_after: 30,
      hint: 'Repita com a mesma Idempotency-Key; não enviamos duas vezes.',
    });
    await user.click(await sendButton('Enviar'));
    const response = responseCard();
    expect(await within(response).findByText('503 Service Unavailable')).toBeTruthy();
    expect(within(response).getByText(/Retry-After: 30/)).toBeTruthy();
    expect(response.querySelector('.hl')?.textContent).toContain('Idempotency-Key');

    const to = screen.getByLabelText('Para');
    await user.clear(to);
    await user.type(to, '11 98888-0429');
    await user.click(screen.getByRole('button', { name: 'Enviar' }));
    expect(await within(response).findByText('429 Too Many Requests')).toBeTruthy();
    expect(within(response).getByText('429 Too Many Requests').className).toContain('warn');
  });

  it('mensagem duplicada em menos de 10 s: aviso, sem bolha nova', async () => {
    const { user } = open(used());
    await user.click(await sendButton('Enviar'));
    await within(responseCard()).findByText('201 Created');
    await user.click(screen.getByRole('button', { name: 'Enviar' }));
    expect(await screen.findByText('Mensagem igual enviada há 0 s, não reenviamos.')).toBeTruthy();
    await waitFor(() => expect(conversationCard().querySelectorAll('.bub.out').length).toBe(3));
  });

  it('conta suspensa (402): faixa no topo e Enviar travado', async () => {
    open({ mode: 'live', suspended: true, firstMessageAt: '2026-12-01T10:00:00.000Z' });
    expect(await screen.findByText('API pausada por falta de pagamento.')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Pagar fatura' }).getAttribute('href')).toBe('/conta');
    expect(
      (screen.getByRole('button', { name: 'Enviar de verdade' }) as HTMLButtonElement).disabled,
    ).toBe(true);
    expect(screen.getByText('Pausado até o pagamento')).toBeTruthy();
  });

  it('sem conexão: Enviar travado e o rascunho fica', async () => {
    open(used());
    await sendButton('Enviar');
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    act(() => {
      window.dispatchEvent(new Event('offline'));
    });
    expect(await screen.findByText('Sem conexão. Seu rascunho está salvo.')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Enviar' }) as HTMLButtonElement).disabled).toBe(
      true,
    );
    expect(
      (screen.getByLabelText('Mensagem', { selector: 'textarea' }) as HTMLTextAreaElement).value,
    ).not.toBe('');
  });

  it('envio lento: o botão gira e o texto tranquiliza', async () => {
    const { api, user } = open({ ...used(), holdSend: true, slowMs: 20 });
    await user.click(await sendButton('Enviar'));
    expect(
      await screen.findByText('Ainda enviando… o WhatsApp está demorando para responder.'),
    ).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Enviar' }).getAttribute('aria-busy')).toBe('true');
    act(() => api.release());
    expect(await within(responseCard()).findByText('201 Created')).toBeTruthy();
  });
});

describe('conversa e resposta (folha S3)', () => {
  it('202 na fila: relógio na bolha; depois falha com "Tentar de novo"', async () => {
    const { api, user } = open({ ...used(), pollMs: 20 });
    const to = await screen.findByLabelText('Para');
    await user.clear(to);
    await user.type(to, '11 98888-0500');
    await user.click(screen.getByRole('button', { name: 'Enviar' }));
    expect(await within(responseCard()).findByText('202 Accepted')).toBeTruthy();
    expect(
      await within(conversationCard()).findByText('na fila · o resultado chega por message.sent'),
    ).toBeTruthy();

    api.setStatus('msg_fake1', 'failed', 'o fornecedor não respondeu');
    expect(
      await within(conversationCard()).findByText(/Não enviada · o fornecedor não respondeu/),
    ).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Tentar de novo' }));
    expect(api.sent.length).toBe(2);
  });

  it('simular mensagem recebida mostra a bolha e o evento do webhook', async () => {
    const { user } = open(used());
    await user.click(await screen.findByRole('button', { name: 'Simular mensagem recebida' }));
    expect(await within(conversationCard()).findByText('Quero remarcar para sexta')).toBeTruthy();
    const event = screen.getByRole('region', { name: 'Evento do webhook' });
    expect(within(event).getByText('message.received · entregue ao seu app (200)')).toBeTruthy();
    expect(within(event).getByText('"message.received"')).toBeTruthy();
  });

  it('contato sem nome, número estrangeiro: o cabeçalho usa o número', async () => {
    const { user } = open(used());
    const to = await screen.findByLabelText('Para');
    await user.clear(to);
    await user.type(to, '+44 7700 900123');
    expect(screen.queryByText('você')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Enviar' }));
    const chat = conversationCard();
    expect(await within(chat).findByText('+44 7700900123')).toBeTruthy();
    expect(within(chat).getByText('sem nome no WhatsApp')).toBeTruthy();
  });
});

describe('tipos de mensagem (folha S1)', () => {
  it('"Mais tipos" abre o menu com os 7 tipos e troca o formulário', async () => {
    const { user } = open(used());
    await user.click(await screen.findByRole('button', { name: /Mais tipos/ }));
    const menu = screen.getByRole('menu');
    expect(
      within(menu)
        .getAllByRole('menuitem')
        .map((item) => item.textContent),
    ).toEqual([
      'Vídeo',
      'Figurinha',
      'Localização',
      'Contato',
      'Lista de opções',
      'Enquete',
      'Reação',
    ]);
    await user.click(within(menu).getByRole('menuitem', { name: 'Localização' }));
    expect(screen.queryByRole('menu')).toBeNull();
    await user.type(screen.getByLabelText('Latitude'), '-23.56');
    await user.type(screen.getByLabelText('Longitude'), '-46.65');
    expect(codePanel().textContent).toContain('latitude: -23.56,');
    await user.click(screen.getByRole('button', { name: 'Enviar' }));
    expect(await within(responseCard()).findByText('201 Created')).toBeTruthy();
  });

  it('imagem pede o link; a legenda é opcional', async () => {
    const { api, user } = open(used());
    await user.click(await screen.findByRole('button', { name: 'Imagem' }));
    const button = screen.getByRole('button', { name: 'Enviar' }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    expect(screen.getByText('Falta o link do arquivo.')).toBeTruthy();
    await user.type(screen.getByLabelText('Link da imagem'), 'https://exemplo.test/promo.jpg');
    await user.click(button);
    await within(responseCard()).findByText('201 Created');
    expect(api.sent.at(-1)).toEqual({
      to: '+55 11 99999-0000',
      image: { url: 'https://exemplo.test/promo.jpg' },
    });
  });

  it('botões ainda fechados (D-120): aviso e Enviar travado', async () => {
    const { user } = open(used());
    await user.click(await screen.findByRole('button', { name: 'Botões' }));
    expect(screen.getByText('Botões ainda não está liberado.')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Enviar' }) as HTMLButtonElement).disabled).toBe(
      true,
    );
  });
});

describe('privacidade', () => {
  it('o texto da mensagem não vai para o armazenamento do navegador nem para a URL', async () => {
    const { user } = open(used());
    const text = await screen.findByLabelText('Mensagem', { selector: 'textarea' });
    await user.clear(text);
    await user.type(text, 'segredo da consulta');
    await user.click(screen.getByRole('button', { name: 'Enviar' }));
    await within(responseCard()).findByText('201 Created');
    const stored = [localStorage, sessionStorage]
      .flatMap((storage) => Object.keys(storage).map((key) => `${key}=${storage.getItem(key)}`))
      .join('\n');
    expect(stored).not.toContain('segredo');
    expect(window.location.href).not.toContain('segredo');
  });
});
