// "Pronto quando" da F3-21: os quadros de design/telas/inbox.html (com os da F8-00: busca, quem
// respondeu e o histórico da conta), com o servidor falso (`testing/fakes.ts`) no lugar das rotas
// `/dashboard/inbox` e `/dashboard/instances`.
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ALL_PROJECTS, MODE_STORAGE_KEY, PROJECT_STORAGE_KEY, shellRoutes } from '../shell';
import { createFakeSession, fakeLiveWorkspace } from '../shell/testing/fakes';
import type { InboxApi } from './api';
import { Inbox } from './Inbox';
import {
  COBRANCA,
  createFakeInbox,
  type FakeInboxOptions,
  fakeConversations,
  fakeInstances,
  fakeMessage,
  LOJA,
  RECEPCAO,
} from './testing/fakes';

const WAIT = { timeout: 5000 };
const NOW = new Date('2026-12-12T14:30:00-03:00');

function scenario(options: Partial<FakeInboxOptions> = {}) {
  const data = fakeConversations(NOW);
  const api = createFakeInbox({
    instances: fakeInstances(),
    chats: data.chats,
    messages: data.messages,
    pauses: { [data.fernanda.id]: 'phone' },
    now: () => NOW,
    ...options,
  });
  return { api, data };
}

function open(api: InboxApi) {
  const router = createMemoryRouter(
    shellRoutes({
      services: { session: createFakeSession(), loadWorkspace: async () => fakeLiveWorkspace },
      pages: { inbox: <Inbox api={api} now={() => NOW} debounceMs={0} /> },
    }),
    { initialEntries: ['/inbox'] },
  );
  const view = render(<RouterProvider router={router} />);
  return { router, view, user: userEvent.setup() };
}

