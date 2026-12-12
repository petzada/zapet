import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { saveAnswers, type ToolId } from '../auth';
import { shellRoutes } from '../shell';
import { createFakeSession, fakeSandboxWorkspace } from '../shell/testing/fakes';
import { instanceNameProblem, toolContent, webhookUrlProblem } from './content';
import { elapsed, when } from './format';
import { InicioRequestError } from './http';
import { COMPLETE_STORAGE_KEY, Inicio, SKIPPED_STORAGE_KEY } from './Inicio';
import {
  createFakeInicio,
  FAKE_LIVE_INSTANCE_ID,
  FAKE_LIVE_KEY,
  FAKE_LIVE_WEBHOOK_SECRET,
  FAKE_WEBHOOK_URL,
  type FakeInicio,
  type FakeInicioOptions,
  fakeInstance,
  fakeReadyForProduction,
  fakeTwoOfFive,
} from './testing/fakes';

const NOW = new Date('2026-12-10T14:31:00.000Z');
const now = () => NOW;
const API = 'https://api.exemplo.test';
const WEBHOOK = 'https://xkqzbn.supabase.co/functions/v1/zapet-webhook';
const SECRET = 'whsec_teste0123456789abcdefghij';

/** Erro como a API responde (problem+json). */
const apiError = (status: number, detail: string, hint?: string) =>
  new InicioRequestError(status, { code: 'validation_failed', detail, ...(hint && { hint }) });

function open(
  options: FakeInicioOptions & { tool?: ToolId; celebrationMs?: number; toastMs?: number } = {},
) {
  const { tool, celebrationMs, toastMs, ...fakeOptions } = options;
  if (tool) saveAnswers({ building: 'crm', tool });
  const api: FakeInicio = createFakeInicio({ now, ...fakeOptions });
  const router = createMemoryRouter(
    shellRoutes({
      services: { session: createFakeSession(), loadWorkspace: async () => fakeSandboxWorkspace },
      pages: {
        inicio: (
          <Inicio
            api={api}
            apiOrigin={API}
            now={now}
            {...(celebrationMs !== undefined && { celebrationMs })}
            {...(toastMs !== undefined && { toastMs })}
          />
        ),
      },
    }),
    { initialEntries: ['/'] },
  );
  const view = render(<RouterProvider router={router} />);
  return { api, router, view, user: userEvent.setup() };
}

const checklist = () => screen.findByRole('region', { name: 'Primeiros passos' });
const progress = () => screen.getByRole('progressbar', { name: 'Passos concluídos' });
const stepNames = (card: HTMLElement) =>
  within(card)
    .getAllByRole('listitem')
    .map((item) => item.querySelector('.tx b')?.textContent);

/** O cabeçalho em celebração (quadro 03). */
const partyHead = () =>
  waitFor(() => {
    const head = document.querySelector<HTMLElement>('.head.party');
    if (!head) throw new Error('O cabeçalho ainda não está em celebração.');
    return head;
  });

beforeEach(() => localStorage.clear());
afterEach(cleanup);

describe('primeira vez (inicio.html, quadro 02)', () => {
  it('cumprimenta pelo nome e mostra os 5 passos, com o 1º aberto', async () => {
    open();
    const card = await checklist();

    expect(
      screen.getByRole('heading', { name: 'Oi, Rafaela! Vamos colocar seu WhatsApp no ar' }),
    ).toBeTruthy();
    expect(
      screen.getByText(
        'São 5 passos. A maioria das pessoas manda a 1ª mensagem em menos de 5 minutos.',
      ),
    ).toBeTruthy();
    expect(within(card).getByText('0 de 5')).toBeTruthy();
    expect(progress().getAttribute('aria-valuenow')).toBe('0');
    expect(stepNames(card)).toEqual([
      'Criar instância de teste',
      'Enviar a 1ª mensagem',
      'Receber o 1º webhook',
      'Conectar seu número real',
      'Levar seu app para produção',
    ]);
    const current = within(card).getByRole('listitem', { current: 'step' });
    expect(current.textContent).toContain('Criar instância de teste');
    expect(within(current).getByLabelText('Nome da instância')).toBeTruthy();
    expect(within(card).getByText('Com o prompt pronto para Lovable')).toBeTruthy();
  });

  it('mostra as instâncias de teste vazias e as outras portas (D-03)', async () => {
    open();
    await checklist();

    const instances = screen.getByRole('region', { name: 'Instâncias de teste' });
    expect(within(instances).getByText('0 de 5')).toBeTruthy();
    expect(
      within(instances).getByText('Nenhuma ainda. A primeira aparece aqui assim que você criar.'),
    ).toBeTruthy();

    const doors = screen.getByRole('region', { name: 'Outros jeitos de fazer' });
    expect(
      within(doors)
        .getByRole('link', { name: /Playground/ })
        .getAttribute('href'),
    ).toBe('/playground');
    expect(
      within(doors)
        .getByRole('link', { name: /MCP no Claude ou Cursor/ })
        .getAttribute('href'),
    ).toBe('/keys');
    const guide = within(doors).getByRole('link', { name: /Guia para Lovable/ });
    expect(guide.getAttribute('href')).toBe('https://docs.example.test');
    expect(guide.getAttribute('target')).toBe('_blank');
  });

  it('o passo 4 fica liberado desde o começo', async () => {
    open();
    const card = await checklist();
    const connect = within(card).getByRole('link', { name: 'Conectar' });
    expect(connect.getAttribute('href')).toBe('/instancias');
  });
});

