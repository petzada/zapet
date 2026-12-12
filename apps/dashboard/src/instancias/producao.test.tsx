// "Pronto quando" da F3-20: os quadros de produção de design/telas/instancias.html, com o servidor
// falso (`testing/fakes.ts`) no lugar das rotas `/dashboard/instances` e `/dashboard/connect-links`.
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ALL_PROJECTS, MODE_STORAGE_KEY, PROJECT_STORAGE_KEY, shellRoutes } from '../shell';
import { createFakeSession, fakeLiveWorkspace } from '../shell/testing/fakes';
import type { PanelInstance, PlanSummary } from './api';
import { hour } from './format';
import { Instancias } from './Instancias';
import {
  createFakeInstancias,
  FAKE_PROJECT_ID,
  type FakeInstancias,
  type FakeInstanciasOptions,
  fakeDeleted,
  fakeLiveInstances,
  fakeLiveSummary,
} from './testing/fakes';

const NOW = new Date('2026-12-12T17:31:00.000Z');
const OFF = 'Clínica Sorriso Odontologia';
const WAIT = { timeout: 5000 };

function open(options: FakeInstanciasOptions & { workspace?: typeof fakeLiveWorkspace } = {}) {
  const { workspace = fakeLiveWorkspace, ...fakeOptions } = options;
  const api: FakeInstancias = createFakeInstancias({
    now: () => NOW,
    instances: fakeLiveInstances(NOW),
    summary: fakeLiveSummary,
    deleted: fakeDeleted(NOW),
    ...fakeOptions,
  });
  const router = createMemoryRouter(
    shellRoutes({
      services: { session: createFakeSession(), loadWorkspace: async () => workspace },
      pages: {
        instancias: <Instancias api={api} now={() => NOW} qrRefreshSeconds={1} />,
      },
    }),
    { initialEntries: ['/instancias'] },
  );
  const view = render(<RouterProvider router={router} />);
  return { api, router, view, user: userEvent.setup() };
}

const list = () => screen.findByRole('region', { name: 'Instâncias de produção' }, WAIT);
const detail = (name: string) => screen.findByRole('region', { name: `Instância ${name}` }, WAIT);
const dialog = (name: string | RegExp) => screen.findByRole('dialog', { name }, WAIT);
const toast = () => document.querySelector<HTMLElement>('.instancias .toast');

/** Plano com vagas livres (API, 3 números) e uma instância já conectada. */
const roomy: PlanSummary = {
  tenantStatus: 'active',
  suspensionReason: null,
  plan: { id: 'api', name: 'API', included: 3, extras: 0, extrasLimit: 5, retentionDays: 7 },
  liveInstances: 1,
  next: 'included',
};

const one = (over: Partial<PanelInstance> = {}): PanelInstance => ({
  id: 'inst_Lc4n7R',
  projectId: FAKE_PROJECT_ID,
  name: 'Meu WhatsApp',
  mode: 'live',
  phone: null,
  status: 'created',
  createdAt: NOW.toISOString(),
  downSince: null,
  ...over,
});

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem(MODE_STORAGE_KEY, 'live');
  localStorage.setItem(PROJECT_STORAGE_KEY, ALL_PROJECTS);
});
afterEach(cleanup);

