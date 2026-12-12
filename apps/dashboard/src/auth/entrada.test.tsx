// Entrada (F2-21). As chamadas passam pelo `createAuthApi` e pelo `createSessionApi` de verdade,
// contra a API de auth falsa em memória (mesmas rotas de `apps/api/src/auth`). Nada chama produção.
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createSessionApi, shellRoutes } from '../shell';
import { createAuthApi, TURNSTILE_HEADER } from './api';
import type { Invite } from './cards';
import { Entrada, type EntradaServices, safeNext } from './Entrada';
import {
  clock,
  displayPhone,
  emailProblem,
  formatPhone,
  getAnswers,
  getLastLogin,
  humanWait,
  nationalDigits,
  phoneProblem,
  saveLastLogin,
} from './onboarding';
import {
  createFakeAuthServer,
  createFakeTurnstile,
  createFakeWhatsapp,
  FAKE_API_URL,
  FAKE_GOOGLE_URL,
  FAKE_TERMS_VERSION,
  type FakeAuthServer,
  TURNSTILE_TEST_TOKEN,
} from './testing/fakes';
import type { WhatsappVerifier } from './WhatsappStep';

const ORIGIN = 'http://localhost';
const EMAIL = 'rafaela.albuquerque@clinicasorrisointegrada.com.br';

function open(
  options: {
    at?: string;
    server?: FakeAuthServer;
    turnstileFails?: boolean;
    whatsapp?: WhatsappVerifier;
    invite?: Invite;
    acceptInvite?: EntradaServices['acceptInvite'];
    advanceTimers?: (ms: number) => void;
  } = {},
) {
  const server = options.server ?? createFakeAuthServer();
  const api = { baseUrl: FAKE_API_URL, fetch: server.fetch };
  const session = createSessionApi(api);
  const turnstile = createFakeTurnstile({ fails: options.turnstileFails ?? false });
  const redirects: string[] = [];
  const invite = options.invite;
  const services: EntradaServices = {
    session,
    auth: createAuthApi(api),
    turnstile,
    origin: ORIGIN,
    redirect: (url) => redirects.push(url),
    ...(options.whatsapp && { whatsapp: options.whatsapp }),
    ...(invite && { invites: async () => invite }),
    ...(options.acceptInvite && { acceptInvite: options.acceptInvite }),
  };
  const router = createMemoryRouter(
    shellRoutes({
      services: { session },
      entrada: <Entrada services={services} />,
      pages: { inicio: <p>Início aberto</p> },
    }),
    { initialEntries: [options.at ?? '/entrar'] },
  );
  render(<RouterProvider router={router} />);
  const user = userEvent.setup(
    options.advanceTimers ? { advanceTimers: options.advanceTimers } : {},
  );
  return { server, router, user, redirects, turnstile };
}

/** Caminho + busca de um endereço de volta da API, para abrir a tela nele. */
const pathOf = (url: string): string => {
  const parsed = new URL(url);
  return `${parsed.pathname}${parsed.search}`;
};

const emailInput = () => screen.findByLabelText('E-mail') as Promise<HTMLInputElement>;

async function askLink(user: ReturnType<typeof userEvent.setup>, email: string): Promise<void> {
  await user.type(await emailInput(), email);
  await user.click(screen.getByRole('button', { name: 'Enviar link de acesso' }));
}

/** Pede o link, "abre o e-mail" e reabre a tela no endereço para onde a API manda. */
async function signInByLink(server: FakeAuthServer, email: string): Promise<string> {
  const first = open({ server });
  await askLink(first.user, email);
  await screen.findByRole('heading', { name: 'Confira seu e-mail' });
  const sent = server.outbox.at(-1);
  if (!sent) throw new Error('nenhum link enviado');
  const back = pathOf(server.openLink(sent.url));
  cleanup();
  return back;
}

async function answer(user: ReturnType<typeof userEvent.setup>): Promise<void> {
  await user.click(await screen.findByRole('radio', { name: /Agente de IA/ }));
  await user.click(screen.getByRole('radio', { name: 'Lovable' }));
  await user.click(screen.getByRole('checkbox', { name: /Li e aceito os termos de uso/ }));
  await user.click(screen.getByRole('button', { name: 'Continuar' }));
}