describe('passo 1: criar instância de teste', () => {
  it('cria, conclui o passo e abre o 2º com o id da instância no prompt', async () => {
    const { api, user } = open();
    const card = await checklist();

    await user.type(within(card).getByLabelText('Nome da instância'), '  Atendimento   da loja ');
    await user.click(within(card).getByRole('button', { name: 'Criar instância' }));

    await within(card).findByText('1 de 5');
    expect(api.calls.createInstance).toBe(1);
    expect(api.snapshot().instances[0]?.name).toBe('Atendimento da loja');
    expect(progress().getAttribute('aria-valuenow')).toBe('1');
    expect(screen.getByText('Faltam 4 passos para seu app conversar no WhatsApp.')).toBeTruthy();

    const instances = screen.getByRole('region', { name: 'Instâncias de teste' });
    expect(within(instances).getByText('Atendimento da loja')).toBeTruthy();
    expect(within(instances).getByText('Conectada')).toBeTruthy();
    expect(within(instances).getByText('+55 11 90000-0001')).toBeTruthy();

    const current = within(card).getByRole('listitem', { current: 'step' });
    expect(current.textContent).toContain('Enviar a 1ª mensagem');
    expect(within(current).getByRole('tabpanel').textContent).toContain(
      '/v1/instances/inst_fake0001/messages',
    );
    expect(
      within(current).getByText('Esperando a 1ª mensagem de Atendimento da loja'),
    ).toBeTruthy();
  });

  it('pede o nome antes de chamar a API', async () => {
    const { api, user } = open();
    const card = await checklist();

    await user.click(within(card).getByRole('button', { name: 'Criar instância' }));

    expect(within(card).getByRole('alert').textContent).toContain('Dê um nome para a instância');
    expect(api.calls.createInstance).toBe(0);
  });

  it('diz quando a criação falha e deixa tentar de novo', async () => {
    const { user } = open({ failCreate: true });
    const card = await checklist();

    await user.type(within(card).getByLabelText('Nome da instância'), 'Loja');
    await user.click(within(card).getByRole('button', { name: 'Criar instância' }));

    expect((await within(card).findByRole('alert')).textContent).toBe(
      'Não conseguimos criar a instância. Tente de novo.',
    );
    expect(within(card).getByText('0 de 5')).toBeTruthy();
  });

  it('quando a API explica a falha, a tela mostra o próximo passo dela', async () => {
    const { user } = open({
      failCreate: apiError(
        409,
        'O projeto já tem 5 instâncias de teste.',
        'Apague uma instância de teste em Instâncias e crie de novo.',
      ),
    });
    const card = await checklist();

    await user.type(within(card).getByLabelText('Nome da instância'), 'Loja');
    await user.click(within(card).getByRole('button', { name: 'Criar instância' }));

    expect((await within(card).findByRole('alert')).textContent).toBe(
      'Apague uma instância de teste em Instâncias e crie de novo.',
    );
  });
});