describe('quadro 01: lista, franquia e a desconectada', () => {
  it('mostra a franquia do plano e as 12 instâncias com projeto e estado', async () => {
    open();
    const card = await list();

    expect(screen.getByText('12 de 12 · Agentes 10 + 2 extras')).toBeTruthy();
    expect(card.querySelectorAll('.inst')).toHaveLength(12);
    expect(within(card).getAllByText('Conectada')).toHaveLength(10);
    expect(within(card).getByText('Desconectada')).toBeTruthy();
    expect(within(card).getByText('Aguardando QR')).toBeTruthy();
    expect(
      within(card).getByText(`Caiu às ${hour(new Date(NOW.getTime() - 3_600_000).toISOString())}`),
    ).toBeTruthy();
    expect(within(card).getByText('Excluídas recentemente (2)')).toBeTruthy();
    // D-141: nada de envio pelo MCP com teto diário; D-140: nada de "90 dias" fixo.
    expect(document.body.textContent).not.toMatch(/50 por dia|MCP|90 dias/);
  });

  it('a desconectada diz o que fazer; reconectar abre o QR e conecta', async () => {
    const { api, user } = open();
    const card = await list();
    await user.click(within(card).getByRole('button', { name: new RegExp(OFF) }));

    const panel = await detail(OFF);
    const notice = within(panel).getByRole('alert');
    expect(notice.textContent).toContain('O WhatsApp encerrou a sessão deste número às');
    expect(notice.textContent).toContain('envios para esta instância voltam com erro 409');
    expect(within(notice).getByRole('button', { name: 'Conectar outro número' })).toBeTruthy();

    await user.click(within(notice).getByRole('button', { name: 'Reconectar este número' }));
    expect(
      await within(panel).findByRole('img', { name: 'QR para conectar o WhatsApp' }, WAIT),
    ).toBeTruthy();
    expect(within(panel).getByText(/novo código em/)).toBeTruthy();
    expect(api.calls.connect).toBe(1);

    api.scan('inst_Cs9mQ2', '+55 11 97777-1020');
    await waitFor(() => expect(toast()?.textContent).toContain('Número conectado'), WAIT);
    expect(within(panel).getByText('Conectada')).toBeTruthy();
  });

  it('"Só com problema" deixa a desconectada e a que espera o QR', async () => {
    const { user } = open();
    const card = await list();
    await user.click(within(card).getByRole('switch', { name: 'Só com problema' }));
    expect(card.querySelectorAll('.inst')).toHaveLength(2);
  });
});

describe('quadro 02: primeira vez em produção', () => {
  it('com uma instância só, a conexão ocupa o painel, sem lista', async () => {
    open({ instances: [one()], summary: { ...roomy, liveInstances: 1 }, deleted: [] });

    const panel = await detail('Meu WhatsApp');
    expect(screen.queryByRole('region', { name: 'Instâncias de produção' })).toBeNull();
    expect(
      screen.getByText(
        'Falta só conectar o número. Depois disso, seu app já envia por esta instância.',
      ),
    ).toBeTruthy();
    expect(
      await within(panel).findByRole('img', { name: 'QR para conectar o WhatsApp' }, WAIT),
    ).toBeTruthy();
    expect(within(panel).getByText(/Aparelhos conectados/)).toBeTruthy();
    expect(within(panel).getByRole('button', { name: 'Mande um link de conexão' })).toBeTruthy();
    expect(within(panel).getByText('Aguardando QR')).toBeTruthy();
  });

  it('manda o link de conexão e mostra a URL uma vez', async () => {
    const { api, user } = open({ instances: [one()], summary: roomy, deleted: [] });
    const panel = await detail('Meu WhatsApp');
    await user.click(
      await within(panel).findByRole('button', { name: 'Mande um link de conexão' }, WAIT),
    );

    const modal = await dialog('Mandar link de conexão');
    await user.click(within(modal).getByRole('button', { name: 'Gerar link' }));
    expect(await within(modal).findByText('https://conectar.zapet.dev/fake1')).toBeTruthy();
    expect(
      within(modal).getByText('Este endereço só aparece agora. Gerar outro cancela este.'),
    ).toBeTruthy();
    expect(api.calls.createLink).toBe(1);
  });

  it('com o link valendo, espera o cliente e o QR fica atrás de "Mostrar QR aqui"', async () => {
    const { user } = open({
      instances: [one({ name: 'Recepção Unidade Moema' })],
      summary: roomy,
      deleted: [],
      links: {
        inst_Lc4n7R: {
          id: 'clink_1',
          status: 'pending',
          createdAt: new Date(NOW.getTime() - 3_600_000).toISOString(),
          expiresAt: new Date(NOW.getTime() + 20 * 3_600_000).toISOString(),
          openedAt: null,
          url: null,
        },
      },
    });
    const panel = await detail('Recepção Unidade Moema');
    expect(await within(panel).findByText('Link ainda não aberto', {}, WAIT)).toBeTruthy();
    expect(within(panel).getByText(/^Link enviado às .* · vale até/)).toBeTruthy();
    expect(within(panel).queryByRole('img', { name: 'QR para conectar o WhatsApp' })).toBeNull();

    await user.click(within(panel).getByRole('button', { name: 'Mostrar QR aqui' }));
    expect(
      await within(panel).findByRole('img', { name: 'QR para conectar o WhatsApp' }, WAIT),
    ).toBeTruthy();
  });
});

