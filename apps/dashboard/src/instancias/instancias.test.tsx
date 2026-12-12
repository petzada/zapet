import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PROJECT_STORAGE_KEY, shellRoutes } from '../shell';
import { createFakeSession, fakeLiveWorkspace, fakeSandboxWorkspace } from '../shell/testing/fakes';
import type { TestInstance } from './api';
import { InstanciasRequestError } from './http';
import { Instancias } from './Instancias';
import {
  createFakeInstancias,
  FAKE_PROJECT_ID,
  type FakeInstancias,
  type FakeInstanciasOptions,
  fakeInstances,
} from './testing/fakes';

const NOW = new Date('2026-12-10T14:31:00.000Z');
const FIRST = 'Atendimento da Clínica Sorriso';
const SECOND = 'Bot de Pedidos (teste)';

function open(
  options: FakeInstanciasOptions & {
    workspace?: typeof fakeSandboxWorkspace;
    toastMs?: number;
  } = {},
) {
  const { workspace = fakeSandboxWorkspace, toastMs, ...fakeOptions } = options;
  const api: FakeInstancias = createFakeInstancias({ now: () => NOW, ...fakeOptions });
  const router = createMemoryRouter(
    shellRoutes({
      services: { session: createFakeSession(), loadWorkspace: async () => workspace },
      pages: {
        instancias: <Instancias api={api} {...(toastMs !== undefined && { toastMs })} />,
      },
    }),
    { initialEntries: ['/instancias'] },
  );
  const view = render(<RouterProvider router={router} />);
  return { api, router, view, user: userEvent.setup() };
}

// Espera folgada: a 1ª tela de cada arquivo ainda está aquecendo o jsdom e os imports.
const WAIT = { timeout: 5000 };
const list = () => screen.findByRole('region', { name: 'Instâncias de teste' }, WAIT);
const detail = (name: string) => screen.findByRole('region', { name: `Instância ${name}` }, WAIT);
const dialog = (name: string | RegExp) => screen.findByRole('dialog', { name });
/** O toast da tela (a casca tem a própria região de avisos, vazia). */
const toast = () => document.querySelector<HTMLElement>('.instancias .toast');
const rowNames = (card: HTMLElement) =>
  [...card.querySelectorAll('.inst .nm')].map((node) => node.textContent);

const apiError = (status: number, detail: string, hint?: string) =>
  new InstanciasRequestError(status, { code: 'validation_failed', detail, ...(hint && { hint }) });

const many = (count: number, projectId = FAKE_PROJECT_ID): TestInstance[] =>
  Array.from({ length: count }, (_, index) => ({
    id: `inst_muitas${index}`,
    projectId,
    name: `Instância ${index + 1}`,
    phone: `+55 11 90000-000${index}`,
    mode: 'test' as const,
    status: 'connected' as const,
    createdAt: new Date(NOW.getTime() - index * 60_000).toISOString(),
    downSince: null,
  }));

beforeEach(() => localStorage.clear());
afterEach(cleanup);