describe('personalização pela ferramenta (D-32)', () => {
  const afterInstance = { snapshot: { ...fakeTwoOfFive(NOW), steps: fakeTwoOfFive(NOW).steps } };

  it('Lovable: prompt com Supabase Edge Function, e abas de código', async () => {
    const { user } = open({ ...afterInstance, tool: 'lovable' });
    const card = await checklist();

    const tabs = within(card).getAllByRole('tab');
    expect(tabs.map((tab) => tab.textContent)).toEqual(['Prompt p/ Lovable', 'JavaScript']);
    expect(tabs[0]?.getAttribute('aria-selected')).toBe('true');
    const panel = within(card).getByRole('tabpanel');
    expect(panel.textContent).toContain(
      'Supabase Edge Function "zapet-webhook", verify_jwt = false',
    );
    expect(panel.textContent).toContain('Docs: https://docs.example.test/llms.txt');
    expect(
      within(card).getByText(
        'É o endereço do seu app que recebe as mensagens. Cole o prompt no Lovable e ele cria.',
      ),
    ).toBeTruthy();

    await user.click(within(card).getByRole('tab', { name: 'JavaScript' }));
    expect(within(card).getByRole('tabpanel').textContent).toContain('zapet.webhooks.verify(req)');
  });

  it('Cursor: prompt de rota no servidor', async () => {
    open({ ...afterInstance, tool: 'cursor' });
    const card = await checklist();

    expect(within(card).getByRole('tab', { name: 'Prompt p/ Cursor' })).toBeTruthy();
    expect(within(card).getByRole('tabpanel').textContent).toContain(
      'A public server-side POST route',
    );
    expect(screen.getByRole('link', { name: /Guia para Cursor/ })).toBeTruthy();
  });

  it('cada ferramenta tem o conteúdo do envio com o id da instância', () => {
    const lovable = toolContent('lovable', API).sendSnippets('inst_abc');
    expect(lovable.map((snippet) => snippet.label)).toEqual([
      'Prompt p/ Lovable',
      'JavaScript',
      'curl',
    ]);
    expect(lovable[0]?.text).toContain('Supabase Edge Function "zapet-send"');
    expect(lovable[0]?.text).toContain('ZAPET_INSTANCE_ID (inst_abc)');
    expect(lovable[0]?.text).toContain('pt-BR');

    expect(toolContent('claude_code', API).sendSnippets('inst_abc')[0]?.text).toContain(
      'server-side route',
    );
    expect(toolContent('bolt', API).sendHint).toBe('Com o prompt pronto para Bolt');

    const n8n = toolContent('n8n', API);
    expect(n8n.sendSnippets('inst_abc').map((snippet) => snippet.label)).toEqual([
      'Passo a passo p/ n8n',
      'curl',
    ]);
    expect(n8n.sendSnippets('inst_abc')[0]?.text).toContain(
      'URL: https://api.exemplo.test/v1/instances/inst_abc/messages',
    );

    const own = toolContent('own_code', API);
    expect(own.sendSnippets('inst_abc').map((snippet) => snippet.label)).toEqual([
      'JavaScript',
      'curl',
    ]);
    expect(own.sendHint).toBe('Com o código pronto para copiar');
    expect(own.guideTitle).toBe('Guia de início rápido');
  });

  it('a origem da API vem da configuração, sem domínio fixo nem barra dobrada', () => {
    const curl = (origin: string) =>
      toolContent('own_code', origin)
        .sendSnippets('inst_abc')
        .find((snippet) => snippet.id === 'curl')?.text;
    expect(curl('https://api.exemplo.test/')).toContain(
      'curl https://api.exemplo.test/v1/instances/inst_abc/messages',
    );
    for (const tool of ['lovable', 'cursor', 'bolt', 'claude_code', 'n8n', 'own_code'] as const) {
      const content = toolContent(tool, 'https://outra.origem.test');
      for (const snippet of content.sendSnippets('inst_abc')) {
        expect(snippet.text).not.toContain('zapet.dev');
      }
    }
  });

  it('nenhum trecho traz uma key de verdade', () => {
    for (const tool of ['lovable', 'cursor', 'bolt', 'claude_code', 'n8n', 'own_code'] as const) {
      const content = toolContent(tool, API);
      const all = [
        ...content.sendSnippets('inst_abc'),
        ...content.webhookSnippets(),
        ...content.productionSnippets({ instanceId: 'inst_abc', webhook: true }),
      ];
      for (const snippet of all) expect(snippet.text).not.toMatch(/zp_(test|live)_[A-Za-z0-9]/);
    }
  });

  it('copia o prompt da aba aberta', async () => {
    const { user } = open({ ...afterInstance, tool: 'lovable' });
    const card = await checklist();

    await user.click(within(card).getByRole('button', { name: 'Copiar prompt' }));

    expect(await within(card).findByRole('button', { name: 'Copiado' })).toBeTruthy();
    expect(await navigator.clipboard.readText()).toContain(
      'Add a Zapet (WhatsApp API) webhook to this app:',
    );
  });
});

describe('2 de 5 (inicio.html, quadro 01)', () => {
  it('mostra os passos feitos com o tempo e o 3º aberto', async () => {
    open({ snapshot: fakeTwoOfFive(NOW) });
    const card = await checklist();

    expect(screen.getByRole('heading', { name: 'Vamos colocar seu WhatsApp no ar' })).toBeTruthy();
    expect(screen.getByText('Faltam 3 passos para seu app conversar no WhatsApp.')).toBeTruthy();
    expect(within(card).getByText('2 de 5')).toBeTruthy();
    expect(within(card).getByText('há 3 min')).toBeTruthy();
    expect(within(card).getByText('há 1 min')).toBeTruthy();
    expect(within(card).getAllByRole('img', { name: 'Concluído' })).toHaveLength(2);
    const current = within(card).getByRole('listitem', { current: 'step' });
    expect(current.textContent).toContain('Receber o 1º webhook');
    expect(within(current).getByLabelText('URL do webhook no seu app')).toBeTruthy();

    const instances = screen.getByRole('region', { name: 'Instâncias de teste' });
    expect(within(instances).getByText('1 de 5')).toBeTruthy();
    expect(within(instances).getByText(fakeInstance.name)).toBeTruthy();
    expect(
      within(instances).getByRole('link', { name: `Opções de ${fakeInstance.name}` }),
    ).toBeTruthy();
  });
});