describe('quadro 04: conta suspensa', () => {
  it('faixa no topo, criar travado e as instâncias desligadas', async () => {
    open({
      summary: { ...fakeLiveSummary, tenantStatus: 'suspended', suspensionReason: 'payment' },
    });
    const card = await list();

    const banner = screen.getAllByRole('alert')[0] as HTMLElement;
    expect(banner.textContent).toContain('Seus números foram desligados por falta de pagamento.');
    expect(within(banner).getByRole('link', { name: 'Pagar a fatura' }).getAttribute('href')).toBe(
      '/conta',
    );
    expect(screen.getByRole('button', { name: 'Nova instância' })).toHaveProperty('disabled', true);
    expect(within(card).getAllByText('Desligada')).toHaveLength(12);
    const panel = await detail('Atendimento Loja Centro');
    expect(within(panel).getByText(/Desligada por falta de pagamento\./)).toBeTruthy();
    expect(within(panel).queryByRole('button', { name: 'Renomear' })).toBeNull();
  });

  it('pausa do kill-switch: fala em segurança e manda ao suporte, sem citar pagamento', async () => {
    open({
      summary: { ...fakeLiveSummary, tenantStatus: 'suspended', suspensionReason: 'abuse' },
    });
    const card = await list();

    const banner = screen.getAllByRole('alert')[0] as HTMLElement;
    expect(banner.textContent).toContain('Pausamos o envio por segurança. Fale com o suporte.');
    expect(banner.textContent).not.toContain('pagamento');
    expect(
      within(banner).getByRole('link', { name: 'Falar com o suporte' }).getAttribute('href'),
    ).toBe('/ajuda');
    expect(screen.getByRole('button', { name: 'Nova instância' })).toHaveProperty('disabled', true);
    expect(within(card).queryByText(/falta de pagamento/)).toBeNull();
    const panel = await detail('Atendimento Loja Centro');
    expect(within(panel).getByText(/Pausamos o envio por segurança\./)).toBeTruthy();
    expect(within(panel).queryByText(/pagamento/)).toBeNull();
  });
});

describe('quadro 05: carregando', () => {
  it('mostra os esqueletos até a lista chegar', async () => {
    const { api } = open({ holdList: true });
    expect(
      await screen.findByRole('region', { name: 'Carregando as instâncias' }, WAIT),
    ).toBeTruthy();
    api.release();
    expect(await list()).toBeTruthy();
  });
});