const list = () => screen.findByRole('list', { name: 'Conversas' }, WAIT);
const dialog = (name: string | RegExp) => screen.findByRole('dialog', { name }, WAIT);
const convo = () => document.querySelector<HTMLElement>('.inbox .convo');
const side = () => document.querySelector<HTMLElement>('.inbox .side2');

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem(MODE_STORAGE_KEY, 'live');
  localStorage.setItem(PROJECT_STORAGE_KEY, ALL_PROJECTS);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('quadro 01: todas as instâncias, conversa aberta e contato', () => {
  it('lista as conversas da mais recente para a mais antiga, com a etiqueta da instância', async () => {
    const { api } = scenario();
    open(api);
    const items = within(await list()).getAllByRole('listitem');
    // O grupo fica de fora com "Só individuais" ligado (padrão).
    expect(items).toHaveLength(8);
    expect(within(items[0] as HTMLElement).getByText(/Mariana Figueiredo/)).toBeTruthy();
    expect(within(items[0] as HTMLElement).getByText('Loja Centro')).toBeTruthy();
    expect(
      within(items[2] as HTMLElement).getByText('Você: Seu pedido saiu para entrega'),
    ).toBeTruthy();
    expect(screen.getByText('Áudio · 0:42')).toBeTruthy();
    expect(screen.getByText('8 conversas')).toBeTruthy();
    expect(screen.queryByText(/Equipe Loja Centro/)).toBeNull();
    expect(
      screen.getByText(/O que suas instâncias receberam e enviaram nos últimos 30 dias/),
    ).toBeTruthy();
  });

  it('a mais recente já abre: falha, apagada, editada, mídia e o contato com chat_id', async () => {
    const { api, data } = scenario();
    open(api);
    await waitFor(() => expect(convo()?.textContent).toContain('editada'), WAIT);
    const box = convo() as HTMLElement;
    expect(within(box).getByText('falhou')).toBeTruthy();
    expect(within(box).getByText(/Mensagem apagada pelo contato/)).toBeTruthy();
    expect(within(box).getByText(/Foto indisponível/)).toBeTruthy();
    expect(within(box).getByText(/Guardamos 30 dias/)).toBeTruthy();
    expect(
      within(box).getByRole('link', { name: 'Guardar por 90 dias' }).getAttribute('href'),
    ).toBe('/conta');
    await waitFor(() => expect(side()?.textContent).toContain('7 · 5 recebidas'), WAIT);
    const contact = side() as HTMLElement;
    expect(within(contact).getByText(data.mariana.id)).toBeTruthy();
    expect(within(contact).getByText('30 dias · texto e mídia')).toBeTruthy();
    expect(within(contact).getByRole('link', { name: /Abrir no Playground/ })).toBeTruthy();
  });

  it('conteúdo de terceiro é texto: nada de HTML e nenhum link automático', async () => {
    const { api, data } = scenario();
    const evil = fakeMessage(
      {
        chat: data.mariana,
        minutesAgo: 0,
        text: '<img src=x onerror=alert(1)> veja https://golpe.exemplo.test',
      },
      NOW,
    );
    const custom = createFakeInbox({
      instances: fakeInstances(),
      chats: data.chats,
      messages: [...data.messages, evil],
      now: () => NOW,
    });
    open(custom);
    await waitFor(() => expect(convo()?.textContent).toContain('onerror=alert(1)'), WAIT);
    const box = convo() as HTMLElement;
    expect(box.querySelector('img')).toBeNull();
    expect(within(box).queryByRole('link', { name: /golpe/ })).toBeNull();
    expect(api).toBeTruthy();
  });

  it('mídia: a foto pela URL assinada e o documento com rel="noopener noreferrer"', async () => {
    const { data } = scenario();
    const photo = fakeMessage(
      {
        chat: data.fernanda,
        minutesAgo: 1,
        type: 'image',
        mediaUrl: 'https://api.exemplo.test/media/tok.sig',
      },
      NOW,
    );
    const doc = fakeMessage(
      {
        chat: data.fernanda,
        minutesAgo: 0,
        type: 'document',
        filename: 'boleto.pdf',
        mediaUrl: 'https://api.exemplo.test/media/doc.sig',
      },
      NOW,
    );
    const api = createFakeInbox({
      instances: fakeInstances(),
      chats: [{ ...data.fernanda, lastMessageAt: NOW.toISOString() }],
      messages: [...data.messages.filter((m) => m.chatId === data.fernanda.id), photo, doc],
      now: () => NOW,
    });
    open(api);
    await waitFor(() => expect(convo()?.querySelector('img')).toBeTruthy(), WAIT);
    expect(convo()?.querySelector('img')?.getAttribute('src')).toBe(
      'https://api.exemplo.test/media/tok.sig',
    );
    const link = within(convo() as HTMLElement).getByRole('link', { name: 'Baixar' });
    expect(link.getAttribute('rel')).toBe('noopener noreferrer');
    expect(link.getAttribute('href')).toBe('https://api.exemplo.test/media/doc.sig?download=1');
  });

  it('"Só individuais" desligado: o grupo entra na lista', async () => {
    const { api } = scenario();
    const { user } = open(api);
    await list();
    await user.click(screen.getByRole('switch', { name: 'Só individuais' }));
    expect(await screen.findByText(/Equipe Loja Centro/, undefined, WAIT)).toBeTruthy();
    expect(within(await list()).getAllByRole('listitem')).toHaveLength(9);
  });

  it('o filtro de instância deixa só as conversas dela', async () => {
    const { api } = scenario();
    const { user } = open(api);
    await list();
    await user.selectOptions(screen.getByLabelText('Instância'), 'Cobrança');
    const items = within(await list()).getAllByRole('listitem');
    expect(items).toHaveLength(1);
    expect(within(items[0] as HTMLElement).getByText('Fernanda Lima')).toBeTruthy();
  });

  it('instância desconectada: a conversa segue legível e a faixa leva a reconectar', async () => {
    const { api } = scenario();
    const { user } = open(api);
    await user.click(await screen.findByText('Roberto Nascimento', undefined, WAIT));
    expect(
      await screen.findByText('Agendamentos está desconectada.', undefined, WAIT),
    ).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Reconectar' }).getAttribute('href')).toBe(
      '/instancias',
    );
  });
});

describe('quadro 02: ver na API', () => {
  it('a conversa vira o JSON da rota pública, e volta', async () => {
    const { api } = scenario();
    const { user } = open(api);
    await waitFor(() => expect(convo()?.textContent).toContain('editada'), WAIT);
    await user.click(screen.getByRole('button', { name: 'Ver na API' }));
    const pre = await waitFor(() => {
      const found = document.querySelector('.inbox .apiv pre');
      if (!found) throw new Error('sem JSON');
      return found;
    }, WAIT);
    const body = JSON.parse(pre.textContent ?? '{}');
    expect(body.has_more).toBe(false);
    expect(body.data[0]).toMatchObject({ type: 'text', from_me: false, instance_id: LOJA });
    expect(
      screen.getByText(new RegExp(`GET /v1/instances/${LOJA}/messages\\?chat_id=`)),
    ).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Voltar para a conversa' }));
    expect(document.querySelector('.inbox .apiv')).toBeNull();
  });
});