describe('o checklist avança com os eventos do sandbox', () => {
  const withInstance = (): FakeInicioOptions => {
    const base = fakeTwoOfFive(NOW);
    return {
      snapshot: {
        ...base,
        startedAt: new Date(NOW.getTime() - 192_000).toISOString(),
        steps: { instance: base.steps.instance as NonNullable<typeof base.steps.instance> },
      },
    };
  };

  it('1ª mensagem enviada: o cabeçalho vira celebração e depois volta (quadro 03)', async () => {
    const { api } = open({ ...withInstance(), celebrationMs: 60 });
    const card = await checklist();
    expect(within(card).getByText('1 de 5')).toBeTruthy();
    expect(document.querySelector('.card .peek')).toBeTruthy();

    act(() => api.firstMessageSent());

    const party = await partyHead();
    expect(party.getAttribute('role')).toBe('status');
    expect(
      within(party).getByRole('heading', { name: 'Primeira mensagem enviada em 3 min 12 s!' }),
    ).toBeTruthy();
    expect(party.textContent).toContain('Agora vamos fazer seu app ouvir.');
    expect(party.textContent).not.toContain('chegou de verdade');
    // Um mascote por tela: na celebração ele sai da borda do card.
    expect(document.querySelector('.card .peek')).toBeNull();
    expect(within(card).getByText('2 de 5')).toBeTruthy();
    expect(within(card).getByText('agora')).toBeTruthy();
    expect(within(card).getByRole('listitem', { current: 'step' }).textContent).toContain(
      'Receber o 1º webhook',
    );

    await waitFor(() => expect(document.querySelector('.head.party')).toBeNull());
    expect(screen.getByRole('heading', { name: 'Vamos colocar seu WhatsApp no ar' })).toBeTruthy();
    expect(document.querySelector('.card .peek')).toBeTruthy();
  });

  it('só diz que chegou no WhatsApp quando a entrega foi real (D-82)', async () => {
    const { api } = open(withInstance());
    await checklist();

    act(() => api.firstMessageSent({ delivery: 'real' }));

    expect((await partyHead()).textContent).toContain('Olhe seu WhatsApp: ela chegou de verdade.');
  });

  it('concluído pelo agente (MCP): toast conta quem fez (folha S2)', async () => {
    const { api, user } = open(withInstance());
    const card = await checklist();

    act(() => api.firstMessageSent({ via: 'mcp', agent: 'Cursor' }));

    expect(await within(card).findByText('agora, pelo Cursor (MCP)')).toBeTruthy();
    const toast = screen.getByText('Seu agente enviou a 1ª mensagem').closest('.toast');
    expect(toast?.textContent).toMatch(/O Cursor usou o MCP do Zapet às \d{2}h\d{2}\./);

    await user.click(screen.getByRole('button', { name: 'Fechar aviso' }));
    expect(screen.queryByText('Seu agente enviou a 1ª mensagem')).toBeNull();
  });

  it('o toast some sozinho', async () => {
    const { api } = open({ ...withInstance(), toastMs: 60 });
    await checklist();

    act(() => api.firstMessageSent({ via: 'mcp', agent: 'Claude' }));

    expect(await screen.findByText('Seu agente enviou a 1ª mensagem')).toBeTruthy();
    await waitFor(() => expect(screen.queryByText('Seu agente enviou a 1ª mensagem')).toBeNull());
  });

  it('1º webhook entregue pelo app avança o passo sem ação na tela', async () => {
    const { api } = open({ snapshot: { ...fakeTwoOfFive(NOW), webhookUrl: WEBHOOK } });
    const card = await checklist();

    act(() => api.firstWebhookDelivered());

    expect(await within(card).findByText('3 de 5')).toBeTruthy();
    expect(screen.getByText('Faltam 2 passos para seu app conversar no WhatsApp.')).toBeTruthy();
    expect(within(card).getByRole('listitem', { current: 'step' }).textContent).toContain(
      'Conectar seu número real',
    );
    // Só a 1ª mensagem comemora.
    expect(document.querySelector('.head.party')).toBeNull();
  });

  it('quem já chegou com a 1ª mensagem enviada não vê a celebração de novo', async () => {
    open({ snapshot: fakeTwoOfFive(NOW) });
    await checklist();
    expect(document.querySelector('.head.party')).toBeNull();
  });

  it('para de ouvir os eventos ao sair da tela', async () => {
    const { api, view } = open();
    await checklist();
    expect(api.listeners()).toBe(1);

    view.unmount();

    expect(api.listeners()).toBe(0);
  });
});

