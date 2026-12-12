import { act, cleanup, configure, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type Me, MODE_STORAGE_KEY, type Mode, shellRoutes } from '../shell';
import { createFakeSession, fakeMe, fakeSandboxWorkspace } from '../shell/testing/fakes';
import type { DeliveryDetail } from './api';
import {
  duration,
  explainFailure,
  LOVABLE_PROMPT,
  latency,
  percent,
  rowCode,
  rowSub,
  urlProblem,
} from './format';
import { WebhooksRequestError } from './http';
import {
  createFakeWebhooks,
  FAKE_PROJECT_ID,
  FAKE_ROTATED_SECRET,
  FAKE_SECRET,
  FAKE_WEBHOOK_URL,
  type FakeWebhooks,
  type FakeWebhooksOptions,
  fakeAllFailed,
  fakeDeliveries,
  fakeEndpoint,
  fakeEnvelope,
  fakePausedEndpoint,
} from './testing/fakes';
import { Webhooks } from './Webhooks';

// A casca carrega a sessão antes de desenhar a página: folga para máquina ocupada.
configure({ asyncUtilTimeout: 5000 });

const NOW = new Date('2026-12-10T14:32:08.000Z');
const now = () => NOW;
const FAILED = 'dlv_3Hk9pW2';

function open(options: FakeWebhooksOptions & { mode?: Mode; me?: Me } = {}) {
  const { mode = 'live', me, ...fakeOptions } = options;
  localStorage.setItem(MODE_STORAGE_KEY, mode);
  const api: FakeWebhooks = createFakeWebhooks({ now, ...fakeOptions });
  const router = createMemoryRouter(
    shellRoutes({
      services: {
        session: createFakeSession(me ? { me } : {}),
        loadWorkspace: async () => fakeSandboxWorkspace,
      },
      pages: {
        webhooks: <Webhooks api={api} now={now} refreshMs={0} liveFollowUpsMs={[0]} />,
      },
    }),
    { initialEntries: ['/webhooks'] },
  );
  const view = render(<RouterProvider router={router} />);
  return { api, view, user: userEvent.setup() };
}

/** Quadro 01: produção, endpoint ativo e as 11 entregas do desenho. */
const board01 = (options: FakeWebhooksOptions = {}) =>
  open({ endpoint: fakeEndpoint({}, NOW), deliveries: fakeDeliveries(NOW), ...options });

const list = () => screen.findByRole('region', { name: 'Entregas' });
const detail = () => screen.findByRole('region', { name: 'Detalhe da entrega' });
const endpointCard = () => screen.findByRole('region', { name: 'Endpoint' });
const rowsOf = (card: HTMLElement) => within(card).getAllByRole('listitem');
const dialog = () => screen.findByRole('dialog');

async function openMenu(user: ReturnType<typeof userEvent.setup>, item: string) {
  await user.click(await screen.findByRole('button', { name: 'Mais opções' }));
  await user.click(screen.getByRole('menuitem', { name: item }));
}

beforeEach(() => localStorage.clear());
afterEach(cleanup);

