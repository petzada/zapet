// "Pronto quando" da F8-08: os quadros de design/telas/agentes.html (F8-00), com o servidor falso
// (`testing/fakes.ts`) no lugar das rotas `/dashboard/agents` e `/dashboard/instances`.
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ALL_PROJECTS, MODE_STORAGE_KEY, PROJECT_STORAGE_KEY, shellRoutes } from '../shell';
import { createFakeSession, fakeLiveWorkspace } from '../shell/testing/fakes';
import { Agentes } from './Agentes';
import type { PanelAgent } from './api';
import { MOBILE_QUERY } from './parts';
import {
  createFakeAgentes,
  type FakeAgentes,
  type FakeAgentesOptions,
  fakeAgents,
  fakeSummary,
} from './testing/fakes';

const WAIT = { timeout: 5000 };

function open(options: FakeAgentesOptions & { path?: string } = {}) {
  const { path = '/agentes', ...fakeOptions } = options;
  const api: FakeAgentes = createFakeAgentes({ agents: fakeAgents(), ...fakeOptions });
  const router = createMemoryRouter(
    shellRoutes({
      services: { session: createFakeSession(), loadWorkspace: async () => fakeLiveWorkspace },
      pages: { agentes: <Agentes api={api} /> },
    }),
    { initialEntries: [path] },
  );
  const view = render(<RouterProvider router={router} />);
  return { api, router, view, user: userEvent.setup() };
}

const rows = () => screen.findByRole('list', { name: 'Agentes' }, WAIT);
const dialog = (name: string | RegExp) => screen.findByRole('dialog', { name }, WAIT);
const toast = () => document.querySelector<HTMLElement>('.agentes .toast');
const agent = (api: FakeAgentes, id: string): PanelAgent | undefined =>
  api.agents().find((a) => a.id === id);

function mobile(matches: boolean): void {
  vi.stubGlobal(
    'matchMedia',
    (query: string) =>
      ({
        matches: matches && query === MOBILE_QUERY,
        media: query,
        addEventListener: () => {},
        removeEventListener: () => {},
      }) as unknown as MediaQueryList,
  );
}

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem(MODE_STORAGE_KEY, 'live');
  localStorage.setItem(PROJECT_STORAGE_KEY, ALL_PROJECTS);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('quadro 01: lista, franquia e o agente selecionado', () => {
  it('mostra a franquia no cabeçalho e os 4 agentes com número, estado e clientes', async () => {
    open();
    const list = await rows();

    const meter = screen.getByRole('meter');
    expect(meter.getAttribute('aria-valuetext')).toBe('2.130 de 3.000 clientes');
    expect(meter.getAttribute('aria-valuemax')).toBe('3600');
    expect(screen.getByText(/mês de 01\/12 a 31\/12/)).toBeTruthy();

    const items = within(list).getAllByRole('listitem');
    expect(items).toHaveLength(4);
    expect(within(items[0] as HTMLElement).getByText('Recepção')).toBeTruthy();
    expect(within(items[0] as HTMLElement).getByText('1.012')).toBeTruthy();
    expect(within(list).getByText('Rascunho')).toBeTruthy();
    expect(screen.getByText(/4 agentes em 3 números/)).toBeTruthy();
    // Nenhuma faixa abaixo dos 80%.
    expect(screen.queryByText(/80% da franquia/)).toBeNull();
  });

  it('o selecionado mostra instruções, ferramentas e com quem divide o número', async () => {
    open();
    await rows();

    expect(screen.getByRole('heading', { name: 'Recepção' })).toBeTruthy();
    const detail = document.querySelector<HTMLElement>('.detail');
    if (!detail) throw new Error('sem detalhe');
    expect(within(detail).getByText('Base de conhecimento')).toBeTruthy();
    expect(within(detail).getByText('Google Agenda')).toBeTruthy();
    expect(within(detail).getByText('Fora do horário')).toBeTruthy();
    expect(within(detail).getByRole('switch', { name: 'Desligar o agente Recepção' })).toBeTruthy();
  });

  it('o filtro de número deixa só os agentes daquele número', async () => {
    const { user } = open();
    const list = await rows();

    await user.selectOptions(screen.getByLabelText('Número'), 'Agendamentos');
    expect(within(list).getAllByRole('listitem')).toHaveLength(1);
    expect(within(list).getByText('Agendamentos', { selector: '.nm' })).toBeTruthy();
  });

  it('nenhum agente ainda: convite para o primeiro, por modelo', async () => {
    open({ agents: [] });
    expect(await screen.findByText('Nenhum agente ainda', undefined, WAIT)).toBeTruthy();
    for (const link of screen.getAllByRole('link', { name: 'Novo agente' })) {
      expect(link.getAttribute('href')).toBe('/agentes/novo');
    }
  });

  it('o erro de carga diz o que aconteceu e tenta de novo', async () => {
    const api = createFakeAgentes({ agents: fakeAgents() });
    api.failNext(new Error('rede'));
    const router = createMemoryRouter(
      shellRoutes({
        services: { session: createFakeSession(), loadWorkspace: async () => fakeLiveWorkspace },
        pages: { agentes: <Agentes api={api} /> },
      }),
      { initialEntries: ['/agentes'] },
    );
    render(<RouterProvider router={router} />);
    const user = userEvent.setup();

    expect(
      await screen.findByText('Não conseguimos carregar os agentes', undefined, WAIT),
    ).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Tentar de novo' }));
    expect(await rows()).toBeTruthy();
  });
});