describe('passo 3: receber o 1º webhook', () => {
  it('recusa URL que não serve antes de salvar', async () => {
    const { api, user } = open({ snapshot: fakeTwoOfFive(NOW) });
    const card = await checklist();
    const field = within(card).getByLabelText('URL do webhook no seu app');

    await user.type(field, 'http://meu-app.com.br/webhook');
    await user.click(within(card).getByRole('button', { name: 'Salvar e testar' }));

    expect(within(card).getByRole('alert').textContent).toBe('A URL precisa começar com https://.');
    expect(field.getAttribute('aria-invalid')).toBe('true');
    expect(api.calls.saveWebhook).toBe(0);
  });

  it('salva, espera o evento e conclui com "Simular mensagem recebida" (folha S2)', async () => {
    const { api, user } = open({ snapshot: fakeTwoOfFive(NOW) });
    const card = await checklist();

    await user.type(within(card).getByLabelText('URL do webhook no seu app'), WEBHOOK);
    await user.click(within(card).getByRole('button', { name: 'Salvar e testar' }));

    expect(await within(card).findByText(`Esperando o primeiro evento em ${WEBHOOK}`)).toBeTruthy();
    expect(api.snapshot().webhookUrl).toBe(WEBHOOK);
    expect(within(card).getByText('2 de 5')).toBeTruthy();

    await user.click(within(card).getByRole('button', { name: 'Simular mensagem recebida' }));

    expect(await within(card).findByText('3 de 5')).toBeTruthy();
    expect(api.calls.simulate).toBe(1);
  });

  it('se o app não responde 200, o passo não avança e a tela diz o que conferir', async () => {
    const { user } = open({
      snapshot: { ...fakeTwoOfFive(NOW), webhookUrl: WEBHOOK },
      webhookRejects: true,
    });
    const card = await checklist();

    await user.click(within(card).getByRole('button', { name: 'Simular mensagem recebida' }));

    expect(await within(card).findByText(/seu app não respondeu 200/)).toBeTruthy();
    expect(within(card).getByText('2 de 5')).toBeTruthy();
  });

  it('mostra o segredo do webhook uma vez, com copiar, até "Já copiei"', async () => {
    const { user } = open({ snapshot: fakeTwoOfFive(NOW), webhookSecret: SECRET });
    const card = await checklist();

    await user.type(within(card).getByLabelText('URL do webhook no seu app'), WEBHOOK);
    await user.click(within(card).getByRole('button', { name: 'Salvar e testar' }));

    const reveal = await within(card).findByRole('region', { name: 'Segredo do webhook' });
    expect(within(reveal).getByText(SECRET)).toBeTruthy();
    expect(reveal.textContent).toContain('Copie agora: ele não aparece de novo.');

    await user.click(within(reveal).getByRole('button', { name: 'Copiar' }));
    expect(await within(reveal).findByRole('button', { name: 'Copiado' })).toBeTruthy();
    expect(await navigator.clipboard.readText()).toBe(SECRET);

    // O passo conclui e o segredo continua na tela: só sai quando a pessoa diz que copiou.
    await user.click(within(card).getByRole('button', { name: 'Simular mensagem recebida' }));
    expect(await within(card).findByText('3 de 5')).toBeTruthy();
    const kept = within(card).getByRole('region', { name: 'Segredo do webhook' });
    expect(within(kept).getByText(SECRET)).toBeTruthy();

    await user.click(within(kept).getByRole('button', { name: 'Já copiei' }));
    expect(within(card).queryByRole('region', { name: 'Segredo do webhook' })).toBeNull();
    expect(card.textContent).not.toContain(SECRET);
  });

  it('trocar a URL não mostra segredo: ele só vem quando o webhook é criado', async () => {
    const { user } = open({
      snapshot: { ...fakeTwoOfFive(NOW), webhookUrl: WEBHOOK },
      webhookSecret: SECRET,
    });
    const card = await checklist();

    await user.click(within(card).getByRole('button', { name: 'Trocar a URL' }));
    await user.click(within(card).getByRole('button', { name: 'Salvar e testar' }));

    expect(await within(card).findByText(`Esperando o primeiro evento em ${WEBHOOK}`)).toBeTruthy();
    expect(within(card).queryByRole('region', { name: 'Segredo do webhook' })).toBeNull();
  });

  it('salvar e simular mostram o próximo passo que a API mandou', async () => {
    const { user } = open({
      snapshot: { ...fakeTwoOfFive(NOW), webhookUrl: WEBHOOK },
      failSimulate: apiError(
        422,
        'O webhook de teste do projeto está pausado.',
        'Reative o webhook em Webhooks e simule de novo.',
      ),
      failSaveWebhook: apiError(422, 'A URL do webhook precisa ser um endereço `https` público.'),
    });
    const card = await checklist();

    await user.click(within(card).getByRole('button', { name: 'Simular mensagem recebida' }));
    expect((await within(card).findByRole('alert')).textContent).toBe(
      'Reative o webhook em Webhooks e simule de novo.',
    );

    await user.click(within(card).getByRole('button', { name: 'Trocar a URL' }));
    await user.click(within(card).getByRole('button', { name: 'Salvar e testar' }));
    // Sem `hint`, vale o `detail`; o trecho entre crases vira código.
    const alert = await within(card).findByRole('alert');
    expect(alert.textContent).toBe('A URL do webhook precisa ser um endereço https público.');
    expect(alert.querySelector('code')?.textContent).toBe('https');
  });

  it('deixa trocar a URL salva', async () => {
    const { api, user } = open({ snapshot: { ...fakeTwoOfFive(NOW), webhookUrl: WEBHOOK } });
    const card = await checklist();

    await user.click(within(card).getByRole('button', { name: 'Trocar a URL' }));
    const field = within(card).getByLabelText('URL do webhook no seu app') as HTMLInputElement;
    expect(field.value).toBe(WEBHOOK);
    await user.clear(field);
    await user.type(field, 'https://outro-app.com.br/api/zapet-webhook');
    await user.click(within(card).getByRole('button', { name: 'Salvar e testar' }));

    expect(
      await within(card).findByText(
        'Esperando o primeiro evento em https://outro-app.com.br/api/zapet-webhook',
      ),
    ).toBeTruthy();
    expect(api.calls.saveWebhook).toBe(1);
  });

  it('diz quando simular falha', async () => {
    const { user } = open({
      snapshot: { ...fakeTwoOfFive(NOW), webhookUrl: WEBHOOK },
      failSimulate: true,
    });
    const card = await checklist();

    await user.click(within(card).getByRole('button', { name: 'Simular mensagem recebida' }));

    expect((await within(card).findByRole('alert')).textContent).toBe(
      'Não conseguimos simular a mensagem. Tente de novo.',
    );
  });
});