describe('primeira vez (webhooks.html, quadro 02)', () => {
  it('sem endpoint, mostra os dois caminhos e o vazio', async () => {
    const { api } = open({ mode: 'test' });

    expect(await screen.findByRole('heading', { name: 'Já tenho um app' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Ainda não tenho servidor' })).toBeTruthy();
    expect(
      screen.getByText(
        'Webhook é o endereço do seu app que recebe as mensagens. Escolha como começar.',
      ),
    ).toBeTruthy();
    expect(screen.getByText('npx zapet listen --forward localhost:3000/api/webhook')).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Nenhum evento ainda' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Enviar evento de teste' })).toBeNull();
    // Um endpoint por projeto e modo: a busca leva os dois.
    expect(api.calls.find).toBe(1);
    expect(api.listeners()).toBe(0);
  });

  it('URL inválida: diz o que falta e não chama a API', async () => {
    const { api, user } = open({ mode: 'test' });
    const save = await screen.findByRole('button', { name: 'Salvar e testar' });
    const field = screen.getByLabelText('URL do webhook');

    await user.click(save);
    expect((await screen.findByRole('alert')).textContent).toBe(
      'Cole a URL que vai receber os eventos.',
    );
    expect(field.getAttribute('aria-invalid')).toBe('true');

    await user.type(field, 'http://meuapp.com/webhook');
    expect(screen.queryByRole('alert')).toBeNull();
    await user.click(save);
    expect((await screen.findByRole('alert')).textContent).toBe(
      'A URL precisa começar com https://.',
    );

    await user.clear(field);
    await user.type(field, 'https://localhost/webhook');
    await user.click(save);
    expect((await screen.findByRole('alert')).textContent).toContain(
      'Esse endereço só existe no seu computador.',
    );
    expect(api.calls.create).toBe(0);
  });

  it('URL do lovable.app: explica o motivo e copia o prompt certo (D-93)', async () => {
    const { api, user } = open({ mode: 'test' });
    await user.type(
      await screen.findByLabelText('URL do webhook'),
      'https://clinica-sorriso.lovable.app/api/webhook',
    );
    await user.click(screen.getByRole('button', { name: 'Salvar e testar' }));

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Endereços lovable.app não recebem eventos');
    await user.click(within(alert).getByRole('button', { name: 'Copiar prompt' }));
    expect(await navigator.clipboard.readText()).toBe(LOVABLE_PROMPT);
    expect(api.calls.create).toBe(0);
  });

  it('a API recusa a URL: o texto dela aparece no campo', async () => {
    const { user } = open({
      mode: 'test',
      fail: {
        create: new WebhooksRequestError(422, {
          code: 'validation_failed',
          detail: 'A URL do webhook precisa ser um endereço público na internet.',
        }),
      },
    });
    await user.type(await screen.findByLabelText('URL do webhook'), 'https://10.0.0.1.nip.io/x');
    await user.click(screen.getByRole('button', { name: 'Salvar e testar' }));

    expect((await screen.findByRole('alert')).textContent).toBe(
      'A URL do webhook precisa ser um endereço público na internet.',
    );
  });

  it('salvar e testar: cria o endpoint, mostra o segredo uma vez e abre o evento de teste', async () => {
    const { api, user } = open({ mode: 'test' });
    await user.type(await screen.findByLabelText('URL do webhook'), FAKE_WEBHOOK_URL);
    await user.click(screen.getByRole('button', { name: 'Salvar e testar' }));

    const reveal = await screen.findByRole('region', { name: 'Segredo do webhook' });
    expect(within(reveal).getByText(FAKE_SECRET)).toBeTruthy();
    expect(reveal.textContent).toContain('Copie agora: ele não aparece de novo.');
    expect(api.seen.created).toEqual([
      { projectId: FAKE_PROJECT_ID, mode: 'test', url: FAKE_WEBHOOK_URL },
    ]);

    const card = await endpointCard();
    expect(within(card).getByText('Ativo')).toBeTruthy();
    expect(within(card).getByText(FAKE_WEBHOOK_URL)).toBeTruthy();

    // O evento de teste entra no topo da lista e abre no detalhe.
    const rows = rowsOf(await list());
    expect(rows).toHaveLength(1);
    expect(rows[0]?.textContent).toContain('message.received');
    expect(rows[0]?.textContent).toContain('evento de teste');
    expect(api.seen.tests).toEqual(['message.received']);
    expect((await detail()).textContent).toContain('Contato de teste');
    expect(screen.getByRole('status', { name: 'Aviso' }).textContent).toContain(
      'Evento de teste entregue: seu app respondeu 200.',
    );

    // O segredo copia, some no "Já copiei" e nunca vai para o storage.
    await user.click(within(reveal).getByRole('button', { name: 'Copiar' }));
    expect(await navigator.clipboard.readText()).toBe(FAKE_SECRET);
    expect(JSON.stringify({ ...localStorage })).not.toContain('whsec_');
    expect(JSON.stringify({ ...sessionStorage })).not.toContain('whsec_');
    await user.click(within(reveal).getByRole('button', { name: 'Já copiei' }));
    expect(screen.queryByText(FAKE_SECRET)).toBeNull();
    expect(document.body.innerHTML).not.toContain(FAKE_SECRET);
  });

  it('salvou mas o evento de teste não saiu: avisa e mantém o endpoint', async () => {
    const { user } = open({ mode: 'test', fail: { sendTest: true } });
    await user.type(await screen.findByLabelText('URL do webhook'), FAKE_WEBHOOK_URL);
    await user.click(screen.getByRole('button', { name: 'Salvar e testar' }));

    expect((await screen.findByRole('status', { name: 'Aviso' })).textContent).toContain(
      'Salvamos a URL, mas não deu para mandar o evento de teste.',
    );
    expect(within(await endpointCard()).getByText('Ativo')).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Nenhuma entrega ainda' })).toBeTruthy();
  });
});