describe('lista e instância selecionada (instancias.html, quadro 03)', () => {
  it('mostra as instâncias de teste, com a 1ª selecionada', async () => {
    open();
    const card = await list();

    expect(screen.getByRole('heading', { name: 'Instâncias' })).toBeTruthy();
    expect(
      screen.getByText('Instâncias de teste conectam na hora e não usam número de verdade.'),
    ).toBeTruthy();
    expect(screen.getByText('Grátis no modo teste · até 5 por projeto')).toBeTruthy();
    expect(rowNames(card)).toEqual([FIRST, SECOND]);
    expect(within(card).getByText('+55 11 90000-0001')).toBeTruthy();
    expect(within(card).getAllByText('Meu projeto')).toHaveLength(2);
    expect(within(card).getAllByText('Simulada')).toHaveLength(2);
    expect(within(card).getByText('2 instâncias de teste')).toBeTruthy();
    expect(
      within(card).getByRole('button', { name: new RegExp(FIRST), current: true }),
    ).toBeTruthy();

    const panel = await detail(FIRST);
    expect(within(panel).getByText('Projeto Meu projeto · número simulado')).toBeTruthy();
    expect(within(panel).getByText('inst_7Kx2aP9')).toBeTruthy();
    expect(within(panel).getByText('Renomear não muda o ID.')).toBeTruthy();
    expect(
      within(panel).getByRole('link', { name: 'Abrir no playground' }).getAttribute('href'),
    ).toBe('/playground');
    expect(within(panel).getByRole('tab', { name: 'Visão geral', selected: true })).toBeTruthy();
  });

  it('clicar em outra linha troca a instância selecionada', async () => {
    const { user } = open();
    const card = await list();

    await user.click(within(card).getByRole('button', { name: /Bot de Pedidos/ }));

    const panel = await detail(SECOND);
    expect(within(panel).getByText('inst_Bp4tT2x')).toBeTruthy();
    expect(screen.queryByRole('region', { name: `Instância ${FIRST}` })).toBeNull();
  });

  it('copia o ID e avisa', async () => {
    const { user } = open();
    const panel = await detail(FIRST);

    await user.click(within(panel).getByRole('button', { name: 'Copiar' }));

    expect(await within(panel).findByText('Copiado')).toBeTruthy();
    expect(await navigator.clipboard.readText()).toBe('inst_7Kx2aP9');
  });

  it('"Só com problema" sem resultado diz que está tudo no ar e volta com "Mostrar todas"', async () => {
    const { user } = open();
    const card = await list();

    await user.click(within(card).getByRole('switch', { name: 'Só com problema' }));

    expect(within(card).getByText('Todas as instâncias estão no ar')).toBeTruthy();
    expect(rowNames(card)).toEqual([]);
    await user.click(within(card).getByRole('button', { name: 'Mostrar todas' }));
    expect(rowNames(card)).toEqual([FIRST, SECOND]);
  });

  it('"Só com problema" deixa só a desconectada', async () => {
    const down: TestInstance = {
      ...(many(1)[0] as TestInstance),
      name: 'Caiu',
      status: 'disconnected',
      phone: null,
    };
    const { user } = open({ instances: [...fakeInstances, down] });
    const card = await list();
    expect(within(card).getByText('Desconectada')).toBeTruthy();
    expect(within(card).getByText('Sem número conectado')).toBeTruthy();

    await user.click(within(card).getByRole('switch', { name: 'Só com problema' }));

    expect(rowNames(card)).toEqual(['Caiu']);
    expect(await detail('Caiu')).toBeTruthy();
  });

  it('com "Todos os projetos", junta as instâncias e filtra por projeto na lista', async () => {
    localStorage.setItem(PROJECT_STORAGE_KEY, 'all');
    const other: TestInstance = {
      ...(many(1, 'proj_fake_agenda')[0] as TestInstance),
      name: 'Da agenda',
    };
    const { api, user } = open({
      workspace: fakeLiveWorkspace,
      instances: [...fakeInstances, other],
    });
    const card = await list();

    expect(api.calls.list).toBe(3);
    expect(rowNames(card)).toEqual(['Da agenda', FIRST, SECOND]);
    expect([...card.querySelectorAll('.ptag')].map((tag) => tag.textContent)).toEqual([
      'Agendamentos',
      'Meu projeto',
      'Meu projeto',
    ]);

    await user.selectOptions(
      within(card).getByRole('combobox', { name: 'Filtrar por projeto' }),
      'Agendamentos',
    );
    expect(rowNames(card)).toEqual(['Da agenda']);
  });
});

describe('vazio, carregando e erro (quadro 05 e folha S1)', () => {
  it('sem nenhuma instância, convida a criar a primeira', async () => {
    const { user } = open({ instances: [] });

    expect(
      await screen.findByRole('heading', { name: 'Nenhuma instância de teste por aqui' }),
    ).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'Instâncias de teste' })).toBeNull();

    const [create] = screen.getAllByRole('button', { name: 'Criar instância de teste' });
    await user.click(create as HTMLElement);
    expect(await dialog('Nova instância de teste')).toBeTruthy();
  });

  it('enquanto carrega, mostra os esqueletos e ainda não oferece criar', async () => {
    const { api } = open({ holdList: true });

    expect(await screen.findByLabelText('Carregando as instâncias')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Criar instância de teste' })).toBeNull();

    api.release();
    expect(await list()).toBeTruthy();
  });

  it('se a lista não carrega, diz o que houve e tenta de novo', async () => {
    const { api, user } = open({ failList: 1 });

    const alert = await screen.findByRole('alert');
    expect(within(alert).getByText('Não conseguimos carregar suas instâncias')).toBeTruthy();
    expect(
      within(alert).getByText('Nada foi perdido: suas instâncias de teste continuam como estavam.'),
    ).toBeTruthy();

    await user.click(within(alert).getByRole('button', { name: 'Tentar de novo' }));
    expect(rowNames(await list())).toEqual([FIRST, SECOND]);
    expect(api.calls.list).toBe(2);
  });

  it('mostra o próximo passo que a API mandou quando a lista falha', async () => {
    open({ failList: true, listError: apiError(503, 'Fora do ar.', 'Tente em 1 minuto.') });

    expect(await screen.findByText('Tente em 1 minuto.')).toBeTruthy();
  });
});

