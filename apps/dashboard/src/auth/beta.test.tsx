// Entrada no beta fechado por convite (F2-16, D-97). As chamadas passam pelo `createAuthApi` e
// pelo `createSessionApi` de verdade, contra a API de auth falsa em memória, que segue as regras
// de `apps/api/src/invites` (status, recusa no `Zapet-Signup-Error`, `?error=signup_closed`).
import { readFileSync } from 'node:fs';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createSessionApi, shellRoutes } from '../shell';
import {
  createAuthApi,
  INVITE_CONSENT_VERSION,
  SIGNUP_ERROR_HEADER,
  SIGNUP_TERMS_VERSION,
  sinceLabel,
} from './api';
import type { Invite } from './cards';
import { Entrada, type EntradaServices } from './Entrada';
import { getAnswers } from './onboarding';
import {
  createFakeAuthServer,
  createFakeTurnstile,
  FAKE_API_URL,
  FAKE_GOOGLE_URL,
  type FakeAuthServer,
  type FakeAuthServerOptions,
  TURNSTILE_TEST_TOKEN,
} from './testing/fakes';

const ORIGIN = 'http://localhost';
const INVITED = 'convidada@exemplo.test';
const OTHER = 'outra.pessoa@exemplo.test';
const MEMBER = 'ja.tenho.conta@exemplo.test';
const TOKEN = 'tok_beta_valido';
const ORG_TOKEN = 'tok_org_clinica';
const ORG_INVITE: Invite = {
  inviterName: 'Rafael Mendes',
  organizationName: 'Clínica Sorriso',
  roleLabel: 'desenvolvedor',
  expiresLabel: '17/12',
};

function open(options: { at?: string; server?: FakeAuthServer; orgInvite?: Invite } = {}) {
  const server = options.server ?? createFakeAuthServer();
  const api = { baseUrl: FAKE_API_URL, fetch: server.fetch };
  const session = createSessionApi(api);
  const redirects: string[] = [];
  const services: EntradaServices = {
    session,
    auth: createAuthApi(api),
    turnstile: createFakeTurnstile(),
    origin: ORIGIN,
    redirect: (url) => redirects.push(url),
    ...(options.orgInvite && {
      invites: async (token: string) => (token === ORG_TOKEN ? (options.orgInvite ?? null) : null),
    }),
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
  return { server, user: userEvent.setup(), redirects };
}

/** Beta fechado com um convite para `INVITED` e uma conta antiga de `MEMBER`. */
const closedServer = (extra: Partial<FakeAuthServerOptions> = {}) =>
  createFakeAuthServer({
    signupOpen: false,
    betaInvites: [{ token: TOKEN, email: INVITED }],
    accounts: [MEMBER],
    ...extra,
  });

const pathOf = (url: string): string => {
  const parsed = new URL(url);
  return `${parsed.pathname}${parsed.search}`;
};

const emailInput = () => screen.findByLabelText('E-mail') as Promise<HTMLInputElement>;

/** Abre o último link do e-mail e reabre a tela para onde a API manda. */
function followLink(server: FakeAuthServer, email: string) {
  const sent = server.outbox.findLast((item) => item.to === email);
  if (!sent) throw new Error('nenhum link enviado');
  const back = pathOf(server.openLink(sent.url));
  cleanup();
  return { back, ...open({ server, at: back }) };
}

const lastRequest = (server: FakeAuthServer, path: string) =>
  server.requests.findLast((item) => item.path === path);

beforeEach(() => localStorage.clear());
afterEach(cleanup);

describe('cadastro aberto', () => {
  it('com a flag ligada, a Entrada é a de sempre: entra ou cria conta, sem convite', async () => {
    const server = createFakeAuthServer({ signupOpen: true });
    const { user } = open({ server });

    expect(await screen.findByRole('heading', { name: 'Entre ou crie sua conta' })).toBeTruthy();
    expect(screen.getByText('Primeira vez aqui? É o mesmo caminho.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Pedir convite' })).toBeNull();
    expect(lastRequest(server, '/auth/signup/status')?.query.get('invite')).toBeNull();

    await user.type(await emailInput(), OTHER);
    await user.click(screen.getByRole('button', { name: 'Enviar link de acesso' }));
    await screen.findByRole('heading', { name: 'Confira seu e-mail' });
    expect(lastRequest(server, '/auth/sign-in/magic-link')).toBeTruthy();
    expect(lastRequest(server, '/auth/signup/magic-link')).toBeUndefined();

    const { back } = followLink(server, OTHER);
    expect(back).toBe('/entrar');
    expect(await screen.findByRole('heading', { name: 'Duas perguntas rápidas.' })).toBeTruthy();
  });

  it('o link de convite com o cadastro aberto não muda nada', async () => {
    open({ server: createFakeAuthServer({ signupOpen: true }), at: `/entrar?convite=${TOKEN}` });
    expect(await screen.findByRole('heading', { name: 'Entre ou crie sua conta' })).toBeTruthy();
  });

  it('sem resposta do status, segue a Entrada de sempre (a API recusa se precisar)', async () => {
    open({ server: closedServer({ statusFail: true }) });
    expect(await screen.findByRole('heading', { name: 'Entre ou crie sua conta' })).toBeTruthy();
  });
});