beforeEach(() => localStorage.clear());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('E2E do cadastro por link mágico', () => {
  it('pede o link, entra por ele, responde as duas perguntas, aceita os termos e cai no Início', async () => {
    const server = createFakeAuthServer();
    const { user, turnstile } = open({ server });

    // Quadro 01: primeira vez.
    expect(await screen.findByRole('heading', { name: 'Entre ou crie sua conta' })).toBeTruthy();
    expect(screen.getByText('Primeira vez aqui? É o mesmo caminho.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Continuar com Google' })).toBeTruthy();
    expect(screen.getByText(/Mandamos um link que vale 15 minutos/)).toBeTruthy();
    const docs = screen.getByRole('link', { name: 'Documentação' });
    expect(docs.getAttribute('href')).toBe('https://docs.example.test');

    await askLink(user, EMAIL);

    // Quadro 03: link enviado, com o endereço inteiro e os atalhos.
    expect(await screen.findByRole('heading', { name: 'Confira seu e-mail' })).toBeTruthy();
    expect(screen.getByText(EMAIL)).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Abrir o Gmail' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Abrir o Outlook' })).toBeTruthy();
    expect(screen.getByText('Reenviar em 1:00')).toBeTruthy();

    const request = server.requests.find((item) => item.path === '/auth/sign-in/magic-link');
    expect(turnstile.calls.token).toBe(1);
    expect(request?.headers.get(TURNSTILE_HEADER)).toBe(TURNSTILE_TEST_TOKEN);
    expect(request?.body).toEqual({
      email: EMAIL,
      callbackURL: `${ORIGIN}/entrar`,
      newUserCallbackURL: `${ORIGIN}/entrar`,
      errorCallbackURL: `${ORIGIN}/entrar?via=link`,
    });

    // A pessoa abre o link do e-mail: a API cria a sessão e devolve para o painel.
    const sent = server.outbox[0];
    expect(sent?.to).toBe(EMAIL);
    const back = pathOf(server.openLink(sent?.url ?? ''));
    expect(back).toBe('/entrar');
    expect(server.currentUser()?.accepted).toBeNull();
    cleanup();
    const second = open({ server, at: back });

    // Quadro 04: as duas perguntas e o aceite, só no 1º acesso.
    expect(await screen.findByRole('heading', { name: 'Duas perguntas rápidas.' })).toBeTruthy();
    expect(screen.getByText(EMAIL)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Sair' })).toBeTruthy();
    const go = screen.getByRole('button', { name: 'Continuar' }) as HTMLButtonElement;
    expect(go.disabled).toBe(true);
    expect(screen.getByText('Falta responder as duas perguntas.')).toBeTruthy();

    await second.user.click(screen.getByRole('radio', { name: /Agente de IA/ }));
    expect(screen.getByText('Falta escolher a ferramenta.')).toBeTruthy();
    await second.user.click(screen.getByRole('radio', { name: 'Lovable' }));
    expect(screen.getByText('Falta aceitar os termos.')).toBeTruthy();
    expect(go.disabled).toBe(true);

    // Clickwrap (D-93.16): a caixa começa desmarcada e os termos têm link.
    const terms = screen.getByRole('checkbox', {
      name: /Li e aceito os termos de uso/,
    }) as HTMLInputElement;
    expect(terms.checked).toBe(false);
    expect(screen.getByRole('link', { name: 'termos de uso' }).getAttribute('href')).toBe(
      'https://site.example.test/termos',
    );
    await second.user.click(terms);
    expect(screen.getByText('Dá para mudar depois em Conta.')).toBeTruthy();
    expect(go.disabled).toBe(false);
    await second.user.click(go);

    // Conta criada com o aceite da versão vigente; o Início abre dentro da casca.
    expect(await screen.findByText('Início aberto')).toBeTruthy();
    expect(server.currentUser()?.accepted?.version).toBe(FAKE_TERMS_VERSION);
    const accepted = server.requests.find((item) => item.path === '/auth/terms');
    expect(accepted?.body).toEqual({ terms_accepted: true, terms_version: FAKE_TERMS_VERSION });
    expect(getAnswers()).toEqual({ building: 'ai_agent', tool: 'lovable' });
    expect(getLastLogin()).toEqual({ method: 'email', email: EMAIL });
  });

  it('quem já tem conta e abre a Entrada segue direto para o painel', async () => {
    const server = createFakeAuthServer();
    const back = await signInByLink(server, EMAIL);
    const first = open({ server, at: back });
    await answer(first.user);
    await screen.findByText('Início aberto');
    cleanup();

    open({ server, at: '/entrar?next=/webhooks' });
    expect(await screen.findByRole('heading', { name: 'Webhooks' })).toBeTruthy();
  });
});