describe('franquia de clientes atendidos (D-136): faixas e medidor', () => {
  it('80%: faixa amarela fechável, volta no outro dia', async () => {
    const { user } = open({ summary: fakeSummary('agents_3', 2412) });
    await rows();

    expect(screen.getByText('Seus agentes já atenderam 80% da franquia deste mês')).toBeTruthy();
    expect(screen.getByRole('meter').closest('.meter')?.classList.contains('warn')).toBe(true);
    await user.click(screen.getByRole('button', { name: 'Fechar aviso' }));
    expect(screen.queryByText(/80% da franquia/)).toBeNull();
  });

  it('na folga: faixa fixa com o teto de 120% e "Mudar de plano" leva a Conta e plano', async () => {
    open({ summary: fakeSummary('agents_3', 3264) });
    await rows();

    expect(screen.getByText('Franquia deste mês esgotada.')).toBeTruthy();
    expect(screen.getByText(/3\.264 de 3\.600/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Fechar aviso' })).toBeNull();
    const links = screen.getAllByRole('link', { name: 'Mudar de plano' });
    expect(links[0]?.getAttribute('href')).toBe('/conta');
  });

  it('parado em 120%: faixa vermelha, agentes "Parado" e o aviso no selecionado', async () => {
    open({ summary: fakeSummary('agents_3', 3600) });
    const list = await rows();

    expect(screen.getByRole('alert').textContent).toContain('Os agentes pararam: 3.600');
    expect(screen.getByRole('alert').textContent).toContain('voltam em 01/01');
    expect(within(list).getAllByText('Parado').length).toBeGreaterThan(0);
    expect(screen.getByText('Parado pela franquia.')).toBeTruthy();
  });
});

describe('quadro 09 e guardados: plano sem agente', () => {
  it('plano API sem agentes: oferta com o preço de @zapet/pricing', async () => {
    open({ agents: [], summary: fakeSummary('api', 0) });

    expect(
      await screen.findByText('Um agente de IA para atender o seu WhatsApp', undefined, WAIT),
    ).toBeTruthy();
    expect(screen.getByText(/a partir de R\$ 97\/mês com 1 número/)).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Ver planos Agentes' }).getAttribute('href')).toBe(
      '/conta',
    );
    expect(screen.queryByRole('meter')).toBeNull();
  });

  it('voltou para o plano API: os agentes ficam guardados, sem interruptor', async () => {
    const kept = fakeAgents().map((a) => ({ ...a, status: 'kept' as const }));
    open({ agents: kept, summary: fakeSummary('api', 0) });
    await rows();

    expect(screen.getByText('Seus 4 agentes estão guardados.')).toBeTruthy();
    const sw = screen.getByRole('switch', { name: 'Ligar o agente Recepção' });
    expect(sw.hasAttribute('disabled')).toBe(true);
    expect(screen.getByRole('button', { name: 'Ver configuração' })).toBeTruthy();
  });
});

describe('ligar, desligar e excluir (S2)', () => {
  it('ligar pede confirmação com número, horário e franquia', async () => {
    const { api, user } = open();
    const list = await rows();
    await user.click(within(list).getByText('Cobrança de mensalidade'));

    await user.click(
      screen.getByRole('switch', { name: 'Ligar o agente Cobrança de mensalidade' }),
    );
    const modal = await dialog('Ligar o agente Cobrança de mensalidade?');
    expect(within(modal).getByText('+55 11 95555-4433')).toBeTruthy();
    expect(within(modal).getByText(/2\.130 de 3\.000 usados neste mês/)).toBeTruthy();
    await user.click(within(modal).getByRole('button', { name: 'Ligar agente' }));

    await waitFor(() => expect(agent(api, 'agt_fake_cobranca')?.status).toBe('enabled'));
    expect(toast()?.textContent).toContain('Cobrança de mensalidade ligado');
  });

  it('desligar é na hora, com Desfazer', async () => {
    const { api, user } = open();
    await rows();

    await user.click(screen.getByRole('switch', { name: 'Desligar o agente Recepção' }));
    await waitFor(() => expect(agent(api, 'agt_fake_recepcao')?.status).toBe('disabled'));
    expect(toast()?.textContent).toContain('Recepção desligado');

    await user.click(screen.getByRole('button', { name: 'Desfazer' }));
    await waitFor(() => expect(agent(api, 'agt_fake_recepcao')?.status).toBe('enabled'));
  });

  it('excluir pede o nome; as conversas ficam na Inbox', async () => {
    const { api, user } = open();
    await rows();

    await user.click(screen.getByRole('button', { name: 'Mais ações' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Excluir agente' }));
    const modal = await dialog('Excluir o agente "Recepção"?');
    const confirm = within(modal).getByRole('button', { name: 'Excluir agente' });
    expect(confirm.hasAttribute('disabled')).toBe(true);

    await user.type(within(modal).getByLabelText(/Digite o nome/), 'Recepção');
    await user.click(confirm);
    await waitFor(() => expect(agent(api, 'agt_fake_recepcao')).toBeUndefined());
    expect(toast()?.textContent).toContain('continuam na Inbox');
  });
});

describe('quadro 02: novo agente por modelo', () => {
  it('Agentes 1 vê o degrau no modelo de agendamento; atendimento nasce desligado', async () => {
    const { api, router, user } = open({
      agents: [],
      summary: fakeSummary('agents_1', 0),
      path: '/agentes/novo',
    });

    const scheduling = await screen.findByRole('radio', { name: /Agendamento/ }, WAIT);
    await user.click(scheduling);
    expect(screen.getByText(/Este modelo vem a partir do Agentes 3/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Continuar' }).hasAttribute('disabled')).toBe(true);

    await user.click(screen.getByRole('radio', { name: /Atendimento e dúvidas/ }));
    await user.click(screen.getByRole('button', { name: 'Continuar' }));
    // "Todos os projetos" na casca: o número só aparece depois de escolher o projeto.
    const project = await screen.findByRole('combobox', { name: 'Projeto' }, WAIT);
    expect(screen.queryByRole('radio', { name: /Agendamentos/ })).toBeNull();
    expect(screen.getByRole('button', { name: 'Criar agente' }).hasAttribute('disabled')).toBe(
      true,
    );
    await user.selectOptions(project, 'Pós-consulta');
    await user.click(await screen.findByRole('radio', { name: /Agendamentos/ }, WAIT));
    await user.type(screen.getByLabelText('Nome'), 'Recepção da tarde');
    await user.click(screen.getByRole('button', { name: 'Criar agente' }));

    await waitFor(() => expect(api.agents()).toHaveLength(1));
    const created = api.agents()[0];
    expect(created?.status).toBe('draft');
    expect(created?.name).toBe('Recepção da tarde');
    expect(created?.projectId).toBe('proj_fake_pos');
    expect(created?.tools).toEqual(['knowledge_base', 'handoff']);
    await waitFor(() => expect(router.state.location.pathname).toBe(`/agentes/${created?.id}`));
    expect(toast()?.textContent).toContain('Nasce desligado');
  });

  it('com um projeto escolhido na casca, não pergunta o projeto', async () => {
    localStorage.setItem(PROJECT_STORAGE_KEY, 'proj_fake_agenda');
    const { api, user } = open({ agents: [], path: '/agentes/novo' });

    await user.click(await screen.findByRole('radio', { name: /Atendimento e dúvidas/ }, WAIT));
    await user.click(screen.getByRole('button', { name: 'Continuar' }));
    await user.click(await screen.findByRole('radio', { name: /Agendamentos/ }, WAIT));
    expect(screen.queryByRole('combobox', { name: 'Projeto' })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Criar agente' }));

    await waitFor(() => expect(api.agents()).toHaveLength(1));
    expect(api.agents()[0]?.projectId).toBe('proj_fake_agenda');
  });
});

describe('quadros 03 a 06: página do agente', () => {
  it('edita as instruções e salva só o que mudou', async () => {
    const { api, user } = open({ path: '/agentes/agt_fake_agenda' });

    const text = await screen.findByRole('textbox', { name: 'Instruções' }, WAIT);
    expect(screen.getByText('Tudo salvo. Vale para as próximas mensagens.')).toBeTruthy();
    await user.clear(text);
    await user.paste('Marque consultas de segunda a sexta.');
    expect(screen.getByText('Mudanças não salvas.')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Salvar' }));

    await waitFor(() =>
      expect(agent(api, 'agt_fake_agenda')?.instructions).toBe(
        'Marque consultas de segunda a sexta.',
      ),
    );
    expect(toast()?.textContent).toContain('Vale a partir da próxima mensagem');
  });

  it('ferramentas: o degrau aparece no que o plano não libera', async () => {
    const { user } = open({
      path: '/agentes/agt_fake_agenda',
      summary: fakeSummary('agents_1', 0),
    });

    await user.click(await screen.findByRole('tab', { name: 'Ferramentas' }, WAIT));
    expect(screen.getByRole('switch', { name: 'Passar para uma pessoa' })).toBeTruthy();
    expect(screen.getAllByText('Agentes 3').length).toBeGreaterThan(0);
    expect(screen.getByText('Sempre')).toBeTruthy();
  });

  it('número e horário: troca para seg a sex e salva o horário', async () => {
    const { api, user } = open({ path: '/agentes/agt_fake_agenda' });

    await user.click(await screen.findByRole('tab', { name: 'Número e horário' }, WAIT));
    await user.click(screen.getByRole('radio', { name: 'Em horários' }));
    await user.click(screen.getByRole('button', { name: 'Salvar' }));

    await waitFor(() =>
      expect(agent(api, 'agt_fake_agenda')?.schedule).toEqual({
        timezone: 'America/Sao_Paulo',
        windows: [{ days: ['mon', 'tue', 'wed', 'thu', 'fri'], start: '08:00', end: '18:00' }],
      }),
    );
  });

  it('o 402 do servidor mostra o degrau e o caminho para mudar de plano', async () => {
    const { api, user } = open({ path: '/agentes/agt_fake_agenda' });
    const text = await screen.findByRole('textbox', { name: 'Instruções' }, WAIT);
    await user.click(text);
    await user.paste(' Mais.');
    const { AgentesRequestError } = await import('./http');
    api.failNext(
      new AgentesRequestError(402, {
        code: 'plan_upgrade_required',
        detail: 'O seu plano não libera isso.',
        hint: 'Vem a partir do Agentes 3.',
      }),
    );
    await user.click(screen.getByRole('button', { name: 'Salvar' }));

    const alert = await screen.findByRole('alert', undefined, WAIT);
    expect(alert.textContent).toContain('Agentes 3');
    expect(within(alert).getByRole('link', { name: 'Mudar de plano' })).toBeTruthy();
  });
});

describe('quadro 10: celular (390 px)', () => {
  it('franquia, agentes com interruptor e "abra no computador"', async () => {
    mobile(true);
    const { api, user } = open({ summary: fakeSummary('agents_3', 2412) });

    expect(
      await screen.findByText('Para editar e testar, abra no computador.', undefined, WAIT),
    ).toBeTruthy();
    expect(screen.getByRole('meter')).toBeTruthy();
    expect(screen.getByText('Rascunho · teste no computador')).toBeTruthy();

    await user.click(screen.getByRole('switch', { name: 'Desligar o agente Recepção' }));
    const ask = await screen.findByRole('alertdialog', undefined, WAIT);
    expect(ask.textContent).toContain('Desligar o agente Recepção?');
    await user.click(within(ask).getByRole('button', { name: 'Desligar agora' }));
    await waitFor(() => expect(agent(api, 'agt_fake_recepcao')?.status).toBe('disabled'));
  });
});