describe('sem convite', () => {
  it('o card de entrar avisa do beta fechado e oferece o "Pedir convite"', async () => {
    const { user } = open({ server: closedServer() });

    expect(await screen.findByRole('heading', { name: 'Entre na sua conta' })).toBeTruthy();
    expect(
      screen.getByText('O Zapet está em beta fechado: conta nova só com convite.'),
    ).toBeTruthy();
    expect(screen.queryByText('Primeira vez aqui? É o mesmo caminho.')).toBeNull();

    await user.click(screen.getByRole('button', { name: 'Pedir convite' }));
    expect(
      await screen.findByRole('heading', { name: 'O Zapet está em beta fechado' }),
    ).toBeTruthy();
  });

  it('e-mail sem convite: o link chega, mas a volta com `signup_closed` mostra o beta fechado', async () => {
    const server = closedServer();
    const { user } = open({ server });
    await user.type(await emailInput(), OTHER);
    await user.click(screen.getByRole('button', { name: 'Enviar link de acesso' }));
    await screen.findByRole('heading', { name: 'Confira seu e-mail' });

    const { back } = followLink(server, OTHER);
    expect(new URL(back, ORIGIN).searchParams.get('error')).toBe('signup_closed');
    expect(server.currentUser()).toBeNull();

    // A mensagem certa, e não o "Este link não vale mais" de link expirado.
    expect(
      await screen.findByRole('heading', { name: 'O Zapet está em beta fechado' }),
    ).toBeTruthy();
    expect(screen.getByText(/Só cria conta quem recebeu convite\. Peça o seu/)).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Este link não vale mais' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Pedir convite' })).toBeTruthy();
  });

  it('a volta do Google com `signup_closed` também mostra o beta fechado', async () => {
    open({ server: closedServer(), at: '/entrar?via=google&error=signup_closed' });
    expect(
      await screen.findByRole('heading', { name: 'O Zapet está em beta fechado' }),
    ).toBeTruthy();
    expect(screen.queryByText(/Não deu para entrar com o Google/)).toBeNull();
  });

  it('quem já tem conta entra normalmente com o cadastro fechado', async () => {
    const server = closedServer();
    const { user } = open({ server });
    await user.type(await emailInput(), MEMBER);
    await user.click(screen.getByRole('button', { name: 'Enviar link de acesso' }));
    await screen.findByRole('heading', { name: 'Confira seu e-mail' });
    followLink(server, MEMBER);
    expect(await screen.findByText('Início aberto')).toBeTruthy();
  });

  it('removido do time (sem convite do beta): o aceite não vira conta e o card explica', async () => {
    const REMOVED = 'saiu.do.time@exemplo.test';
    const server = closedServer({ identities: [REMOVED] });
    const { user } = open({ server });
    await user.type(await emailInput(), REMOVED);
    await user.click(screen.getByRole('button', { name: 'Enviar link de acesso' }));
    await screen.findByRole('heading', { name: 'Confira seu e-mail' });
    const second = followLink(server, REMOVED);
    await second.user.click(await screen.findByRole('radio', { name: /Agente de IA/ }));
    await second.user.click(screen.getByRole('radio', { name: 'Lovable' }));
    await second.user.click(screen.getByRole('checkbox', { name: /Li e aceito os termos de uso/ }));
    await second.user.click(screen.getByRole('button', { name: 'Continuar' }));
    expect(
      await screen.findByRole('heading', { name: 'Você não faz parte de um time no Zapet' }),
    ).toBeTruthy();
    expect(server.currentUser()?.accepted).toBeNull();
    expect((await emailInput()).value).toBe(REMOVED);
  });

  it('"Entrar com seu e-mail" volta do card de beta fechado para o de entrar', async () => {
    const { user } = open({ server: closedServer(), at: '/entrar?error=signup_closed' });
    await user.click(await screen.findByRole('button', { name: 'Entrar com seu e-mail' }));
    expect(await screen.findByRole('heading', { name: 'Entre na sua conta' })).toBeTruthy();
  });
});