describe('carregando e falha (quadro 04, folha S3)', () => {
  it('mostra esqueletos enquanto carrega, com a lateral no lugar', async () => {
    const { api } = open({ holdLoad: true });

    expect(await screen.findByLabelText('Carregando os primeiros passos')).toBeTruthy();
    expect(screen.getByRole('navigation', { name: 'Principal' })).toBeTruthy();
    expect(screen.queryByText('Primeiros passos')).toBeNull();

    act(() => api.release());

    expect(await checklist()).toBeTruthy();
  });

  it('se a carga falha, só o painel mostra o erro e "Tentar de novo" resolve', async () => {
    const { api, user } = open({ failLoad: 1 });

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Não conseguimos carregar seus primeiros passos');
    expect(screen.getByRole('region', { name: 'Outros jeitos de fazer' })).toBeTruthy();

    await user.click(within(alert).getByRole('button', { name: 'Tentar de novo' }));

    expect(await checklist()).toBeTruthy();
    expect(api.calls.load).toBe(2);
  });
});

describe('falha de carga explicada pela API', () => {
  it('o painel mostra o próximo passo que a API mandou', async () => {
    open({
      failLoad: true,
      loadError: apiError(401, 'Sua sessão expirou.', 'Entre de novo no painel.'),
    });

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Não conseguimos carregar seus primeiros passos');
    expect(alert.textContent).toContain('Entre de novo no painel.');
    expect(alert.textContent).not.toContain('Nada foi perdido');
  });
});

describe('pular o guia (folha S2)', () => {
  it('guarda o guia neste navegador e deixa retomar', async () => {
    const { user } = open({ snapshot: fakeTwoOfFive(NOW) });
    const card = await checklist();

    await user.click(screen.getByRole('button', { name: 'Pular o guia' }));

    expect(localStorage.getItem(SKIPPED_STORAGE_KEY)).toBe('1');
    expect(within(card).queryByRole('list')).toBeNull();
    expect(within(card).getByText('2 de 5')).toBeTruthy();
    expect(
      screen.getByText('O guia está guardado. Faltam 3 passos para seu app conversar no WhatsApp.'),
    ).toBeTruthy();

    await user.click(screen.getByRole('button', { name: 'Retomar o guia' }));

    expect(localStorage.getItem(SKIPPED_STORAGE_KEY)).toBeNull();
    expect(within(card).getByRole('list')).toBeTruthy();
  });

  it('continua pulado ao voltar para a tela', async () => {
    localStorage.setItem(SKIPPED_STORAGE_KEY, '1');
    open({ snapshot: fakeTwoOfFive(NOW) });
    const card = await checklist();

    expect(within(card).queryByRole('list')).toBeNull();
    expect(screen.getByRole('button', { name: 'Retomar o guia' })).toBeTruthy();
  });
});