describe('endpoint ativo com entregas (quadro 01)', () => {
  it('mostra o endpoint, as entregas misturadas e a falha mais recente aberta', async () => {
    board01();
    const card = await endpointCard();

    expect(
      screen.getByText(
        'Webhook do projeto Meu projeto: seu app recebe aqui cada mensagem e mudança de status, em tempo real.',
      ),
    ).toBeTruthy();
    expect(within(card).getByText('Ativo')).toBeTruthy();
    expect(within(card).getByText(FAKE_WEBHOOK_URL)).toBeTruthy();
    expect(card.textContent).toContain('última entrega com sucesso há 1 min');
    expect(card.textContent).toContain('Segredo whsec_9fK2…');
    expect(card.textContent).toContain('Todos os eventos');
    expect(screen.getByRole('button', { name: 'Enviar evento de teste' })).toBeTruthy();

    const rows = rowsOf(await list());
    expect(rows).toHaveLength(11);
    expect(rows[0]?.textContent).toContain(
      'Maria Fernanda de Albuquerque Santos: "Oi, meu pedido já saiu?"',
    );
    expect(rows[0]?.querySelector('.r.ok')?.textContent).toBe('200');
    expect(rows[2]?.textContent).toContain('3ª tentativa · próxima em 4 min');
    expect(rows[2]?.querySelector('.r.err')?.textContent).toBe('500');
    expect(rows[4]?.textContent).toContain('8 s sem resposta · próxima em 1 min');
    expect(rows[4]?.querySelector('.r.err')?.textContent).toBe('timeout');
    expect(rows[8]?.textContent).toContain('reenvio de dlv_7aQ1 · funcionou');
    expect(
      within(rows[2] as HTMLElement)
        .getByRole('button')
        .getAttribute('aria-current'),
    ).toBe('true');

    const open = await detail();
    await within(open).findByRole('heading', { name: 'message.received' });
    expect(open.textContent).toContain(`${FAILED} · `);
    expect(open.textContent).toContain('Rafael Cunha');
    expect(open.textContent).toContain('Seu app respondeu 500.');
    expect(open.textContent).toContain(
      'Corrija e clique em Reenviar, ou espere a próxima tentativa automática.',
    );
    expect(open.textContent).toContain('Tentativa3 de 8');
    expect(open.textContent).toContain('Próximaem 4 min');
    expect(open.textContent).toContain('Tempo de resposta2,1 s');
    expect(
      within(open).getByRole('tab', { name: 'Resposta do seu app' }).getAttribute('aria-selected'),
    ).toBe('true');
    expect(open.textContent).toContain('500 Internal Server Error');
    expect(open.textContent).toContain('do seu app · 2,1 s');
    expect(open.textContent).toContain('TypeError: Cannot read properties of undefined');
  });

  it('abas do detalhe: Payload com o JSON inteiro e Tentativas com o backoff (S1)', async () => {
    const { user } = board01();
    const open = await detail();

    await user.click(await within(open).findByRole('tab', { name: 'Payload' }));
    const panel = within(open).getByRole('tabpanel');
    expect(panel.textContent).toContain('POST · com o cabeçalho Zapet-Signature');
    expect(panel.textContent).toContain('"type": "message.received"');
    expect(panel.textContent).toContain('"text": "Pode ser às 15h?"');
    await user.click(within(panel).getByRole('button', { name: 'Copiar' }));
    expect(JSON.parse(await navigator.clipboard.readText())).toMatchObject({
      id: 'evt_3Hk9pW2',
      type: 'message.received',
    });

    await user.click(within(open).getByRole('tab', { name: /Tentativas/ }));
    expect(within(open).getByRole('tab', { name: /Tentativas/ }).textContent).toBe('Tentativas3');
    const tries = within(open).getAllByRole('listitem');
    expect(tries).toHaveLength(4);
    expect(tries[0]?.textContent).toContain('primeira entrega');
    expect(tries[1]?.textContent).toContain('depois de 30 s');
    expect(tries[2]?.textContent).toContain('depois de 2 min');
    expect(tries[3]?.textContent).toContain('próxima, em 4 min · até 8 tentativas em 24 h');
    expect(tries[3]?.textContent).toContain('agendada');
  });

  it('sem resposta (timeout): explica o limite de 8 segundos (S1)', async () => {
    const { user } = board01();
    const rows = rowsOf(await list());
    await user.click(within(rows[4] as HTMLElement).getByRole('button'));

    const open = await detail();
    await waitFor(() => expect(open.textContent).toContain('dlv_6Gs8cX3'));
    expect(open.textContent).toContain('Seu app não respondeu em 8 segundos.');
    expect(open.textContent).toContain('Responda 200 logo que receber e processe depois');
    expect(open.textContent).toContain('Sem resposta');
    expect(open.textContent).toContain('(seu app não respondeu)');
  });

  it('entrega que deu certo: sem aviso de falha, abre no Payload e a resposta sem corpo (S1)', async () => {
    const [first, ...rest] = fakeDeliveries(NOW) as [DeliveryDetail, ...DeliveryDetail[]];
    const { user } = open({
      endpoint: fakeEndpoint({}, NOW),
      deliveries: [{ ...first, responseBody: null }, ...rest.filter((row) => row.id !== FAILED)],
    });
    const rows = rowsOf(await list());
    await user.click(within(rows[0] as HTMLElement).getByRole('button'));

    const card = await detail();
    await waitFor(() => expect(card.textContent).toContain(first.id));
    expect(card.querySelector('.why')).toBeNull();
    expect(within(card).getByRole('tab', { name: 'Payload' }).getAttribute('aria-selected')).toBe(
      'true',
    );
    await user.click(within(card).getByRole('tab', { name: 'Resposta do seu app' }));
    expect(card.textContent).toContain('200 OK');
    expect(card.textContent).toContain('(sem corpo)');
  });

  it('assinatura recusada (401): aponta o segredo e o corpo bruto (S1)', async () => {
    const [first, ...rest] = fakeDeliveries(NOW) as [DeliveryDetail, ...DeliveryDetail[]];
    const refused: DeliveryDetail = {
      ...first,
      status: 'pending',
      lastStatusCode: 401,
      lastError: 'http_status',
      nextAttemptAt: new Date(NOW.getTime() + 60_000).toISOString(),
    };
    open({ endpoint: fakeEndpoint({}, NOW), deliveries: [refused, ...rest] });

    const card = await detail();
    await waitFor(() => expect(card.textContent).toContain('Seu app recusou a assinatura (401).'));
    expect(card.textContent).toContain('teste e produção têm segredos diferentes');
    expect(within(card).getByText('zapet.webhooks.verify(req)').tagName).toBe('CODE');
  });

  it('não deu para abrir a entrega: oferece tentar de novo', async () => {
    const fail: FakeWebhooksOptions['fail'] = { delivery: true };
    const { user } = board01({ fail });

    expect(
      await screen.findByRole('heading', { name: 'Não deu para abrir esta entrega' }),
    ).toBeTruthy();
    fail.delivery = false;
    await user.click(screen.getByRole('button', { name: 'Tentar de novo' }));
    expect((await detail()).textContent).toContain('Seu app respondeu 500.');
  });
});