describe('entrar', () => {
  it('quem volta vê o último jeito de entrar e o e-mail preenchido (quadro 02)', async () => {
    saveLastLogin({ method: 'google', email: EMAIL });
    open();

    expect(await screen.findByRole('heading', { name: 'Que bom te ver de novo' })).toBeTruthy();
    expect(screen.getByText('Entre do mesmo jeito da última vez.')).toBeTruthy();
    const google = screen.getByRole('button', { name: /Continuar com Google/ });
    expect(google.textContent).toContain('último acesso');
    expect((await emailInput()).value).toBe(EMAIL);
    expect(screen.queryByText('Primeira vez aqui? É o mesmo caminho.')).toBeNull();
  });

  it('e-mail incompleto ou temporário é recusado no campo, sem chamar a API (S1)', async () => {
    const { server, user } = open();

    await askLink(user, 'rafaela.albuquerque@clinicasorriso');
    expect(screen.getByText('Falta o final do endereço, por exemplo .com.br.')).toBeTruthy();
    expect((await emailInput()).getAttribute('aria-invalid')).toBe('true');

    await user.clear(await emailInput());
    await askLink(user, 'teste123@mailinator.com');
    expect(screen.getByText(/Esse endereço é temporário/)).toBeTruthy();
    expect(server.requests.some((item) => item.path === '/auth/sign-in/magic-link')).toBe(false);
  });

  it('muitos pedidos (429): diz quanto esperar e desliga o botão (S1)', async () => {
    const server = createFakeAuthServer({ rateLimitAfter: 0, retryAfterSeconds: 240 });
    const { user } = open({ server });

    await askLink(user, EMAIL);
    expect(await screen.findByText('Você pediu muitos links em poucos minutos.')).toBeTruthy();
    expect(screen.getByText(/Espere 4 minutos para pedir outro/)).toBeTruthy();
    const button = screen.getByRole('button', { name: 'Enviar link de acesso' });
    expect((button as HTMLButtonElement).disabled).toBe(true);
  });

  it('Turnstile recusou: avisa no card e não pede o link', async () => {
    const { server, user } = open({ turnstileFails: true });

    await askLink(user, EMAIL);
    expect(await screen.findByText(/Não conseguimos confirmar que é uma pessoa/)).toBeTruthy();
    expect(server.requests.some((item) => item.path === '/auth/sign-in/magic-link')).toBe(false);
  });

  it('Google: pede o endereço à API e leva o navegador para lá', async () => {
    const { server, user, redirects } = open({ at: '/entrar?next=/keys' });

    await user.click(await screen.findByRole('button', { name: 'Continuar com Google' }));
    await waitFor(() => expect(redirects).toEqual([FAKE_GOOGLE_URL]));
    const request = server.requests.find((item) => item.path === '/auth/sign-in/social');
    expect(request?.body).toEqual({
      provider: 'google',
      disableRedirect: true,
      callbackURL: `${ORIGIN}/entrar?next=%2Fkeys`,
      newUserCallbackURL: `${ORIGIN}/entrar?next=%2Fkeys`,
      errorCallbackURL: `${ORIGIN}/entrar?next=%2Fkeys&via=google`,
    });
    expect(getLastLogin()).toEqual({ method: 'google' });
  });

  it('Google falhou ou foi cancelado: fica na mesma tela com o aviso no card (S1)', async () => {
    const { user, redirects } = open({ server: createFakeAuthServer({ google: false }) });
    await user.click(await screen.findByRole('button', { name: 'Continuar com Google' }));
    expect(await screen.findByText('Não deu para entrar com o Google.')).toBeTruthy();
    expect(redirects).toEqual([]);
    cleanup();

    open({ at: '/entrar?via=google&error=access_denied' });
    expect(await screen.findByText(/A janela foi fechada antes do fim/)).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Entre ou crie sua conta' })).toBeTruthy();
  });

  it('sessão expirada: diz o motivo e para onde volta (S1)', async () => {
    open({ at: '/entrar?motivo=sessao&next=/webhooks' });
    expect(await screen.findByText('Sua sessão expirou.')).toBeTruthy();
    expect(screen.getByText(/Entre de novo e voltamos para Webhooks\./)).toBeTruthy();
  });

  it('sem conexão: faixa no topo com "Tentar agora" (S1)', async () => {
    const server = createFakeAuthServer({ offline: true });
    const { user } = open({ server });

    expect(await screen.findByText('Sem conexão.')).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Entre ou crie sua conta' })).toBeTruthy();
    server.setOffline(false);
    await user.click(screen.getByRole('button', { name: 'Tentar agora' }));
    await waitFor(() => expect(screen.queryByText('Sem conexão.')).toBeNull());
  });

  it('convite: mostra quem convidou e pede o e-mail do convite (quadro 07)', async () => {
    saveLastLogin({ method: 'email', email: EMAIL });
    open({
      at: '/entrar?convite=tok_convite',
      invite: {
        inviterName: 'Rafael Mendes',
        organizationName: 'Clínica Sorriso Odontologia Integrada',
        roleLabel: 'desenvolvedor',
        expiresLabel: '17/12',
      },
    });

    expect(
      await screen.findByText(
        'Rafael Mendes te convidou para Clínica Sorriso Odontologia Integrada',
      ),
    ).toBeTruthy();
    expect(screen.getByText('Papel: desenvolvedor · convite vale até 17/12')).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Entre para aceitar o convite' })).toBeTruthy();
    expect((await emailInput()).value).toBe('');
  });
});