describe('textos de tempo e conferências', () => {
  it('diz quando o passo foi feito', () => {
    const at = (secondsAgo: number) => new Date(NOW.getTime() - secondsAgo * 1000).toISOString();
    expect(when(at(20), NOW)).toBe('agora');
    expect(when(at(185), NOW)).toBe('há 3 min');
    expect(when(at(2 * 3600 + 60), NOW)).toBe('há 2 h');
    expect(when(at(3 * 86_400), NOW)).toMatch(/^em \d{2}\/\d{2}$/);
  });

  it('conta o tempo do cadastro até a 1ª mensagem', () => {
    const from = '2026-12-10T14:00:00.000Z';
    expect(elapsed(from, '2026-12-10T14:00:45.000Z')).toBe('45 s');
    expect(elapsed(from, '2026-12-10T14:03:12.000Z')).toBe('3 min 12 s');
    expect(elapsed(from, '2026-12-10T16:05:00.000Z')).toBe('2 h 05 min');
    expect(elapsed(from, '2026-12-10T13:00:00.000Z')).toBeNull();
  });

  it('confere o nome da instância e a URL do webhook', () => {
    expect(instanceNameProblem('   ')).toContain('Dê um nome');
    expect(instanceNameProblem('a'.repeat(101))).toBe('O nome pode ter até 100 caracteres.');
    expect(instanceNameProblem('Atendimento da loja')).toBeNull();

    expect(webhookUrlProblem('')).toContain('Cole a URL');
    expect(webhookUrlProblem('meu-app')).toContain('não parece completa');
    expect(webhookUrlProblem('https://localhost/webhook')).toContain('só existe no seu computador');
    expect(webhookUrlProblem(WEBHOOK)).toBeNull();
  });
});