describe('lista de entregas (folha S2)', () => {
  it('"Só falhas" filtra as entregas e volta', async () => {
    const { api, user } = board01();
    const card = await list();
    const toggle = within(card).getByRole('switch', { name: 'Só falhas' });
    expect(toggle.getAttribute('aria-checked')).toBe('false');

    await user.click(toggle);
    await waitFor(() => expect(rowsOf(card)).toHaveLength(2));
    expect(toggle.getAttribute('aria-checked')).toBe('true');
    expect(api.calls.deliveries).toBe(2);

    await user.click(toggle);
    await waitFor(() => expect(rowsOf(card)).toHaveLength(11));
  });

  it('só falhas, sem resultado: boa notícia e saída para voltar', async () => {
    const ok = fakeDeliveries(NOW).filter((row) => row.status === 'succeeded');
    const { user } = open({ endpoint: fakeEndpoint({}, NOW), deliveries: ok });
    const card = await list();

    await user.click(within(card).getByRole('switch', { name: 'Só falhas' }));
    expect(
      await within(card).findByRole('heading', { name: 'Nenhuma falha nos últimos 30 dias' }),
    ).toBeTruthy();
    expect(within(card).getByText('Todas as entregas chegaram no seu app.')).toBeTruthy();

    await user.click(within(card).getByRole('button', { name: 'Mostrar todas' }));
    await waitFor(() => expect(rowsOf(card)).toHaveLength(ok.length));
  });

  it('endpoint sem entregas: convida a mandar um evento de teste', async () => {
    const { user } = open({ endpoint: fakeEndpoint({ lastSuccessAt: null }, NOW) });
    const card = await list();

    expect(within(card).getByRole('heading', { name: 'Nenhuma entrega ainda' })).toBeTruthy();
    expect(
      within(card).getByText('Mande um evento de teste para ver se seu app recebe.'),
    ).toBeTruthy();
    expect((await endpointCard()).textContent).toContain('nenhuma entrega com sucesso ainda');
    await user.click(within(card).getByRole('button', { name: 'Enviar evento de teste' }));
    expect(within(await dialog()).getByRole('heading').textContent).toBe('Enviar evento de teste');
  });

  it('busca as mais antigas em páginas', async () => {
    const { user } = board01({ pageSize: 5 });
    const card = await list();
    expect(rowsOf(card)).toHaveLength(5);

    await user.click(within(card).getByRole('button', { name: 'Ver entregas mais antigas' }));
    await waitFor(() => expect(rowsOf(card)).toHaveLength(10));
    await user.click(within(card).getByRole('button', { name: 'Ver entregas mais antigas' }));
    await waitFor(() => expect(rowsOf(card)).toHaveLength(11));
    expect(within(card).getByText('Fim do log · guardamos as entregas por 30 dias')).toBeTruthy();
  });

  const arriving = (): DeliveryDetail => ({
    ...(fakeDeliveries(NOW)[0] as DeliveryDetail),
    id: 'dlv_nova001',
    eventId: 'evt_nova001',
    summary: 'Joana: "Chegou!"',
  });
  const liveEvent = () => ({
    id: 'evt_nova001',
    type: 'message.received',
    createdAt: NOW.toISOString(),
    payload: fakeEnvelope('message.received', 'evt_nova001', NOW.toISOString()),
  });

  it('entrega nova em tempo real: entra no topo sem recarregar', async () => {
    const { api } = board01();
    const card = await list();
    expect(api.listeners()).toBe(1);

    api.push(arriving());
    act(() => api.emit(liveEvent()));
    await waitFor(() => expect(rowsOf(card)).toHaveLength(12));
    expect(rowsOf(card)[0]?.textContent).toContain('Joana: "Chegou!"');
    // A entrega aberta continua a mesma.
    expect((await detail()).textContent).toContain(FAILED);
  });

  it('chegaram novas com a lista rolada: a lista não pula e um aviso leva ao topo', async () => {
    const { api, user } = board01();
    const card = await list();
    const scroller = card.querySelector('.wh-scroll') as HTMLElement;
    scroller.scrollTop = 120;

    api.push(arriving());
    act(() => api.emit(liveEvent()));
    const pill = await within(card).findByRole('button', { name: '↑ 1 nova entrega' });
    expect(rowsOf(card)).toHaveLength(11);

    await user.click(pill);
    await waitFor(() => expect(rowsOf(card)).toHaveLength(12));
    expect(rowsOf(card)[0]?.textContent).toContain('Joana: "Chegou!"');
    await waitFor(() => expect(scroller.scrollTop).toBe(0));
    await waitFor(() =>
      expect(within(card).queryByRole('button', { name: /nova entrega/ })).toBeNull(),
    );
  });
});

describe('reenviar (quadro 01 e folhas S1 e S2)', () => {
  it('cria uma entrega nova, ligada à original, no topo e aberta', async () => {
    const { api, user } = board01();
    const open = await detail();
    await user.click(await within(open).findByRole('button', { name: 'Reenviar agora' }));

    const card = await list();
    await waitFor(() => expect(rowsOf(card)).toHaveLength(12));
    expect(rowsOf(card)[0]?.textContent).toContain(`reenvio de ${FAILED} · funcionou`);
    expect(rowsOf(card)[0]?.querySelector('.r.ok')?.textContent).toBe('200');
    expect(api.calls.redeliver).toBe(1);

    const fresh = await detail();
    expect(fresh.textContent).toContain('200 OK');
    expect(fresh.querySelector('.why')).toBeNull();
    expect(screen.getByRole('status', { name: 'Aviso' }).textContent).toContain(
      'Reenvio entregue: seu app respondeu 200.',
    );
  });

  it('enquanto reenvia, a linha mostra o andamento e o botão fica carregando', async () => {
    const { api, user } = board01();
    const real = api.redeliver.bind(api);
    let finish: () => void = () => {};
    api.redeliver = (endpointId, deliveryId) =>
      new Promise((resolve) => {
        finish = () => resolve(real(endpointId, deliveryId));
      });
    const open = await detail();
    const button = await within(open).findByRole('button', { name: 'Reenviar agora' });
    await user.click(button);

    const card = await list();
    expect(rowsOf(card)[2]?.textContent).toContain('reenviando…');
    expect(
      within(rowsOf(card)[2] as HTMLElement).getByRole('img', { name: 'enviando' }),
    ).toBeTruthy();
    expect(button.getAttribute('aria-busy')).toBe('true');
    expect(button).toHaveProperty('disabled', true);

    await act(async () => finish());
    await waitFor(() => expect(rowsOf(card)).toHaveLength(12));
    expect(card.textContent).not.toContain('reenviando…');
  });

  it('o app falha de novo: a entrega nova abre com o motivo', async () => {
    const { user } = board01({ app: { statusCode: 500, body: 'boom' } });
    const open = await detail();
    await user.click(await within(open).findByRole('button', { name: 'Reenviar agora' }));

    const card = await list();
    await waitFor(() =>
      expect(rowsOf(card)[0]?.textContent).toContain(`reenvio de ${FAILED} · falhou de novo`),
    );
    expect((await detail()).textContent).toContain('Seu app respondeu 500.');
    expect(screen.getByRole('status', { name: 'Aviso' }).textContent).toContain(
      'Reenvio não chegou no seu app. Veja o motivo no detalhe.',
    );
  });

  it('a chamada falha: avisa com o próximo passo da API', async () => {
    const { user } = board01({
      fail: {
        redeliver: new WebhooksRequestError(409, {
          code: 'validation_failed',
          detail: 'O webhook está pausado.',
          hint: 'Reative o webhook antes de reenviar.',
        }),
      },
    });
    const open = await detail();
    await user.click(await within(open).findByRole('button', { name: 'Reenviar agora' }));

    expect((await screen.findByRole('status', { name: 'Aviso' })).textContent).toContain(
      'Reative o webhook antes de reenviar.',
    );
    expect(rowsOf(await list())).toHaveLength(11);
  });
});