describe('quadro 03: Inbox desligada', () => {
  it('explica o modo só relay e liga a Inbox pela confirmação', async () => {
    const { api } = scenario();
    const { user } = open(api);
    await list();
    await user.selectOptions(screen.getByLabelText('Instância'), 'Clínica Sorriso · Recepção');
    expect(
      await screen.findByText('A Inbox está desligada nesta instância', undefined, WAIT),
    ).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Ligar a Inbox' }));
    const box = await dialog('Ligar a Inbox de "Clínica Sorriso · Recepção"?');
    await user.click(within(box).getByRole('button', { name: 'Ligar Inbox' }));
    expect(await screen.findByText('Inbox ligada', undefined, WAIT)).toBeTruthy();
    expect(api.inboxEnabled(RECEPCAO)).toBe(true);
    // Ligada e sem conversa ainda: o quadro 04.
    expect(await screen.findByText('Nenhuma conversa ainda', undefined, WAIT)).toBeTruthy();
  });
});

describe('quadro 04: nenhuma conversa ainda', () => {
  it('convida para o Playground', async () => {
    const api = createFakeInbox({ instances: fakeInstances(), now: () => NOW });
    open(api);
    expect(await screen.findByText('Nenhuma conversa ainda', undefined, WAIT)).toBeTruthy();
    expect(screen.getByRole('link', { name: /Abrir o Playground/ }).getAttribute('href')).toBe(
      '/playground',
    );
  });
});

describe('quadro 05: carregando, e o erro', () => {
  it('esqueletos enquanto a API não responde', async () => {
    const pending: InboxApi = {
      ...createFakeInbox(),
      instances: () => new Promise(() => {}),
    };
    open(pending);
    expect(await screen.findByText('Carregando conversas', undefined, WAIT)).toBeTruthy();
    expect(document.querySelectorAll('.inbox [aria-busy="true"]').length).toBe(3);
  });

  it('o erro de carga diz o que aconteceu e tenta de novo', async () => {
    const { api } = scenario();
    api.failNext(new Error('rede'));
    const { user } = open(api);
    expect(
      await screen.findByText('Não conseguimos carregar a Inbox', undefined, WAIT),
    ).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Tentar de novo' }));
    expect(await list()).toBeTruthy();
  });
});

describe('quadro 06: busca, quem respondeu e a pausa do agente', () => {
  it('busca em todas as instâncias, com o termo marcado e o período', async () => {
    const { api } = scenario();
    const { user } = open(api);
    await list();
    await user.type(screen.getByLabelText('Buscar conversas e mensagens'), 'BOLETO');
    const results = await screen.findByRole('list', { name: 'Resultados da busca' }, WAIT);
    await waitFor(() => expect(within(results).getAllByRole('listitem')).toHaveLength(3), WAIT);
    const marks = [...results.querySelectorAll('mark')].map((m) => m.textContent);
    expect(marks).toEqual(['boleto', 'boleto', 'boleto']);
    expect(screen.getByText('3 mensagens em 3 conversas · 30 dias')).toBeTruthy();
    expect(within(results).getByText(/Agente:/)).toBeTruthy();
    expect(screen.getByText(/A busca olha os últimos 30 dias/)).toBeTruthy();
    // Todas as instâncias em vista foram buscadas, com o trecho como digitado.
    const searched = api.calls.filter(
      (c) => c.method === 'messages' && 'q' in (c.args[1] as object),
    );
    expect(new Set(searched.map((c) => c.args[0])).size).toBe(fakeInstances().length);
  });

  it('abrir o resultado mostra quem respondeu, marca o termo e devolve ao agente', async () => {
    const { api } = scenario();
    const { user } = open(api);
    await list();
    await user.type(screen.getByLabelText('Buscar conversas e mensagens'), 'boleto');
    const results = await screen.findByRole('list', { name: 'Resultados da busca' }, WAIT);
    await user.click(await within(results).findByText('Fernanda Lima', undefined, WAIT));

    await waitFor(() => expect(convo()?.textContent).toContain('Agente · Cobrança'), WAIT);
    expect(within(convo() as HTMLElement).getByText('Você, pelo celular')).toBeTruthy();
    expect(convo()?.querySelector('mark')?.textContent).toBe('boleto');
    expect(screen.getByText('Agente pausado nesta conversa.')).toBeTruthy();

    await user.click(screen.getByRole('button', { name: 'Devolver ao agente' }));
    await waitFor(
      () => expect(screen.queryByText('Agente pausado nesta conversa.')).toBeNull(),
      WAIT,
    );
    expect(api.calls.some((c) => c.method === 'resumeAgent')).toBe(true);
  });

  it('busca sem resultado diz o período e limpa', async () => {
    const { api } = scenario();
    const { user } = open(api);
    await list();
    const input = screen.getByLabelText('Buscar conversas e mensagens');
    await user.type(input, 'nota fiscal');
    expect(
      await screen.findByText('Nada com "nota fiscal" nos últimos 30 dias', undefined, WAIT),
    ).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Limpar busca' }));
    expect((input as HTMLInputElement).value).toBe('');
    expect(await list()).toBeTruthy();
  });

  it('menos de 3 letras não busca', async () => {
    const { api } = scenario();
    const { user } = open(api);
    await list();
    await user.type(screen.getByLabelText('Buscar conversas e mensagens'), 'bo');
    expect(screen.getByText('Digite pelo menos 3 letras')).toBeTruthy();
    expect(api.calls.some((c) => c.method === 'messages' && 'q' in (c.args[1] as object))).toBe(
      false,
    );
  });
});