describe('criar (folha S2, "Nova instância")', () => {
  it('cria, seleciona a nova e avisa', async () => {
    const { api, user } = open();
    await list();

    await user.click(screen.getByRole('button', { name: 'Criar instância de teste' }));
    const modal = await dialog('Nova instância de teste');
    expect(
      within(modal).getByText('Só para você reconhecer. O código usa o ID, que nunca muda.'),
    ).toBeTruthy();
    // Com um projeto só, não pergunta o projeto.
    expect(within(modal).queryByLabelText('Projeto')).toBeNull();
    await user.type(within(modal).getByLabelText('Nome'), '  Loja   do Centro ');
    await user.click(within(modal).getByRole('button', { name: 'Criar instância' }));

    const panel = await detail('Loja do Centro');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(rowNames(await list())).toEqual(['Loja do Centro', FIRST, SECOND]);
    expect(within(panel).getByText('Simulada')).toBeTruthy();
    expect(api.instances()[0]).toMatchObject({
      name: 'Loja do Centro',
      projectId: FAKE_PROJECT_ID,
    });
    expect(toast()?.textContent).toContain('Instância de teste criada');
  });

  it('sem nome, diz o que falta e não chama a API', async () => {
    const { api, user } = open();
    await list();

    await user.click(screen.getByRole('button', { name: 'Criar instância de teste' }));
    const modal = await dialog('Nova instância de teste');
    await user.click(within(modal).getByRole('button', { name: 'Criar instância' }));

    expect(within(modal).getByRole('alert').textContent).toContain('Dê um nome para a instância');
    expect(api.calls.create).toBe(0);
  });

  it('se a API recusa, mostra o motivo e mantém o modal aberto', async () => {
    const { user } = open({ failCreate: apiError(422, 'Nome recusado.', 'Use outro nome.') });
    await list();

    await user.click(screen.getByRole('button', { name: 'Criar instância de teste' }));
    const modal = await dialog('Nova instância de teste');
    await user.type(within(modal).getByLabelText('Nome'), 'Loja');
    await user.click(within(modal).getByRole('button', { name: 'Criar instância' }));

    expect((await within(modal).findByRole('alert')).textContent).toBe('Use outro nome.');
    expect(within(modal).getByRole('button', { name: 'Criar instância' })).toBeTruthy();
  });

  it('com o projeto no teto de 5, explica e não deixa criar', async () => {
    const { api, user } = open({ instances: many(5) });
    await list();

    await user.click(screen.getByRole('button', { name: 'Criar instância de teste' }));
    const modal = await dialog('Nova instância de teste');

    expect(within(modal).getByRole('alert').textContent).toContain(
      'Este projeto já tem 5 instâncias de teste',
    );
    const submit = within(modal).getByRole('button', { name: 'Criar instância' });
    expect(submit).toHaveProperty('disabled', true);
    expect(api.calls.create).toBe(0);
  });

  it('com vários projetos, pergunta em qual criar', async () => {
    localStorage.setItem(PROJECT_STORAGE_KEY, 'all');
    const { api, user } = open({ workspace: fakeLiveWorkspace });
    await list();

    await user.click(screen.getByRole('button', { name: 'Criar instância de teste' }));
    const modal = await dialog('Nova instância de teste');
    await user.type(within(modal).getByLabelText('Nome'), 'Lembretes');
    await user.selectOptions(within(modal).getByLabelText('Projeto'), 'Pós-consulta');
    await user.click(within(modal).getByRole('button', { name: 'Criar instância' }));

    await detail('Lembretes');
    expect(api.instances()[0]).toMatchObject({ name: 'Lembretes', projectId: 'proj_fake_pos' });
  });

  it('Esc e "Cancelar" fecham sem criar', async () => {
    const { api, user } = open();
    await list();
    const trigger = screen.getByRole('button', { name: 'Criar instância de teste' });

    await user.click(trigger);
    await dialog('Nova instância de teste');
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(trigger);

    await user.click(trigger);
    const modal = await dialog('Nova instância de teste');
    await user.click(within(modal).getByRole('button', { name: 'Cancelar' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(api.calls.create).toBe(0);
  });
});

describe('renomear (folha S2, "Renomear")', () => {
  it('troca o nome na lista e no painel, e diz que o ID não muda', async () => {
    const { api, user } = open();
    const panel = await detail(FIRST);

    await user.click(within(panel).getByRole('button', { name: 'Renomear' }));
    const modal = await dialog('Renomear instância');
    const field = within(modal).getByLabelText('Nome') as HTMLInputElement;
    expect(field.value).toBe(FIRST);
    expect(modal.textContent).toContain(
      'O ID inst_7Kx2aP9 continua o mesmo; nada quebra no seu código.',
    );
    await user.clear(field);
    await user.type(field, 'Clínica Sorriso · Recepção');
    await user.click(within(modal).getByRole('button', { name: 'Salvar' }));

    const renamed = await detail('Clínica Sorriso · Recepção');
    expect(within(renamed).getByText('inst_7Kx2aP9')).toBeTruthy();
    expect(rowNames(await list())).toEqual(['Clínica Sorriso · Recepção', SECOND]);
    expect(api.instances()[0]?.name).toBe('Clínica Sorriso · Recepção');
  });

  it('se não salva, diz na hora e mantém o nome antigo', async () => {
    const { user } = open({ failRename: true });
    const panel = await detail(FIRST);

    await user.click(within(panel).getByRole('button', { name: 'Renomear' }));
    const modal = await dialog('Renomear instância');
    await user.type(within(modal).getByLabelText('Nome'), ' 2');
    await user.click(within(modal).getByRole('button', { name: 'Salvar' }));

    expect((await within(modal).findByRole('alert')).textContent).toBe(
      'Não conseguimos salvar o nome. Tente de novo.',
    );
    expect(rowNames(await list())).toEqual([FIRST, SECOND]);
  });

  it('sem mudar o nome, só fecha', async () => {
    const { api, user } = open();
    const panel = await detail(FIRST);

    await user.click(within(panel).getByRole('button', { name: 'Renomear' }));
    const modal = await dialog('Renomear instância');
    await user.click(within(modal).getByRole('button', { name: 'Salvar' }));

    expect(screen.queryByRole('dialog')).toBeNull();
    expect(api.calls.rename).toBe(0);
  });
});

describe('configurações (quadro 06 e folha S3, "Instância de teste")', () => {
  async function openSettings(options: FakeInstanciasOptions = {}) {
    const opened = open(options);
    const panel = await detail(FIRST);
    await opened.user.click(within(panel).getByRole('tab', { name: 'Configurações' }));
    return { ...opened, panel };
  }

  it('mostra identificação, conversas e excluir, sem MCP (D-141) nem exportar', async () => {
    const { panel } = await openSettings();

    expect(within(panel).getByText('Identificação')).toBeTruthy();
    expect(
      within(panel).getByText('Nunca muda. A instância também não troca de projeto.'),
    ).toBeTruthy();
    const inbox = await within(panel).findByRole('switch', { name: 'Guardar conversas' });
    expect(inbox.getAttribute('aria-checked')).toBe('true');
    expect(inbox.textContent).toBe('Ligado');
    expect(
      within(panel).getByText(
        'Texto e mídia por 30 dias, para ler na Inbox e pela API. O prazo é o mesmo para todos os números da conta.',
      ),
    ).toBeTruthy();
    expect(within(panel).queryByText(/MCP/)).toBeNull();
    expect(within(panel).queryAllByRole('switch')).toHaveLength(1);
    expect(
      within(panel).getByText('Instância de teste: some na hora, sem os 7 dias.'),
    ).toBeTruthy();
    expect(within(panel).queryByText(/Exportar/)).toBeNull();
  });

  it('desligar a Inbox salva com o switch travado em "Salvando…"', async () => {
    const { api, user, panel } = await openSettings({ holdSaveSettings: true });
    const inbox = await within(panel).findByRole('switch', { name: 'Guardar conversas' });

    await user.click(inbox);
    await user.click(
      within(await dialog('Parar de guardar conversas?')).getByRole('button', {
        name: 'Parar de guardar',
      }),
    );
    // S3, "Salvando": o switch mostra que está carregando e trava.
    expect(inbox.textContent).toBe('Salvando…');
    expect(inbox.getAttribute('aria-busy')).toBe('true');
    expect(inbox).toHaveProperty('disabled', true);

    api.release();
    await waitFor(() => expect(inbox.textContent).toBe('Desligado'));
    expect(inbox.getAttribute('aria-checked')).toBe('false');
    expect(api.settingsOf('inst_7Kx2aP9').storeConversations).toBe(false);
  });

  it('se não salva, volta ao estado anterior, diz na linha e tenta de novo', async () => {
    const { api, user, panel } = await openSettings({ failSaveSettings: 1 });
    const inbox = await within(panel).findByRole('switch', { name: 'Guardar conversas' });

    await user.click(inbox);
    await user.click(
      within(await dialog('Parar de guardar conversas?')).getByRole('button', {
        name: 'Parar de guardar',
      }),
    );

    const alert = await within(panel).findByRole('alert');
    expect(alert.textContent).toContain('Não conseguimos salvar. Continua ligado.');
    expect(inbox.getAttribute('aria-checked')).toBe('true');

    await user.click(within(alert).getByRole('button', { name: 'Tentar de novo' }));
    await waitFor(() => expect(inbox.getAttribute('aria-checked')).toBe('false'));
    expect(within(panel).queryByRole('alert')).toBeNull();
    expect(api.calls.saveSettings).toBe(2);
  });

  it('desligar a Inbox pede confirmação e vira "só relay"', async () => {
    const { api, user, panel } = await openSettings();
    const inbox = await within(panel).findByRole('switch', { name: 'Guardar conversas' });

    await user.click(inbox);
    const modal = await dialog('Parar de guardar conversas?');
    expect(modal.textContent).toContain('nada fica guardado');
    expect(api.calls.saveSettings).toBe(0);
    await user.click(within(modal).getByRole('button', { name: 'Parar de guardar' }));

    await waitFor(() => expect(inbox.getAttribute('aria-checked')).toBe('false'));
    expect(panel.textContent).toContain(
      'Só relay: o webhook entrega tudo e nada fica guardado, nem para o suporte.',
    );
    expect(api.settingsOf('inst_7Kx2aP9').storeConversations).toBe(false);
  });

  it('cancelar a confirmação não muda nada; religar também pergunta', async () => {
    const { api, user, panel } = await openSettings({
      settings: { inst_7Kx2aP9: { storeConversations: false, retentionDays: 30 } },
    });
    const inbox = await within(panel).findByRole('switch', { name: 'Guardar conversas' });
    expect(inbox.textContent).toBe('Desligado');

    await user.click(inbox);
    const modal = await dialog('Voltar a guardar conversas?');
    expect(modal.textContent).toContain('O que chegou enquanto estava em só relay não volta.');
    await user.click(within(modal).getByRole('button', { name: 'Cancelar' }));
    expect(api.calls.saveSettings).toBe(0);

    await user.click(inbox);
    await user.click(
      within(await dialog('Voltar a guardar conversas?')).getByRole('button', {
        name: 'Voltar a guardar',
      }),
    );
    await waitFor(() => expect(inbox.getAttribute('aria-checked')).toBe('true'));
  });

  it('se as configurações não carregam, diz e tenta de novo', async () => {
    const { user, panel } = await openSettings({ failSettings: 1 });

    const alert = await within(panel).findByRole('alert');
    expect(alert.textContent).toContain('Não conseguimos carregar as configurações');
    // Identificação e excluir não dependem da carga.
    expect(within(panel).getByText('ID para o código')).toBeTruthy();

    await user.click(within(alert).getByRole('button', { name: 'Tentar de novo' }));
    expect(await within(panel).findByRole('switch', { name: 'Guardar conversas' })).toBeTruthy();
  });

  it('renomear e excluir também saem das configurações', async () => {
    const { user, panel } = await openSettings();

    await user.click(within(panel).getByRole('button', { name: 'Renomear' }));
    const rename = await dialog('Renomear instância');
    await user.click(within(rename).getByRole('button', { name: 'Cancelar' }));

    await user.click(within(panel).getByRole('button', { name: 'Excluir' }));
    expect(await dialog(`Excluir "${FIRST}"?`)).toBeTruthy();
  });
});

describe('excluir com confirmação (folha S2, "Excluir" e "Menu de mais ações")', () => {
  async function openRemove(options: Parameters<typeof open>[0] = {}) {
    const opened = open(options);
    const panel = await detail(FIRST);
    await opened.user.click(within(panel).getByRole('button', { name: 'Mais ações' }));
    await opened.user.click(await screen.findByRole('menuitem', { name: 'Excluir instância' }));
    return { ...opened, modal: await dialog(`Excluir "${FIRST}"?`) };
  }

  it('pede o nome: o botão só libera quando confere', async () => {
    const { api, user, modal } = await openRemove();

    expect(modal.textContent).toContain(
      'A instância de teste some na hora. Não dá para restaurar.',
    );
    expect(modal.textContent).toContain('Chamadas para inst_7Kx2aP9 passam a voltar 404.');
    const confirm = within(modal).getByRole('button', { name: 'Excluir instância' });
    expect(confirm).toHaveProperty('disabled', true);

    const field = within(modal).getByLabelText('Digite o nome da instância para confirmar');
    await user.type(field, 'Atendimento');
    expect(confirm).toHaveProperty('disabled', true);
    await user.type(field, ' da Clínica Sorriso{Enter}');

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(api.instances().map((instance) => instance.name)).toEqual([SECOND]);
    expect(rowNames(await list())).toEqual([SECOND]);
    expect(await detail(SECOND)).toBeTruthy();
    expect(toast()?.getAttribute('role')).toBe('status');
    expect(toast()?.textContent).toContain(`"${FIRST}" excluída`);
    expect(toast()?.textContent).toContain('Instância de teste: sumiu na hora.');
  });

  it('cancelar não exclui', async () => {
    const { api, user, modal } = await openRemove();

    await user.click(within(modal).getByRole('button', { name: 'Cancelar' }));

    expect(screen.queryByRole('dialog')).toBeNull();
    expect(api.calls.remove).toBe(0);
    expect(rowNames(await list())).toEqual([FIRST, SECOND]);
  });

  it('se não exclui, diz e a instância continua na lista', async () => {
    const { user, modal } = await openRemove({ failRemove: true });

    await user.type(
      within(modal).getByLabelText('Digite o nome da instância para confirmar'),
      FIRST,
    );
    await user.click(within(modal).getByRole('button', { name: 'Excluir instância' }));

    expect((await within(modal).findByRole('alert')).textContent).toBe(
      'Não conseguimos excluir. A instância continua aqui. Tente de novo.',
    );
    expect(rowNames(await list())).toEqual([FIRST, SECOND]);
  });

  it('excluir a última volta ao vazio', async () => {
    const { user, modal } = await openRemove({ instances: [fakeInstances[0] as TestInstance] });

    await user.type(
      within(modal).getByLabelText('Digite o nome da instância para confirmar'),
      FIRST,
    );
    await user.click(within(modal).getByRole('button', { name: 'Excluir instância' }));

    expect(
      await screen.findByRole('heading', { name: 'Nenhuma instância de teste por aqui' }),
    ).toBeTruthy();
  });

  it('o menu fecha com Esc e devolve o foco', async () => {
    const { user } = open();
    const panel = await detail(FIRST);
    const more = within(panel).getByRole('button', { name: 'Mais ações' });

    await user.click(more);
    expect(await screen.findByRole('menu', { name: 'Mais ações' })).toBeTruthy();
    await user.keyboard('{Escape}');

    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(more);
  });

  it('o toast some sozinho', async () => {
    const { user, modal } = await openRemove({ toastMs: 20 });

    await user.type(
      within(modal).getByLabelText('Digite o nome da instância para confirmar'),
      FIRST,
    );
    await user.click(within(modal).getByRole('button', { name: 'Excluir instância' }));

    await waitFor(() => expect(toast()).toBeTruthy());
    await waitFor(() => expect(toast()).toBeNull());
  });
});