describe('convite para o time (F7-02)', () => {
  it('quem entra pelo convite pula as perguntas e aceita o convite com os termos', async () => {
    const invite: Invite = {
      inviterName: 'Bruno Tavares',
      organizationName: 'Agência Pixel',
      roleLabel: 'membro',
      expiresLabel: '14/12',
    };
    const accepted: [string, string][] = [];
    const first = open({ at: '/entrar?convite=TokConvite', invite });
    await askLink(first.user, EMAIL);
    const back = pathOf(first.server.openLink(first.server.outbox[0]?.url ?? ''));
    expect(back).toBe('/entrar?convite=TokConvite');
    cleanup();
    const second = open({
      server: first.server,
      at: back,
      invite,
      acceptInvite: async (token, version) => {
        accepted.push([token, version]);
      },
    });
    expect(await screen.findByRole('heading', { name: 'Entrar em Agência Pixel' })).toBeTruthy();
    expect(screen.queryByRole('radio', { name: /Agente de IA/ })).toBeNull();
    await second.user.click(screen.getByRole('checkbox', { name: /Li e aceito os termos de uso/ }));
    await second.user.click(screen.getByRole('button', { name: 'Continuar' }));
    await waitFor(() => expect(accepted).toEqual([['TokConvite', FAKE_TERMS_VERSION]]));
    // O aceite do convite não cria conta própria (a conta é a de quem convidou).
    expect(first.server.currentUser()?.accepted).toBeNull();
  });
});

describe('link enviado e link expirado', () => {
  it('"Trocar" volta para o card com o e-mail no campo', async () => {
    const { user } = open();
    await askLink(user, EMAIL);
    await user.click(await screen.findByRole('button', { name: 'Trocar' }));
    expect((await emailInput()).value).toBe(EMAIL);
  });

  it('reenvio: contagem vira link e o reenvio recomeça a contagem (S1)', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { server, user } = open({ advanceTimers: (ms) => vi.advanceTimersByTime(ms) });
    await askLink(user, EMAIL);
    expect(await screen.findByText('Reenviar em 1:00')).toBeTruthy();

    act(() => {
      vi.advanceTimersByTime(61_000);
    });
    await user.click(await screen.findByRole('button', { name: 'Reenviar link' }));

    expect(
      await screen.findByText('Mandamos outro link. O anterior deixou de valer.'),
    ).toBeTruthy();
    expect(screen.getByText('Reenviar em 1:00')).toBeTruthy();
    expect(server.outbox).toHaveLength(2);
  });

  it('link já usado: página inteira com o e-mail preenchido e outro link (quadro 08)', async () => {
    const server = createFakeAuthServer();
    await signInByLink(server, EMAIL);
    // O mesmo link aberto de novo: a API devolve para o endereço de erro.
    const again = pathOf(server.openLink(server.outbox[0]?.url ?? ''));
    expect(again).toBe('/entrar?via=link&error=INVALID_TOKEN');
    await createSessionApi({ baseUrl: FAKE_API_URL, fetch: server.fetch }).signOut();

    const { user } = open({ server, at: again });
    expect(await screen.findByRole('heading', { name: 'Este link não vale mais' })).toBeTruthy();
    expect(screen.getByText(/Ele expirou \(vale 15 minutos\) ou já foi usado/)).toBeTruthy();
    expect((await emailInput()).value).toBe(EMAIL);

    await user.click(screen.getByRole('button', { name: 'Mandar outro link' }));
    expect(await screen.findByRole('heading', { name: 'Confira seu e-mail' })).toBeTruthy();
    expect(server.outbox).toHaveLength(2);
  });
});