describe('convite do beta', () => {
  it('cria a conta pelo link do convite: aceite, `invite_token`, perguntas e Início', async () => {
    const server = closedServer();
    const { user } = open({ server, at: `/entrar?convite=${TOKEN}` });

    expect(
      await screen.findByRole('heading', { name: 'Seu convite para o beta chegou' }),
    ).toBeTruthy();
    expect(lastRequest(server, '/auth/signup/status')?.query.get('invite')).toBe(TOKEN);

    // Clickwrap: sem o aceite, nem pede o link.
    await user.type(await emailInput(), INVITED);
    await user.click(screen.getByRole('button', { name: 'Criar conta com o link' }));
    expect(await screen.findByText('Falta aceitar os termos para criar a conta.')).toBeTruthy();
    expect(lastRequest(server, '/auth/signup/magic-link')).toBeUndefined();

    const terms = screen.getByRole('checkbox', {
      name: /Li e aceito os termos de uso/,
    }) as HTMLInputElement;
    expect(terms.checked).toBe(false);
    await user.click(terms);
    expect(screen.queryByText('Falta aceitar os termos para criar a conta.')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Criar conta com o link' }));
    await screen.findByRole('heading', { name: 'Confira seu e-mail' });

    expect(lastRequest(server, '/auth/signup/magic-link')?.body).toEqual({
      email: INVITED,
      terms_accepted: true,
      terms_version: SIGNUP_TERMS_VERSION,
      turnstile_token: TURNSTILE_TEST_TOKEN,
      callback_url: `${ORIGIN}/entrar?convite=${TOKEN}`,
      invite_token: TOKEN,
    });

    // A conta nasce com o aceite; as duas perguntas vêm sem a caixa dos termos.
    const second = followLink(server, INVITED);
    expect(server.currentUser()?.accepted).not.toBeNull();
    expect(server.betaInvites[0]?.status).toBe('used');
    expect(await screen.findByRole('heading', { name: 'Duas perguntas rápidas.' })).toBeTruthy();
    expect(screen.queryByRole('checkbox', { name: /Li e aceito/ })).toBeNull();
    await second.user.click(screen.getByRole('radio', { name: /Agente de IA/ }));
    await second.user.click(screen.getByRole('radio', { name: 'Lovable' }));
    await second.user.click(screen.getByRole('button', { name: 'Continuar' }));
    expect(await screen.findByText('Início aberto')).toBeTruthy();
    expect(getAnswers()).toEqual({ building: 'ai_agent', tool: 'lovable' });
    // Os termos já estavam aceitos: não grava de novo.
    expect(lastRequest(server, '/auth/terms')).toBeUndefined();
  });

  it('convite de outro e-mail: recusa no campo, pelo `Zapet-Signup-Error`, sem mandar link', async () => {
    const server = closedServer();
    const { user } = open({ server, at: `/entrar?convite=${TOKEN}` });
    await user.click(await screen.findByRole('checkbox', { name: /Li e aceito/ }));
    await user.type(await emailInput(), OTHER);
    await user.click(screen.getByRole('button', { name: 'Criar conta com o link' }));

    expect(
      await screen.findByText(
        'Este convite é para outro e-mail. Use o e-mail que recebeu o convite.',
      ),
    ).toBeTruthy();
    expect((await emailInput()).getAttribute('aria-invalid')).toBe('true');
    expect(server.outbox).toHaveLength(0);
    const response = await server.fetch(`${FAKE_API_URL}/auth/signup/magic-link`, {
      method: 'POST',
      body: JSON.stringify(lastRequest(server, '/auth/signup/magic-link')?.body),
    });
    expect(response.headers.get(SIGNUP_ERROR_HEADER)).toBe('invite_email_mismatch');

    // Trocar para o e-mail certo segue normal.
    const input = await emailInput();
    await user.clear(input);
    await user.type(input, INVITED);
    await user.click(screen.getByRole('button', { name: 'Criar conta com o link' }));
    expect(await screen.findByRole('heading', { name: 'Confira seu e-mail' })).toBeTruthy();
  });

  it('Google pelo convite: manda o `invite_token` e o aceite, e a volta de outra conta avisa', async () => {
    const server = closedServer();
    const { user, redirects } = open({ server, at: `/entrar?convite=${TOKEN}` });
    await user.click(await screen.findByRole('checkbox', { name: /Li e aceito/ }));
    await user.click(screen.getByRole('button', { name: 'Continuar com Google' }));
    await waitFor(() => expect(redirects).toEqual([FAKE_GOOGLE_URL]));
    expect(lastRequest(server, '/auth/signup/google')?.body).toEqual({
      terms_accepted: true,
      terms_version: SIGNUP_TERMS_VERSION,
      turnstile_token: TURNSTILE_TEST_TOKEN,
      callback_url: `${ORIGIN}/entrar?convite=${TOKEN}&via=google`,
      invite_token: TOKEN,
    });
    cleanup();

    // Entrou no Google com outra conta: a conta não nasce e a API volta com `signup_closed`.
    open({ server, at: `/entrar?convite=${TOKEN}&via=google&error=signup_closed` });
    expect(
      await screen.findByRole('heading', { name: 'Seu convite para o beta chegou' }),
    ).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toContain('Este convite é para outro e-mail.');
  });

  it('o Google também pede o aceite antes de sair da tela', async () => {
    const server = closedServer();
    const { user, redirects } = open({ server, at: `/entrar?convite=${TOKEN}` });
    await user.click(await screen.findByRole('button', { name: 'Continuar com Google' }));
    expect(await screen.findByText('Falta aceitar os termos para criar a conta.')).toBeTruthy();
    expect(redirects).toEqual([]);
    expect(lastRequest(server, '/auth/signup/google')).toBeUndefined();
  });
});

describe('convite inválido ou usado', () => {
  it.each([
    ['used', 'já usado'],
    ['expired', 'vencido'],
    ['revoked', 'reemitido'],
  ] as const)(
    'link %s (%s): "Este convite não vale mais", com o "Pedir convite"',
    async (status, _label) => {
      open({
        server: closedServer({ betaInvites: [{ token: TOKEN, email: INVITED, status }] }),
        at: `/entrar?convite=${TOKEN}`,
      });
      expect(
        await screen.findByRole('heading', { name: 'Este convite não vale mais' }),
      ).toBeTruthy();
      expect(screen.getByRole('button', { name: 'Pedir convite' })).toBeTruthy();
      expect(screen.getByRole('button', { name: 'Entrar com seu e-mail' })).toBeTruthy();
    },
  );

  it('link que não existe também não vale', async () => {
    open({ server: closedServer(), at: '/entrar?convite=tok_inventado' });
    expect(await screen.findByRole('heading', { name: 'Este convite não vale mais' })).toBeTruthy();
  });

  it('convite reemitido depois de a tela abrir: a recusa `invite_invalid` troca o card', async () => {
    const server = closedServer();
    const { user } = open({ server, at: `/entrar?convite=${TOKEN}` });
    await user.click(await screen.findByRole('checkbox', { name: /Li e aceito/ }));
    await user.type(await emailInput(), INVITED);
    const invite = server.betaInvites[0];
    if (invite) invite.status = 'revoked';
    await user.click(screen.getByRole('button', { name: 'Criar conta com o link' }));

    expect(await screen.findByRole('heading', { name: 'Este convite não vale mais' })).toBeTruthy();
    expect((await emailInput()).value).toBe(INVITED);
    expect(server.outbox).toHaveLength(0);
  });
});

describe('convite para uma organização (quadro 07)', () => {
  it('o mesmo `?convite=` de organização não vira "convite do beta inválido"', async () => {
    const server = closedServer();
    const { user } = open({ server, at: `/entrar?convite=${ORG_TOKEN}`, orgInvite: ORG_INVITE });

    expect(
      await screen.findByRole('heading', { name: 'Entre para aceitar o convite' }),
    ).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Este convite não vale mais' })).toBeNull();
    expect(screen.queryByRole('checkbox', { name: /Li e aceito/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Pedir convite' })).toBeNull();

    // Quem já tem conta entra pelo login de sempre, não pelas rotas de cadastro do beta.
    await user.type(await emailInput(), MEMBER);
    await user.click(screen.getByRole('button', { name: 'Enviar link de acesso' }));
    await screen.findByRole('heading', { name: 'Confira seu e-mail' });
    expect(lastRequest(server, '/auth/sign-in/magic-link')).toBeTruthy();
    expect(lastRequest(server, '/auth/signup/magic-link')).toBeUndefined();
  });
});

describe('pedir convite', () => {
  it('grava na lista de espera e mostra o pedido enviado', async () => {
    const server = closedServer();
    const { user } = open({ server, at: '/entrar?error=signup_closed' });
    await user.type(await emailInput(), OTHER);

    // Sem o aceite, não envia.
    await user.click(screen.getByRole('button', { name: 'Pedir convite' }));
    expect(await screen.findByText('Marque o aceite para a gente poder te avisar.')).toBeTruthy();
    expect(lastRequest(server, '/auth/signup/request-invite')).toBeUndefined();

    await user.click(
      screen.getByRole('checkbox', { name: /Aceito receber e-mails do Zapet sobre o beta/ }),
    );
    await user.click(screen.getByRole('button', { name: 'Pedir convite' }));

    expect(await screen.findByRole('heading', { name: 'Pedido anotado' })).toBeTruthy();
    expect(screen.getByText(OTHER)).toBeTruthy();
    expect(lastRequest(server, '/auth/signup/request-invite')?.body).toEqual({
      email: OTHER,
      consent: true,
      consent_version: INVITE_CONSENT_VERSION,
      turnstile_token: TURNSTILE_TEST_TOKEN,
    });
    expect(server.waitlist.has(OTHER)).toBe(true);

    await user.click(screen.getByRole('button', { name: 'Entrar' }));
    expect(await screen.findByRole('heading', { name: 'Entre na sua conta' })).toBeTruthy();
  });

  it('quem já estava na lista vê desde quando', async () => {
    const joinedAt = '2026-12-02T13:00:00.000Z';
    const { user } = open({
      server: closedServer({ waitlist: { [OTHER]: joinedAt } }),
      at: '/entrar?error=signup_closed',
    });
    await user.type(await emailInput(), OTHER);
    await user.click(screen.getByRole('checkbox', { name: /Aceito receber e-mails/ }));
    await user.click(screen.getByRole('button', { name: 'Pedir convite' }));

    expect(await screen.findByRole('heading', { name: 'Você já está na lista' })).toBeTruthy();
    expect(screen.getByText(/Seu pedido é de 02\/12/)).toBeTruthy();
  });

  it('e-mail incompleto: erro no campo, sem chamar a API', async () => {
    const server = closedServer();
    const { user } = open({ server, at: '/entrar?error=signup_closed' });
    await user.type(await emailInput(), 'outra.pessoa@exemplo');
    await user.click(screen.getByRole('button', { name: 'Pedir convite' }));
    expect((await emailInput()).getAttribute('aria-invalid')).toBe('true');
    expect(lastRequest(server, '/auth/signup/request-invite')).toBeUndefined();
  });
});

describe('contrato com a API', () => {
  const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');

  // Quando o #145 (F4-09) entrar, a versão passa a vir de `@zapet/contracts` (ver `legal.ts`) e
  // este teste deixa de ser preciso.
  it('a versão dos termos do cadastro é a vigente na API', () => {
    expect(read('../../../api/src/auth/terms.ts')).toContain(
      `CURRENT_TERMS_VERSION = '${SIGNUP_TERMS_VERSION}'`,
    );
  });

  it('a versão do aceite do "Pedir convite" é a da lista de espera', () => {
    expect(read('../../../api/src/waitlist/routes.ts')).toContain(
      `WAITLIST_CONSENT_VERSION = '${INVITE_CONSENT_VERSION}'`,
    );
  });

  it('o header da recusa é o mesmo da API', () => {
    expect(read('../../../api/src/invites/gate.ts')).toContain(
      `SIGNUP_ERROR_HEADER = '${SIGNUP_ERROR_HEADER}'`,
    );
  });

  it('a data da lista sai no fuso de São Paulo', () => {
    expect(sinceLabel('2026-12-03T01:00:00Z')).toBe('02/12');
    expect(sinceLabel('lixo')).toBe('');
  });
});