describe('folha S3: histórico da conta de 7 dias (D-140)', () => {
  it('o fim do histórico e a busca vazia oferecem guardar por mais tempo', async () => {
    const { api } = scenario({
      instances: fakeInstances().map((i) => ({ ...i, retentionDays: 7 })),
    });
    const { user } = open(api);
    await waitFor(() => expect(convo()?.textContent).toContain('Guardamos 7 dias'), WAIT);
    expect(
      within(convo() as HTMLElement).getByRole('link', { name: 'Guardar por mais tempo' }),
    ).toBeTruthy();
    await user.type(screen.getByLabelText('Buscar conversas e mensagens'), 'nota fiscal');
    expect(
      await screen.findByText('Nada com "nota fiscal" nos últimos 7 dias', undefined, WAIT),
    ).toBeTruthy();
    expect(screen.getByText(/Seu histórico guarda 7 dias/)).toBeTruthy();
    const offer = screen
      .getAllByRole('link', { name: 'Guardar por mais tempo' })
      .map((a) => a.getAttribute('href'));
    expect(offer).toContain('/conta');
  });
});

describe('folha S2: dados do contato (LGPD)', () => {
  it('apagar pede o número, apaga de vez e tira a conversa da lista', async () => {
    const { api, data } = scenario();
    const { user } = open(api);
    await waitFor(() => expect(side()?.textContent).toContain('7 · 5 recebidas'), WAIT);
    await user.click(screen.getByRole('button', { name: 'Apagar dados do contato' }));
    const box = await dialog('Apagar os dados deste contato?');
    expect(within(box).getByText('as 7 mensagens')).toBeTruthy();
    const confirm = within(box).getByRole('button', { name: 'Apagar dados' });
    expect((confirm as HTMLButtonElement).disabled).toBe(true);
    await user.type(within(box).getByLabelText('Digite o número para confirmar'), '11 98123-0000');
    expect((confirm as HTMLButtonElement).disabled).toBe(true);
    await user.clear(within(box).getByLabelText('Digite o número para confirmar'));
    await user.type(
      within(box).getByLabelText('Digite o número para confirmar'),
      '+55 11 98123-4567',
    );
    await user.click(confirm);
    expect(await screen.findByText('Dados do contato apagados', undefined, WAIT)).toBeTruthy();
    expect(screen.getByText('7 mensagens saíram do Zapet.')).toBeTruthy();
    expect(api.chatsOf(LOJA).some((c) => c.id === data.mariana.id)).toBe(false);
    expect(screen.queryByText(/Mariana Figueiredo/, { selector: '.nm' })).toBeNull();
  });

  it('exportar baixa JSON ou CSV', async () => {
    const created: Blob[] = [];
    vi.stubGlobal(
      'URL',
      Object.assign(Object.create(URL), {
        createObjectURL: (blob: Blob) => {
          created.push(blob);
          return 'blob:fake';
        },
        revokeObjectURL: () => {},
      }),
    );
    const { api, data } = scenario();
    const { user } = open(api);
    await waitFor(() => expect(side()).toBeTruthy(), WAIT);
    await user.click(
      await screen.findByRole('button', { name: /Exportar dados do contato/ }, WAIT),
    );
    const box = await dialog(/Exportar dados de Mariana/);
    expect(within(box).getByText(/\+55 11 98123-4567, na instância Loja Centro/)).toBeTruthy();
    await user.click(within(box).getByRole('radio', { name: 'CSV' }));
    await user.click(within(box).getByRole('button', { name: 'Baixar' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull(), WAIT);
    expect(api.calls.find((c) => c.method === 'exportChat')?.args).toEqual([
      LOJA,
      data.mariana.id,
      'csv',
    ]);
    expect(created).toHaveLength(1);
  });

  it('a conversa da Cobrança tem a etiqueta da instância certa', async () => {
    const { api } = scenario();
    const { user } = open(api);
    await user.click(await screen.findByText('Fernanda Lima', { selector: '.nm' }, WAIT));
    await waitFor(() => expect(side()?.textContent).toContain('Cobrança'), WAIT);
    expect(api.calls.some((c) => c.method === 'chat' && c.args[0] === COBRANCA)).toBe(true);
  });
});