describe('1º acesso', () => {
  it('"Outro" abre um campo de uma linha com contagem (S2)', async () => {
    const server = createFakeAuthServer();
    const { user } = open({ server, at: await signInByLink(server, EMAIL) });

    await user.click(await screen.findByRole('radio', { name: /Outro/ }));
    const other = screen.getByLabelText('Conte em uma linha o que você está construindo');
    expect(screen.getByText('0/80')).toBeTruthy();
    await user.type(other, 'Agenda da clínica');
    expect(screen.getByText('17/80')).toBeTruthy();
    await user.click(screen.getByRole('radio', { name: 'n8n' }));
    await user.click(screen.getByRole('checkbox', { name: /Li e aceito/ }));
    await user.click(screen.getByRole('button', { name: 'Continuar' }));

    await screen.findByText('Início aberto');
    expect(getAnswers()).toEqual({
      building: 'other',
      buildingOther: 'Agenda da clínica',
      tool: 'n8n',
    });
  });

  it('quem entrou pelo Google também aceita os termos antes de criar a conta', async () => {
    const server = createFakeAuthServer();
    server.signInWithGoogle(EMAIL, 'Rafaela Cristina Albuquerque');
    const { user } = open({ server });

    expect(
      await screen.findByRole('heading', { name: 'Oi, Rafaela. Duas perguntas rápidas.' }),
    ).toBeTruthy();
    expect(server.currentUser()?.accepted).toBeNull();
    await answer(user);
    await screen.findByText('Início aberto');
    expect(server.currentUser()?.accepted?.version).toBe(FAKE_TERMS_VERSION);
  });

  it('falha ao salvar: avisa no card e mantém as respostas', async () => {
    const server = createFakeAuthServer({ termsFail: true });
    server.signInWithGoogle(EMAIL, 'Rafaela');
    const { user } = open({ server });

    await answer(user);
    expect(await screen.findByText('Não conseguimos salvar agora.')).toBeTruthy();
    expect((screen.getByRole('radio', { name: 'Lovable' }) as HTMLInputElement).checked).toBe(true);
    expect(getAnswers()).toBeNull();
  });

  it('termos em versão nova: quem já tem conta só aceita de novo, sem as perguntas', async () => {
    const server = createFakeAuthServer();
    server.signInWithGoogle(EMAIL, 'Rafaela');
    const account = server.currentUser();
    if (account) account.accepted = { version: '2025-01-01', at: '2025-01-01T00:00:00.000Z' };
    const { user } = open({ server });

    expect(
      await screen.findByRole('heading', { name: 'Atualizamos os termos de uso' }),
    ).toBeTruthy();
    expect(screen.queryByRole('radio')).toBeNull();
    await user.click(screen.getByRole('checkbox', { name: /Li e aceito/ }));
    await user.click(screen.getByRole('button', { name: 'Continuar' }));
    await screen.findByText('Início aberto');
  });

  it('"Sair" encerra a sessão e volta para o card de entrar', async () => {
    const server = createFakeAuthServer();
    server.signInWithGoogle(EMAIL, 'Rafaela');
    const { user } = open({ server });

    await user.click(await screen.findByRole('button', { name: 'Sair' }));
    expect(await screen.findByRole('button', { name: 'Continuar com Google' })).toBeTruthy();
    expect(server.currentUser()).toBeNull();
  });
});