describe('nova instância (folha S2)', () => {
  it('com vaga: só nome e projeto; cria e abre a conexão', async () => {
    const { api, user } = open({
      instances: [
        one({ status: 'connected', phone: '+55 11 98765-4321', name: 'Loja' }),
        one({ id: 'inst_b', name: 'Outra', status: 'connected', phone: '+55 11 91234-5678' }),
      ],
      summary: { ...roomy, liveInstances: 2 },
      deleted: [],
    });
    await list();
    await user.click(screen.getByRole('button', { name: 'Nova instância' }));
    const modal = await dialog('Nova instância');
    await user.type(within(modal).getByLabelText('Nome'), 'Atendimento Unidade Pinheiros');
    await user.click(within(modal).getByRole('button', { name: 'Criar e conectar' }));

    const panel = await detail('Atendimento Unidade Pinheiros');
    expect(
      await within(panel).findByRole('img', { name: 'QR para conectar o WhatsApp' }, WAIT),
    ).toBeTruthy();
    expect(toast()?.textContent).toContain('Instância criada');
    expect(api.instances().filter((item) => item.mode === 'live')).toHaveLength(3);
  });

  it('acima da franquia: mostra o extra pelo unitário do plano e leva ao plano, sem cobrar', async () => {
    const { api, user } = open();
    await list();
    await user.click(screen.getByRole('button', { name: 'Nova instância' }));

    const modal = await dialog('Criar a 13ª instância?');
    expect(modal.textContent).toContain(
      'Seu plano Agentes 10 inclui 10. Esta será a 3ª extra (de até 5).',
    );
    // D-134: o extra custa o unitário do Agentes 10 (R$ 497 / 10); a mensalidade soma o add-on de 30 dias.
    expect(within(modal).getByText(/^\+ R\$\s49,70\/mês$/)).toBeTruthy();
    expect(within(modal).getByText(/^R\$\s656(,00)?$/)).toBeTruthy();
    expect(modal.textContent).toContain(
      'O pagamento do extra pelo painel ainda não está disponível.',
    );
    expect(within(modal).queryByRole('button', { name: /Pagar/ })).toBeNull();
    expect(within(modal).getByRole('link', { name: 'Ver o plano' }).getAttribute('href')).toBe(
      '/conta',
    );
    expect(api.calls.create).toBe(0);
  });

  it('no teto de extras, diz para falar com o suporte', async () => {
    const { user } = open({
      summary: {
        ...fakeLiveSummary,
        plan: { ...(fakeLiveSummary.plan as NonNullable<PlanSummary['plan']>), extras: 5 },
        next: 'extras_limit_reached',
      },
    });
    await list();
    await user.click(screen.getByRole('button', { name: 'Nova instância' }));
    const modal = await dialog(/Criar a \d+ª instância\?/);
    expect(modal.textContent).toContain('chegou ao teto de 5 extras sem análise');
  });
});

describe('desconectar e excluir (folha S2)', () => {
  it('desconectar tira o número e mantém a vaga', async () => {
    const { user } = open();
    const panel = await detail('Atendimento Loja Centro');
    await user.click(within(panel).getByRole('button', { name: 'Mais ações' }));
    await user.click(screen.getByRole('menuitem', { name: 'Desconectar número' }));

    const modal = await dialog('Desconectar o número?');
    expect(modal.textContent).toContain('+55 11 98765-4321');
    expect(modal.textContent).toContain('A vaga, as conversas e as configurações continuam');
    await user.click(within(modal).getByRole('button', { name: 'Desconectar' }));

    await waitFor(() => expect(toast()?.textContent).toContain('Número desconectado'));
    expect(within(panel).getByText('Desconectada')).toBeTruthy();
  });

  it('excluir pede o nome, vai para Excluídas recentemente e dá para desfazer', async () => {
    const { api, user } = open({ summary: { ...fakeLiveSummary } });
    const panel = await detail('Atendimento Loja Centro');
    await user.click(within(panel).getByRole('button', { name: 'Mais ações' }));
    await user.click(screen.getByRole('menuitem', { name: 'Excluir instância' }));

    const modal = await dialog('Excluir "Atendimento Loja Centro"?');
    expect(modal.textContent).toContain('O número é desconectado agora e a vaga fica livre.');
    expect(modal.textContent).toContain(
      'Até lá, dá para restaurar em Instâncias › Excluídas recentemente.',
    );
    const confirm = within(modal).getByRole('button', { name: 'Excluir instância' });
    expect(confirm.className).toContain(' d');
    await user.type(within(modal).getByRole('textbox'), 'Atendimento Loja Centro');
    await user.click(confirm);

    await waitFor(() =>
      expect(toast()?.textContent).toContain('"Atendimento Loja Centro" excluída'),
    );
    expect(screen.getByText('Excluídas recentemente (3)')).toBeTruthy();
    await user.click(within(toast() as HTMLElement).getByRole('button', { name: 'Desfazer' }));
    await waitFor(() => expect(toast()?.textContent).toContain('Instância restaurada'));
    expect(api.calls.restore).toBe(1);
  });
});