describe('passo 5: levar seu app para produção (F3-22, D-81)', () => {
  const ready = () => ({ snapshot: fakeReadyForProduction(NOW) });

  it('depois do QR, abre o passo 5 com o prompt de troca e a instância de produção (folha S2)', async () => {
    open({ ...ready(), tool: 'lovable' });
    const card = await checklist();

    expect(within(card).getByText('4 de 5')).toBeTruthy();
    const current = within(card).getByRole('listitem', { current: 'step' });
    expect(current.textContent).toContain('Levar seu app para produção');
    expect(current.textContent).toContain(
      'Seu número está conectado, mas seu app ainda usa a key e a instância de teste.',
    );
    const prompt = within(current).getByRole('tabpanel').textContent ?? '';
    expect(prompt).toContain("Switch this app's Zapet integration to production:");
    expect(prompt).toContain('Update the Supabase secret ZAPET_API_KEY to the new zp_live_ key');
    expect(prompt).toContain(`Update ZAPET_INSTANCE_ID to ${FAKE_LIVE_INSTANCE_ID}`);
    expect(prompt).not.toContain('ZAPET_WEBHOOK_SECRET');
    expect(within(current).getByRole('tab', { name: 'Prompt p/ Lovable' })).toBeTruthy();
    expect(within(current).getByRole('button', { name: 'Criar key de produção' })).toBeTruthy();
    expect(within(current).getByRole('button', { name: 'Copiar webhook do teste' })).toBeTruthy();
    expect(within(current).getByText('Esperando a 1ª chamada com a key de produção…')).toBeTruthy();
  });

  it('cria a key de produção ali mesmo: aparece uma vez, com copiar, até "Já copiei"', async () => {
    const { api, user } = open(ready());
    const card = await checklist();

    await user.click(within(card).getByRole('button', { name: 'Criar key de produção' }));

    const reveal = await within(card).findByRole('region', { name: 'Key de produção' });
    expect(within(reveal).getByText(FAKE_LIVE_KEY)).toBeTruthy();
    expect(reveal.textContent).toContain('Copie agora: ela não aparece de novo.');
    await user.click(within(reveal).getByRole('button', { name: 'Copiar' }));
    expect(await navigator.clipboard.readText()).toBe(FAKE_LIVE_KEY);
    expect(api.calls.createLiveKey).toBe(1);

    // Criar a key não conclui o passo: só a 1ª chamada com ela.
    expect(within(card).getByText('4 de 5')).toBeTruthy();
    await user.click(within(reveal).getByRole('button', { name: 'Já copiei' }));
    expect(within(card).queryByRole('region', { name: 'Key de produção' })).toBeNull();
    expect(card.textContent).not.toContain(FAKE_LIVE_KEY);
    // Depois, só o prefixo visível, e o botão vira "criar outra".
    expect(card.textContent).toContain(`${FAKE_LIVE_KEY.slice(0, 12)}…`);
    expect(within(card).getByRole('button', { name: 'Criar outra key de produção' })).toBeTruthy();
  });

  it('copia o webhook de teste para produção com 1 clique e o prompt passa a trocar o segredo', async () => {
    const { api, user } = open({ ...ready(), tool: 'cursor' });
    const card = await checklist();

    await user.click(within(card).getByRole('button', { name: 'Copiar webhook do teste' }));

    const reveal = await within(card).findByRole('region', {
      name: 'Segredo do webhook de produção',
    });
    expect(within(reveal).getByText(FAKE_LIVE_WEBHOOK_SECRET)).toBeTruthy();
    expect(api.snapshot().production.webhookUrl).toBe(FAKE_WEBHOOK_URL);
    expect(within(card).queryByRole('button', { name: 'Copiar webhook do teste' })).toBeNull();
    expect(card.textContent).toContain(`Webhook de produção em ${FAKE_WEBHOOK_URL}`);
    const prompt = within(card).getByRole('tabpanel').textContent ?? '';
    expect(prompt).toContain('the server environment variable ZAPET_API_KEY');
    expect(prompt).toContain('ZAPET_WEBHOOK_SECRET to the new production webhook secret');
    // A mesma URL recebe os dois modos: o prompt manda manter o segredo de teste e separar
    // os eventos pelo `livemode`.
    expect(prompt).toContain('ZAPET_WEBHOOK_SECRET_TEST');
    expect(prompt).toContain('event.livemode');
    expect(card.textContent).toContain('cada modo assina com o seu segredo');
    expect(prompt).not.toContain('whsec_exemplo');
  });

  it('sem webhook de teste, não oferece copiar; sem instância de produção, aponta Instâncias', async () => {
    const base = fakeReadyForProduction(NOW);
    open({
      snapshot: {
        ...base,
        webhookUrl: null,
        production: { ...base.production, instanceId: null },
      },
    });
    const card = await checklist();
    const current = within(card).getByRole('listitem', { current: 'step' });

    expect(within(current).queryByRole('button', { name: 'Copiar webhook do teste' })).toBeNull();
    expect(current.textContent).toContain('Este projeto ainda não tem instância de produção.');
    expect(within(current).getByRole('link', { name: 'Instâncias' }).getAttribute('href')).toBe(
      '/instancias',
    );
    expect(within(current).getByRole('tabpanel').textContent).toContain(
      'Update ZAPET_INSTANCE_ID to inst_...',
    );
  });

  it('falha ao criar a key mostra o próximo passo que a API mandou', async () => {
    const { user } = open({
      ...ready(),
      failCreateLiveKey: apiError(
        422,
        'O projeto já tem 20 keys ativas.',
        'Revogue as keys sem uso deste projeto antes de criar outra.',
      ),
    });
    const card = await checklist();

    await user.click(within(card).getByRole('button', { name: 'Criar key de produção' }));

    expect((await within(card).findByRole('alert')).textContent).toBe(
      'Revogue as keys sem uso deste projeto antes de criar outra.',
    );
  });

  it('E2E com fakes: a 1ª chamada com zp_live_ fecha o passo 5 e o card "Tudo pronto" aparece uma vez', async () => {
    const { api, user } = open(ready());
    const card = await checklist();

    await user.click(within(card).getByRole('button', { name: 'Criar key de produção' }));
    await within(card).findByRole('region', { name: 'Key de produção' });
    await user.click(within(card).getByRole('button', { name: 'Copiar webhook do teste' }));
    await within(card).findByRole('region', { name: 'Segredo do webhook de produção' });

    // O app troca a key e faz a 1ª chamada real: o evento chega pelo `subscribe`.
    act(() => api.firstLiveCall());

    const done = await screen.findByRole('region', { name: 'Primeiros passos concluídos' });
    expect(
      within(done).getByRole('heading', { name: 'Tudo pronto! Seu WhatsApp está no ar' }),
    ).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'Primeiros passos' })).toBeNull();
    expect(api.snapshot().steps.production).toMatchObject({ via: 'api' });

    await user.click(within(done).getByRole('button', { name: 'Ir para o painel' }));
    expect(localStorage.getItem(COMPLETE_STORAGE_KEY)).toBe('1');
    const closed = await checklist();
    expect(within(closed).getByText('5 de 5')).toBeTruthy();
    expect(screen.getByText('Você concluiu os primeiros passos.')).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'Primeiros passos concluídos' })).toBeNull();
  });

  it('o card "Tudo pronto" não volta depois de fechado', async () => {
    localStorage.setItem(COMPLETE_STORAGE_KEY, '1');
    const base = fakeReadyForProduction(NOW);
    open({
      snapshot: {
        ...base,
        steps: { ...base.steps, production: { at: NOW.toISOString(), via: 'api' } },
      },
    });
    expect(within(await checklist()).getByText('5 de 5')).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'Primeiros passos concluídos' })).toBeNull();
  });

  it('cada ferramenta tem o prompt de troca, sem key nem segredo', () => {
    for (const tool of ['lovable', 'cursor', 'bolt', 'claude_code', 'n8n', 'own_code'] as const) {
      const snippets = toolContent(tool, API).productionSnippets({
        instanceId: 'inst_live',
        webhook: true,
      });
      expect(snippets.length).toBeGreaterThan(0);
      for (const snippet of snippets) {
        expect(snippet.text).toContain('inst_live');
        expect(snippet.text).not.toMatch(/zp_live_[A-Za-z0-9]|whsec_[A-Za-z0-9]/);
      }
    }
  });
});