describe('enviar evento de teste (folha S3)', () => {
  it('escolhe o tipo, envia e o resultado entra no topo e abre no detalhe', async () => {
    const { api, user } = board01();
    await user.click(await screen.findByRole('button', { name: 'Enviar evento de teste' }));

    const modal = await dialog();
    expect(modal.textContent).toContain(
      'Mandamos um evento de exemplo para a sua URL, marcado com "test": true.',
    );
    const select = within(modal).getByLabelText('Evento') as HTMLSelectElement;
    expect(select.value).toBe('message.received');
    await user.selectOptions(select, 'message.status');
    await user.click(within(modal).getByRole('button', { name: 'Enviar' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(api.seen.tests).toEqual(['message.status']);
    const rows = rowsOf(await list());
    expect(rows).toHaveLength(12);
    expect(rows[0]?.textContent).toContain('message.status');
    expect(rows[0]?.textContent).toContain('evento de teste');
    const card = await detail();
    expect(within(card).getByRole('heading', { name: 'message.status' })).toBeTruthy();
    expect(card.textContent).toContain('200 OK');
    await user.click(within(card).getByRole('tab', { name: 'Payload' }));
    expect(card.textContent).toContain('"test": true');
  });

  it('falhou ao enviar: o erro fica no modal, que continua aberto', async () => {
    const { user } = board01({ fail: { sendTest: true } });
    await user.click(await screen.findByRole('button', { name: 'Enviar evento de teste' }));
    const modal = await dialog();
    await user.click(within(modal).getByRole('button', { name: 'Enviar' }));

    expect((await within(modal).findByRole('alert')).textContent).toBe(
      'Não deu para enviar o evento de teste. Tente de novo.',
    );
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });
});

describe('editar URL (folha S3)', () => {
  const NEW_URL = 'https://novo.supabase.co/functions/v1/zapet-webhook';

  async function edit(options: FakeWebhooksOptions, url: string) {
    const context = board01(options);
    await context.user.click(await screen.findByRole('button', { name: 'Editar URL' }));
    const modal = await dialog();
    const field = within(modal).getByLabelText('URL') as HTMLInputElement;
    expect(field.value).toBe(FAKE_WEBHOOK_URL);
    await context.user.clear(field);
    if (url) await context.user.type(field, url);
    return { ...context, modal, field };
  }

  it('teste passou: confirma e salva', async () => {
    const { api, user, modal } = await edit({}, NEW_URL);
    await user.click(within(modal).getByRole('button', { name: 'Testar' }));

    expect(await within(modal).findByText('✓ Seu app respondeu 200 em 140 ms.')).toBeTruthy();
    expect(api.seen.urlTests).toEqual([NEW_URL]);
    expect(api.calls.updateUrl).toBe(0);
    await user.click(within(modal).getByRole('button', { name: 'Salvar' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(within(await endpointCard()).getByText(NEW_URL)).toBeTruthy();
    expect(api.endpoint()?.url).toBe(NEW_URL);
  });

  it('teste falhou: mostra o motivo e deixa testar de novo ou salvar mesmo assim', async () => {
    const { api, user, modal, field } = await edit(
      { urlTest: { ok: false, statusCode: 404, latencyMs: 300, error: 'http_status' } },
      NEW_URL,
    );
    await user.click(within(modal).getByRole('button', { name: 'Testar' }));

    expect(await within(modal).findByText(/Seu app respondeu 404/)).toBeTruthy();
    expect(field.getAttribute('aria-invalid')).toBe('true');
    await user.click(within(modal).getByRole('button', { name: 'Testar de novo' }));
    await waitFor(() => expect(api.calls.testUrl).toBe(2));
    await user.click(await within(modal).findByRole('button', { name: 'Salvar mesmo assim' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(api.endpoint()?.url).toBe(NEW_URL);
  });

  it('URL do lovable.app: motivo e prompt certos, sem mandar evento (D-93)', async () => {
    const { api, user, modal } = await edit({}, 'https://clinica-sorriso.lovable.app/api/webhook');
    await user.click(within(modal).getByRole('button', { name: 'Testar' }));

    expect(
      await within(modal).findByText(/Endereços lovable.app não recebem eventos/),
    ).toBeTruthy();
    expect(api.calls.testUrl).toBe(0);
    await user.click(within(modal).getByRole('button', { name: 'Copiar prompt' }));
    expect(await navigator.clipboard.readText()).toBe(LOVABLE_PROMPT);
    expect(within(modal).getByRole('button', { name: 'Salvar mesmo assim' })).toBeTruthy();
    expect(within(modal).getByRole('button', { name: 'Testar de novo' })).toBeTruthy();
  });

  it('URL inválida: só dá para corrigir', async () => {
    const { api, user, modal } = await edit({}, 'meuapp');
    await user.click(within(modal).getByRole('button', { name: 'Testar' }));

    expect(
      await within(modal).findByText('Essa URL não parece completa. Ela começa com https://.'),
    ).toBeTruthy();
    expect(within(modal).queryByRole('button', { name: 'Salvar mesmo assim' })).toBeNull();
    expect(api.calls.testUrl).toBe(0);
  });

  it('o teste não está disponível: avisa e deixa salvar', async () => {
    const { user, modal } = await edit({ urlTest: 'unavailable' }, NEW_URL);
    await user.click(within(modal).getByRole('button', { name: 'Testar' }));

    expect(await within(modal).findByText(/Não deu para testar esta URL agora\./)).toBeTruthy();
    expect(within(modal).getByRole('button', { name: 'Salvar mesmo assim' })).toBeTruthy();
  });

  it('a API recusa ao salvar: o erro aparece no campo', async () => {
    const { user, modal } = await edit(
      {
        fail: {
          updateUrl: new WebhooksRequestError(422, {
            code: 'validation_failed',
            detail: 'A URL do webhook precisa usar a porta padrão do https (443).',
          }),
        },
      },
      NEW_URL,
    );
    await user.click(within(modal).getByRole('button', { name: 'Testar' }));
    await user.click(await within(modal).findByRole('button', { name: 'Salvar' }));

    expect(
      await within(modal).findByText(
        'A URL do webhook precisa usar a porta padrão do https (443).',
      ),
    ).toBeTruthy();
    expect(screen.getByRole('dialog')).toBeTruthy();
  });
});

describe('menu do endpoint (folha S3)', () => {
  it('lista as ações menos usadas', async () => {
    const { user } = board01();
    await user.click(await screen.findByRole('button', { name: 'Mais opções' }));

    expect(screen.getAllByRole('menuitem').map((item) => item.textContent)).toEqual([
      'Gerar novo segredo',
      'Pausar entregas',
      'Remover webhook',
    ]);
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('gerar novo segredo: avisa das 24 h e mostra o novo uma vez', async () => {
    const { api, user } = board01();
    await openMenu(user, 'Gerar novo segredo');

    const modal = await dialog();
    expect(within(modal).getByRole('heading').textContent).toBe('Gerar um novo segredo?');
    expect(modal.textContent).toContain('O segredo atual continua valendo por 24 horas.');
    await user.click(within(modal).getByRole('button', { name: 'Gerar novo segredo' }));

    const reveal = await screen.findByRole('region', { name: 'Segredo do webhook' });
    expect(within(reveal).getByText(FAKE_ROTATED_SECRET)).toBeTruthy();
    expect(reveal.textContent).toContain('O segredo antigo continua valendo por 24 horas.');
    expect(api.calls.rotateSecret).toBe(1);
    expect((await endpointCard()).textContent).toContain('Segredo whsec_novo…');
    expect(JSON.stringify({ ...localStorage })).not.toContain('whsec_');

    await user.click(within(reveal).getByRole('button', { name: 'Já copiei' }));
    expect(document.body.innerHTML).not.toContain(FAKE_ROTATED_SECRET);
  });

  it('cancelar não troca o segredo', async () => {
    const { api, user } = board01();
    await openMenu(user, 'Gerar novo segredo');
    await user.click(within(await dialog()).getByRole('button', { name: 'Cancelar' }));

    expect(screen.queryByRole('dialog')).toBeNull();
    expect(api.calls.rotateSecret).toBe(0);
  });

  it('pausar entregas: o endpoint fica pausado e dá para reativar', async () => {
    const { api, user } = board01();
    await openMenu(user, 'Pausar entregas');
    const modal = await dialog();
    expect(modal.textContent).toContain('Eles ficam guardados por até 72 horas');
    await user.click(within(modal).getByRole('button', { name: 'Pausar entregas' }));

    expect(await within(await endpointCard()).findByText('Pausado')).toBeTruthy();
    expect(screen.getByText('Você pausou as entregas.')).toBeTruthy();
    expect(api.endpoint()?.status).toBe('paused');

    await openMenu(user, 'Reativar entregas');
    const again = await dialog();
    expect(again.textContent).toContain('Nenhum evento ficou guardado.');
    await user.click(within(again).getByRole('button', { name: 'Reativar' }));
    expect(await within(await endpointCard()).findByText('Ativo')).toBeTruthy();
    expect(api.calls.resolveBacklog).toBe(0);
  });

  it('remover webhook: pede confirmação e volta para a primeira vez', async () => {
    const { api, user } = board01();
    await openMenu(user, 'Remover webhook');
    const modal = await dialog();
    expect(modal.textContent).toContain('Não dá para desfazer');
    await user.click(within(modal).getByRole('button', { name: 'Remover webhook' }));

    expect(await screen.findByRole('heading', { name: 'Já tenho um app' })).toBeTruthy();
    expect(api.endpoint()).toBeNull();
    expect(screen.getByRole('status', { name: 'Aviso' }).textContent).toContain(
      'Webhook removido.',
    );
  });
});

describe('endpoint desativado (quadro 04)', () => {
  const board04 = (options: FakeWebhooksOptions = {}) =>
    open({
      endpoint: fakePausedEndpoint(NOW),
      deliveries: fakeAllFailed(NOW),
      backlog: 37,
      ...options,
    });

  it('diz que pausou, quantos eventos guardou e como voltar', async () => {
    board04();
    const banner = await screen.findByRole('alert');

    expect(banner.textContent).toContain(
      'Pausamos seu webhook: ele falhou em todas as entregas das últimas 24 h. 37 eventos ficam guardados por até 72 h: ao reativar, você escolhe reenviar todos, só os mais recentes ou descartar.',
    );
    expect(within(banner).getByRole('button', { name: 'Reativar' })).toBeTruthy();
    const card = await endpointCard();
    expect(within(card).getByText('Pausado')).toBeTruthy();
    expect(card.textContent).toContain('0% entregues nas últimas 24 h · pausado ');

    const rows = rowsOf(await list());
    expect(rows).toHaveLength(8);
    expect(rows.every((row) => row.querySelector('.r.err')?.textContent === '404')).toBe(true);

    const open = await detail();
    await waitFor(() =>
      expect(open.textContent).toContain('Seu app respondeu 404 (página não encontrada).'),
    );
    expect(open.textContent).toContain(
      'A URL mudou? Confira se a rota existe, edite a URL e reative.',
    );
    expect(open.textContent).toContain('Tentativa8 de 8');
    expect(open.textContent).toContain('Próximapausado');
    expect(open.textContent).toContain('404 Not Found');
    expect(open.textContent).toContain('Cannot POST /api/zapet/webhook');
    expect(within(open).queryByRole('button', { name: 'Reenviar agora' })).toBeNull();
  });

  it('"Testar a URL" manda um evento de teste na hora', async () => {
    const { api, user } = board04();
    const open = await detail();
    await user.click(await within(open).findByRole('button', { name: 'Testar a URL' }));

    await waitFor(() =>
      expect(rowsOf(screen.getByRole('region', { name: 'Entregas' }))).toHaveLength(9),
    );
    expect(api.seen.tests).toEqual(['message.received']);
    expect(screen.getByRole('status', { name: 'Aviso' }).textContent).toContain(
      'Evento de teste entregue',
    );
  });

  it('reativar reenviando só os mais recentes', async () => {
    const { api, user } = board04();
    await user.click(
      within(await screen.findByRole('alert')).getByRole('button', { name: 'Reativar' }),
    );

    const modal = await dialog();
    expect(modal.textContent).toContain(
      '37 eventos ficaram guardados enquanto o webhook estava pausado.',
    );
    expect(within(modal).getByRole('radio', { name: /Reenviar todos os 37/ })).toHaveProperty(
      'checked',
      true,
    );
    await user.click(within(modal).getByRole('radio', { name: /Reenviar só os mais recentes/ }));
    const amount = within(modal).getByLabelText('Quantos reenviar') as HTMLInputElement;
    expect(amount.value).toBe('37');

    await user.clear(amount);
    await user.type(amount, '99');
    await user.click(within(modal).getByRole('button', { name: 'Reativar' }));
    expect((await within(modal).findByRole('alert')).textContent).toBe(
      'Escolha um número de 1 a 37.',
    );
    expect(api.calls.setStatus).toBe(0);

    await user.clear(amount);
    await user.type(amount, '10');
    await user.click(within(modal).getByRole('button', { name: 'Reativar' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(api.seen.backlog).toEqual([{ action: 'redeliver_latest', limit: 10 }]);
    expect(api.endpoint()?.status).toBe('active');
    expect(await within(await endpointCard()).findByText('Ativo')).toBeTruthy();
    expect(screen.getByRole('status', { name: 'Aviso' }).textContent).toContain(
      'Webhook reativado: 10 eventos voltaram para a fila de entrega, 27 descartados.',
    );
    expect(screen.queryByText(/Pausamos seu webhook/)).toBeNull();
  });

  it('reativar reenviando todos ou descartando', async () => {
    const first = board04();
    await first.user.click(
      within(await screen.findByRole('alert')).getByRole('button', { name: 'Reativar' }),
    );
    await first.user.click(within(await dialog()).getByRole('button', { name: 'Reativar' }));
    await waitFor(() => expect(first.api.seen.backlog).toEqual([{ action: 'redeliver_all' }]));
    cleanup();

    const second = board04();
    await second.user.click(
      within(await screen.findByRole('alert')).getByRole('button', { name: 'Reativar' }),
    );
    const modal = await dialog();
    await second.user.click(within(modal).getByRole('radio', { name: /Descartar todos/ }));
    await second.user.click(within(modal).getByRole('button', { name: 'Reativar' }));
    await waitFor(() => expect(second.api.seen.backlog).toEqual([{ action: 'discard' }]));
    expect((await screen.findByRole('status', { name: 'Aviso' })).textContent).toContain(
      'Webhook reativado: 37 descartados.',
    );
  });

  it('falhou ao reativar: o erro fica no modal', async () => {
    const { user } = board04({ fail: { setStatus: true } });
    await user.click(
      within(await screen.findByRole('alert')).getByRole('button', { name: 'Reativar' }),
    );
    const modal = await dialog();
    await user.click(within(modal).getByRole('button', { name: 'Reativar' }));

    expect(
      await within(modal).findByText('Não deu para reativar o webhook. Tente de novo.'),
    ).toBeTruthy();
    expect(within(await endpointCard()).getByText('Pausado')).toBeTruthy();
  });
});

describe('carregando e falha de carga (quadro 05)', () => {
  it('mostra os esqueletos no formato final até a resposta chegar', async () => {
    const { api } = board01({ holdLoad: true });

    expect((await screen.findByLabelText('Carregando o webhook')).getAttribute('aria-busy')).toBe(
      'true',
    );
    expect(
      screen.getByLabelText('Carregando as entregas').querySelectorAll('.sk-row'),
    ).toHaveLength(8);
    expect(screen.getByLabelText('Carregando o detalhe')).toBeTruthy();

    act(() => api.release());
    expect(rowsOf(await list())).toHaveLength(11);
    expect(screen.queryByLabelText('Carregando o webhook')).toBeNull();
  });

  it('não carregou: explica e tenta de novo', async () => {
    const fail: FakeWebhooksOptions['fail'] = { find: true };
    const { user } = board01({ fail });

    expect(
      await screen.findByRole('heading', { name: 'Não conseguimos carregar seus webhooks' }),
    ).toBeTruthy();
    fail.find = false;
    await user.click(screen.getByRole('button', { name: 'Tentar de novo' }));
    expect(rowsOf(await list())).toHaveLength(11);
  });
});

describe('inspetor ao vivo (quadro 03)', () => {
  it('sem servidor: os eventos chegam na tela e ficam só nesta aba', async () => {
    const { api, user } = open({ mode: 'test' });
    await user.click(await screen.findByRole('button', { name: 'Abrir o inspetor ao vivo' }));

    expect(
      screen.getByText('Inspetor ao vivo: os eventos aparecem aqui sem precisar de servidor.'),
    ).toBeTruthy();
    expect(screen.getByText('Ouvindo')).toBeTruthy();
    const events = screen.getByRole('region', { name: 'Eventos' });
    expect(within(events).getByText('0 nesta sessão')).toBeTruthy();
    expect(
      within(events).getByText('O inspetor guarda os eventos só enquanto esta aba estiver aberta.'),
    ).toBeTruthy();
    expect(api.listeners()).toBe(1);

    await user.click(screen.getByRole('button', { name: 'Simular mensagem recebida' }));
    expect(await within(events).findByText('1 nesta sessão')).toBeTruthy();
    expect(api.calls.simulateInbound).toBe(1);
    const row = rowsOf(events)[0] as HTMLElement;
    expect(row.textContent).toContain('message.received');
    expect(row.textContent).toContain(
      'Maria Fernanda de Albuquerque Santos: "Oi, meu pedido já saiu?"',
    );

    const card = screen.getByRole('region', { name: 'Detalhe do evento' });
    expect(within(card).getByRole('heading', { name: 'message.received' })).toBeTruthy();
    expect(card.textContent).toContain('"text": "Oi, meu pedido já saiu?"');
    await user.click(within(card).getByRole('button', { name: 'Copiar JSON' }));
    expect(JSON.parse(await navigator.clipboard.readText())).toMatchObject({
      type: 'message.received',
      livemode: false,
    });

    // Um evento repetido (at-least-once) não vira duas linhas.
    await user.click(screen.getByRole('button', { name: 'Simular mensagem recebida' }));
    expect(await within(events).findByText('2 nesta sessão')).toBeTruthy();
    act(() =>
      api.emit({
        id: 'evt_fake002',
        type: 'message.received',
        createdAt: NOW.toISOString(),
        payload: {},
      }),
    );
    expect(rowsOf(events)).toHaveLength(2);

    await user.click(screen.getByRole('button', { name: 'Parar' }));
    expect(await screen.findByRole('heading', { name: 'Já tenho um app' })).toBeTruthy();
    expect(api.listeners()).toBe(0);
  });

  it('"cole aqui" volta para o campo da URL', async () => {
    const { user } = open({ mode: 'test' });
    await user.click(await screen.findByRole('button', { name: 'Abrir o inspetor ao vivo' }));
    await user.click(screen.getByRole('button', { name: 'cole aqui' }));

    const field = await screen.findByLabelText('URL do webhook');
    await waitFor(() => expect(document.activeElement).toBe(field));
  });

  it('em produção não oferece simular; se a simulação falha, diz o próximo passo', async () => {
    const live = open({ mode: 'live' });
    await live.user.click(await screen.findByRole('button', { name: 'Abrir o inspetor ao vivo' }));
    expect(screen.queryByRole('button', { name: 'Simular mensagem recebida' })).toBeNull();
    cleanup();

    const test = open({ mode: 'test', fail: { simulateInbound: true } });
    await test.user.click(await screen.findByRole('button', { name: 'Abrir o inspetor ao vivo' }));
    await test.user.click(screen.getByRole('button', { name: 'Simular mensagem recebida' }));
    expect((await screen.findByRole('status', { name: 'Aviso' })).textContent).toContain(
      'Crie uma instância de teste no Início e tente de novo.',
    );
  });
});

describe('conta suspensa (folha S2, D2)', () => {
  it('avisa no topo que os eventos estão guardados', async () => {
    const account = fakeMe.account;
    if (!account) throw new Error('o fake da sessão precisa de conta');
    open({
      endpoint: fakeEndpoint({}, NOW),
      deliveries: fakeDeliveries(NOW),
      me: { ...fakeMe, account: { ...account, tenant_status: 'suspended' } },
    });

    const banner = await screen.findByRole('alert');
    expect(banner.textContent).toContain(
      'Webhooks pausados por falta de pagamento. Os eventos estão guardados e serão entregues assim que o pagamento cair.',
    );
    expect(within(banner).getByRole('link', { name: 'Ver fatura' }).getAttribute('href')).toBe(
      '/conta',
    );
  });
});

describe('textos (format.ts)', () => {
  it('tempos e números em pt-BR', () => {
    expect(latency(88)).toBe('88 ms');
    expect(latency(2100)).toBe('2,1 s');
    expect(latency(null)).toBe('—');
    expect(percent(0.986)).toBe('98,6%');
    expect(percent(1)).toBe('100%');
    expect(duration(30_000)).toBe('30 s');
    expect(duration(8 * 60_000)).toBe('8 min');
    expect(duration(3 * 3_600_000)).toBe('3 h');
    expect(duration(2 * 86_400_000)).toBe('2 dias');
  });

  it('explica cada tipo de falha', () => {
    expect(explainFailure({ statusCode: null, error: 'network' }).lead).toBe(
      'Não conseguimos conectar no seu app.',
    );
    expect(explainFailure({ statusCode: 302, error: 'redirect' }).lead).toBe(
      'Seu app respondeu com um redirecionamento (302).',
    );
    expect(explainFailure({ statusCode: null, error: 'blocked_url' }).lead).toBe(
      'A URL do webhook não pode receber eventos.',
    );
    expect(explainFailure({ statusCode: 400, error: 'http_status' }).rest).toContain(
      'O Zapet só conta como entregue uma resposta 2xx.',
    );
    expect(explainFailure({ statusCode: 503, error: 'http_status' }, true).rest).toContain(
      'reative o webhook',
    );
  });

  it('linha da lista: código e segunda linha por situação', () => {
    const [base] = fakeDeliveries(NOW) as [DeliveryDetail];
    expect(rowCode({ ...base, status: 'pending', attempts: 0 })).toEqual({
      text: null,
      tone: 'run',
    });
    expect(rowCode({ ...base, status: 'paused' })).toEqual({ text: 'guardado', tone: 'wait' });
    expect(rowSub({ ...base, status: 'paused' }, NOW)).toBe(
      'webhook pausado · guardado por até 72 h',
    );
    expect(rowSub({ ...base, status: 'failed', attempts: 8, lastStatusCode: 500 }, NOW)).toBe(
      '8 de 8 tentativas · paramos de tentar',
    );
    expect(rowSub(base, NOW)).toBeNull();
    expect(urlProblem('https://meuapp.com/webhook')).toBeNull();
  });
});