describe('1º acesso · WhatsApp (quadros 05 e 06, S2)', () => {
  async function toPhone(whatsapp: WhatsappVerifier) {
    const server = createFakeAuthServer();
    server.signInWithGoogle(EMAIL, 'Rafaela');
    const opened = open({ server, whatsapp });
    expect(await screen.findByText('Passo 1 de 2 · leva 1 minuto')).toBeTruthy();
    await answer(opened.user);
    await screen.findByRole('heading', { name: 'Qual é o seu WhatsApp?' });
    return opened;
  }

  async function toCode(whatsapp: WhatsappVerifier) {
    const opened = await toPhone(whatsapp);
    await opened.user.type(screen.getByLabelText('Seu número'), '11987654321');
    await opened.user.click(screen.getByRole('button', { name: 'Mandar código pelo WhatsApp' }));
    await screen.findByRole('heading', { name: 'Digite o código' });
    return opened;
  }

  const codeInput = () => screen.getByLabelText('Código de 6 números') as HTMLInputElement;
  const confirm = () => screen.getByRole('button', { name: 'Confirmar' }) as HTMLButtonElement;

  it('número, código errado, código certo e Início', async () => {
    const whatsapp = createFakeWhatsapp({ code: '482913' });
    const { user } = await toPhone(whatsapp);

    expect(screen.getByText('Passo 2 de 2 · leva 1 minuto')).toBeTruthy();
    const phone = screen.getByLabelText('Seu número') as HTMLInputElement;
    await user.type(phone, '11987654321');
    expect(phone.value).toBe('(11) 98765-4321');
    await user.click(screen.getByRole('button', { name: 'Mandar código pelo WhatsApp' }));
    expect(whatsapp.calls.sendCode).toEqual(['+5511987654321']);

    expect(await screen.findByRole('heading', { name: 'Digite o código' })).toBeTruthy();
    expect(screen.getByText('+55 11 98765-4321')).toBeTruthy();
    expect(screen.getByText('Reenviar em 1:00')).toBeTruthy();
    expect(confirm().disabled).toBe(true);

    await user.type(codeInput(), '482931');
    expect(confirm().disabled).toBe(false);
    await user.click(confirm());
    expect(await screen.findByText('Código errado. Restam 4 tentativas.')).toBeTruthy();

    // Depois do erro, digitar troca o código inteiro; o Enter envia.
    await user.keyboard('482913{Enter}');
    expect(await screen.findByText('WhatsApp confirmado')).toBeTruthy();
    expect(await screen.findByText('Início aberto', {}, { timeout: 3000 })).toBeTruthy();
    expect(whatsapp.calls.confirmCode).toEqual(['482931', '482913']);
  });

  it('colar distribui as 6 casas e liga o Confirmar', async () => {
    const { user } = await toCode(createFakeWhatsapp());
    await user.click(codeInput());
    await user.paste('482 913');

    expect(codeInput().value).toBe('482913');
    const boxes = codeInput().parentElement?.querySelectorAll('.pair span:not(.sep)') ?? [];
    expect([...boxes].map((box) => box.textContent)).toEqual(['4', '8', '2', '9', '1', '3']);
    expect(confirm().disabled).toBe(false);
  });

  it('número sem WhatsApp e número já usado em outra conta', async () => {
    let next: 'no_whatsapp' | 'in_use' = 'no_whatsapp';
    const { user } = await toPhone(createFakeWhatsapp({ send: () => ({ status: next }) }));
    const send = screen.getByRole('button', { name: 'Mandar código pelo WhatsApp' });

    await user.type(screen.getByLabelText('Seu número'), '1134567890');
    await user.click(send);
    expect(screen.getByText(/Este número parece um fixo/)).toBeTruthy();

    await user.clear(screen.getByLabelText('Seu número'));
    await user.type(screen.getByLabelText('Seu número'), '11987654321');
    await user.click(send);
    expect(
      await screen.findByText('Este número não tem WhatsApp. Parece um fixo: use o celular.'),
    ).toBeTruthy();

    next = 'in_use';
    await user.click(send);
    expect(await screen.findByText('Este número já confirmou outra conta Zapet.')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Usar outro número' }));
    expect((screen.getByLabelText('Seu número') as HTMLInputElement).value).toBe('');
  });

  it('código expirado pede outro no mesmo lugar', async () => {
    const whatsapp = createFakeWhatsapp({ confirm: { status: 'expired' } });
    const { user } = await toCode(whatsapp);

    await user.type(codeInput(), '482913{Enter}');
    expect(await screen.findByText('Este código expirou.')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Mandar outro código' }));
    await waitFor(() => expect(whatsapp.calls.sendCode).toHaveLength(2));
    expect(screen.queryByText('Este código expirou.')).toBeNull();
    expect(codeInput().value).toBe('');
  });

  it('tentativas esgotadas: trava e conta o tempo', async () => {
    const whatsapp = createFakeWhatsapp({
      confirm: { status: 'locked', retryAfterSeconds: 15 * 60 },
    });
    const { user } = await toCode(whatsapp);

    await user.type(codeInput(), '111111{Enter}');
    expect(await screen.findByText('Muitas tentativas erradas.')).toBeTruthy();
    expect(screen.getByText(/espere 15 minutos para pedir outro código/)).toBeTruthy();
    expect(screen.getByText('Liberado em 15:00')).toBeTruthy();
    expect(codeInput().disabled).toBe(true);
    expect(confirm().disabled).toBe(true);
  });

  it('"Voltar" reabre as perguntas com as respostas e "Trocar número" volta ao número', async () => {
    const { user } = await toCode(createFakeWhatsapp());
    await user.click(screen.getByRole('button', { name: 'Trocar número' }));
    const phone = (await screen.findByLabelText('Seu número')) as HTMLInputElement;
    expect(phone.value).toBe('(11) 98765-4321');

    await user.click(screen.getByRole('button', { name: 'Voltar' }));
    await screen.findByRole('heading', { name: /Duas perguntas rápidas/ });
    expect((screen.getByRole('radio', { name: 'Lovable' }) as HTMLInputElement).checked).toBe(true);
  });
});

describe('regras sem tela', () => {
  it('`next` só aceita caminho de dentro do painel', () => {
    expect(safeNext('/webhooks')).toBe('/webhooks');
    expect(safeNext('/conta/perfil?aba=1')).toBe('/conta/perfil?aba=1');
    expect(safeNext('//fora.example.test')).toBeNull();
    expect(safeNext('/\\fora.example.test')).toBeNull();
    expect(safeNext('https://fora.example.test')).toBeNull();
    expect(safeNext('/entrar?next=/entrar')).toBeNull();
    expect(safeNext('/\t/fora.example.test')).toBeNull();
    expect(safeNext('/\n/fora.example.test')).toBeNull();
    expect(safeNext(null)).toBeNull();
  });

  it('e-mail: aceita o normal e explica o que falta', () => {
    expect(emailProblem(` ${EMAIL} `)).toBeNull();
    expect(emailProblem('')).toBe('Digite seu e-mail para receber o link.');
    expect(emailProblem('rafaela')).toMatch(/não parece completo/);
    expect(emailProblem('rafaela@clinica')).toBe('Falta o final do endereço, por exemplo .com.br.');
    expect(emailProblem('a@sub.yopmail.com')).toMatch(/temporário/);
  });

  it('telefone: formata enquanto digita e recusa fixo', () => {
    expect(formatPhone('')).toBe('');
    expect(formatPhone('11')).toBe('(11');
    expect(formatPhone('119876')).toBe('(11) 9876');
    expect(formatPhone('1134567890')).toBe('(11) 3456-7890');
    expect(formatPhone('11987654321')).toBe('(11) 98765-4321');
    expect(nationalDigits('+55 (11) 98765-4321')).toBe('11987654321');
    expect(displayPhone('11987654321')).toBe('+55 11 98765-4321');
    expect(phoneProblem('11987654321')).toBeNull();
    expect(phoneProblem('1198765')).toMatch(/com DDD/);
    expect(phoneProblem('1134567890')).toMatch(/fixo/);
  });

  it('tempo: relógio e espera em linguagem de gente', () => {
    expect(clock(45)).toBe('0:45');
    expect(clock(872)).toBe('14:32');
    expect(humanWait(240)).toBe('4 minutos');
    expect(humanWait(60)).toBe('1 minuto');
    expect(humanWait(30)).toBe('30 segundos');
  });
});