describe('quadro 08: excluídas recentemente', () => {
  it('mostra o prazo de cada uma e, sem vaga, leva ao plano em vez de restaurar', async () => {
    const { user } = open();
    const card = await list();
    await user.click(within(card).getByRole('button', { name: 'Excluídas recentemente (2)' }));

    const deleted = await screen.findByRole('region', { name: 'Excluídas recentemente' });
    expect(within(deleted).getByText('apaga em 6 dias')).toBeTruthy();
    const last = within(deleted).getByText(/^apaga hoje às/);
    expect(last.className).toContain('last');
    const panel = await screen.findByRole('region', { name: /Instância excluída/ });
    expect(
      within(panel).getByText('Volta com o mesmo ID, as conversas e as configurações'),
    ).toBeTruthy();
    expect(within(panel).getByText(/Sem vaga livre: vira extra/)).toBeTruthy();
    expect(within(panel).getByRole('link', { name: 'Ver o plano' })).toBeTruthy();

    await user.click(within(deleted).getByRole('button', { name: 'Instâncias' }));
    expect(await list()).toBeTruthy();
  });

  it('com vaga livre, restaura e volta para a lista, desconectada', async () => {
    const { user } = open({
      summary: { ...fakeLiveSummary, liveInstances: 11, next: 'included' },
      instances: fakeLiveInstances(NOW).slice(1),
    });
    const card = await list();
    await user.click(within(card).getByRole('button', { name: 'Excluídas recentemente (2)' }));
    const panel = await screen.findByRole('region', { name: /Instância excluída/ });
    expect(within(panel).getByText('Usa 1 das suas 1 vaga livre.')).toBeTruthy();
    await user.click(within(panel).getByRole('button', { name: 'Restaurar' }));

    await waitFor(() => expect(toast()?.textContent).toContain('Instância restaurada'));
    expect(await detail('Bot de Teste do Agente de IA (antigo)')).toBeTruthy();
  });

  it('nada excluído: vazio com volta para Instâncias', async () => {
    const { user } = open({ deleted: [] });
    const card = await list();
    await user.click(within(card).getByRole('button', { name: 'Excluídas recentemente (0)' }));
    expect(await screen.findByText('Nada excluído nos últimos 7 dias')).toBeTruthy();
  });
});

describe('quadros 06 e 07: configurações de produção', () => {
  it('Inbox com o prazo da conta, desconectar e excluir com os 7 dias; sem MCP', async () => {
    const { user } = open();
    const panel = await detail('Atendimento Loja Centro');
    await user.click(within(panel).getByRole('tab', { name: 'Configurações' }));

    expect(
      await within(panel).findByText(
        'Texto e mídia por 30 dias, para ler na Inbox e pela API. O prazo é o mesmo para todos os números da conta.',
      ),
    ).toBeTruthy();
    expect(within(panel).getByText('Desconectar o número')).toBeTruthy();
    expect(within(panel).getByText('Libera a vaga. Dá para restaurar por 7 dias.')).toBeTruthy();
    expect(within(panel).queryByText(/MCP/)).toBeNull();
    expect(within(panel).getAllByRole('switch')).toHaveLength(1);
  });

  it('guardar por mais tempo: 7, 30 e 90 dias com o preço do plano, e segue para Conta e plano', async () => {
    const { router, user } = open();
    const panel = await detail('Atendimento Loja Centro');
    await user.click(within(panel).getByRole('tab', { name: 'Configurações' }));
    await user.click(await within(panel).findByRole('button', { name: 'Guardar por mais tempo' }));

    const modal = await dialog('Guardar conversas por mais tempo?');
    const options = within(modal).getAllByRole('radio');
    expect(options).toHaveLength(3);
    expect(within(modal).getByText('Seu histórico atual')).toBeTruthy();
    expect(within(modal).getByText('R$ 9,90')).toBeTruthy();
    expect(within(modal).getByText('R$ 19,90')).toBeTruthy();
    // Abre já no próximo degrau (90 dias, quem tem 30).
    expect((options[2] as HTMLInputElement).checked).toBe(true);

    await user.click(within(modal).getByRole('button', { name: 'Continuar em Conta e plano' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/conta'));
  });
});
