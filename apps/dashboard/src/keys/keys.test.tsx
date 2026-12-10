import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MODE_STORAGE_KEY, type Mode, PROJECT_STORAGE_KEY, shellRoutes } from '../shell';
import {
  createFakeSession,
  fakeLiveWorkspace,
  fakeMe,
  fakeSandboxWorkspace,
} from '../shell/testing/fakes';
import { KEY_TOOLS, keyNameProblem } from './content';
import { ago, dayMonth, daysSince, plusDays, remaining } from './format';
import { KeysRequestError } from './http';
import { Keys } from './Keys';
import {
  createFakeKeys,
  type FakeKeys,
  type FakeKeysOptions,
  fakeLiveKeys,
  fakeTestKeys,
} from './testing/fakes';

const NOW = new Date('2026-12-10T14:31:00.000Z');
const now = () => NOW;

interface OpenOptions extends FakeKeysOptions {
  readonly mode?: Mode;
  /** `all` junta os projetos; padrão: o primeiro projeto. */
  readonly project?: string;
  readonly suspended?: boolean;
}

function open(options: OpenOptions = {}) {
  const { mode = 'live', project, suspended, ...fakeOptions } = options;
  localStorage.setItem(MODE_STORAGE_KEY, mode);
  if (project) localStorage.setItem(PROJECT_STORAGE_KEY, project);
  const api: FakeKeys = createFakeKeys({ now, ...fakeOptions });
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
      pages: { keys: <Keys api={api} now={now} /> },
    }),
    { initialEntries: ['/keys'] },
  );
  render(<RouterProvider router={router} />);
  return { api, user: userEvent.setup() };
}

const row = async (name: string): Promise<HTMLElement> => {
  const item = (await screen.findByText(name)).closest('li');
  if (!item) throw new Error(`A linha "${name}" não está na lista.`);
  return item;
};

/** Nada do que a tela guarda no navegador pode conter a key. */
function expectNotStored(secret: string): void {
  const stored = [localStorage, sessionStorage]
    .flatMap((storage) => Object.keys(storage).map((key) => `${key}=${storage.getItem(key)}`))
    .join('\n');
  expect(stored).not.toContain(secret);
  expect(window.location.href).not.toContain(secret);
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
});
afterEach(cleanup);

describe('carregando e erro (keys.html, quadro 05)', () => {
  it('mostra esqueletos enquanto a lista não chega', async () => {
    const { api } = open({ keys: fakeLiveKeys(NOW), holdList: true });

    expect(await screen.findByRole('status', { name: 'Carregando as keys' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Nova key' })).toBeNull();

    api.release();
    expect(await screen.findByText('Produção · Vercel')).toBeTruthy();
    expect(screen.queryByRole('status', { name: 'Carregando as keys' })).toBeNull();
  });

  it('avisa quando a lista falha e tenta de novo', async () => {
    const { api, user } = open({ keys: fakeLiveKeys(NOW), failList: 1 });

    const alert = await screen.findByRole('alert');
    expect(within(alert).getByText('Não conseguimos carregar suas keys')).toBeTruthy();
    expect(within(alert).getByText('Confira a internet e tente de novo.')).toBeTruthy();

    await user.click(within(alert).getByRole('button', { name: 'Tentar de novo' }));
    expect(await screen.findByText('Produção · Vercel')).toBeTruthy();
    expect(api.calls.list).toBe(2);
  });

  it('mostra o texto da API quando ela explica o erro', async () => {
    open({
      failList: true,
      listError: new KeysRequestError(400, {
        code: 'validation_failed',
        detail: 'O filtro `mode` precisa ser `test` ou `live`.',
      }),
    });
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('O filtro mode precisa ser test ou live.');
    expect(alert.querySelectorAll('code').length).toBe(3);
  });
});

describe('lista (quadro 01 e folha S1)', () => {
  it('agrupa por projeto quando o seletor está em todos os projetos', async () => {
    open({ keys: fakeLiveKeys(NOW), project: 'all' });
    await screen.findByText('Produção · Vercel');

    expect(screen.getByRole('heading', { name: 'API keys' })).toBeTruthy();
    expect(
      screen.getByText(
        'Cada key dá acesso a um projeto. Fica no servidor do seu app, nunca no navegador.',
      ),
    ).toBeTruthy();
    const groups = screen.getAllByRole('region').map((region) => region.getAttribute('aria-label'));
    expect(groups).toEqual(['Meu projeto', 'Agendamentos', 'Pós-consulta']);
    const agenda = screen.getByRole('region', { name: 'Agendamentos' });
    expect(within(agenda).getAllByRole('listitem').length).toBe(2);
    expect(
      screen.getByText('Mostrando keys de produção · as de teste ficam no modo Teste'),
    ).toBeTruthy();
  });

  it('com um projeto escolhido, mostra só as keys dele, sem título de grupo', async () => {
    const { api } = open({ keys: fakeLiveKeys(NOW) });
    await screen.findByText('Produção · Vercel');

    expect(screen.queryByText('Lovable · app de agendamentos')).toBeNull();
    expect(screen.queryByRole('heading', { name: 'Meu projeto' })).toBeNull();
    expect(api.calls.list).toBe(1);
  });

  it('cada linha traz o começo da key, o último uso e os avisos', async () => {
    open({ keys: fakeLiveKeys(NOW), project: 'all' });

    const vercel = await row('Produção · Vercel');
    expect(within(vercel).getByText('zp_live_7Kx2…')).toBeTruthy();
    expect(vercel.querySelector('.used')?.textContent).toBe('Usada há 3 min · 2 IPs');
    expect(vercel.querySelector('.sub')?.textContent).toMatch(/^Criada em \d{2}\/\d{2}$/);

    const parada = await row('Edge Function do Supabase — backup do webhook de pedidos');
    expect(parada.querySelector('.used')?.textContent).toMatch(
      /^Última vez em \d{2}\/\d{2}Sem uso há 61 dias$/,
    );

    const bloqueada = await row('Lovable · app de agendamentos');
    expect(within(bloqueada).getByText('Bloqueada no navegador · 12 hoje')).toBeTruthy();
    expect(bloqueada.textContent).toContain('Recusamos 12 chamadas desta key');
    expect(within(bloqueada).getByText('browser_requests_blocked')).toBeTruthy();

    const antiga = await row('Lovable · app de agendamentos (antiga)');
    expect(antiga.querySelector('.used')?.textContent).toBe(
      'Para de valer em 18 h · usada há 20 min',
    );

    const n8n = await row('n8n · automação de lembretes');
    expect(n8n.querySelector('.used')?.textContent).toBe('Usada há 2 dias pelo n8n');
  });

  it('key revogada fica em cinza, com a data de saída e sem menu', async () => {
    const keys = fakeLiveKeys(NOW);
    open({ keys, project: 'all' });

    const revogada = await row('Bot de teste antigo');
    const revokedAt = keys.find((key) => key.id === 'key_fake_bot')?.revokedAt ?? '';
    expect(revogada.querySelector('.k')?.className).toBe('k off');
    expect(revogada.querySelector('.sub')?.textContent).toBe(
      `Revogada em ${dayMonth(revokedAt, NOW)}`,
    );
    expect(revogada.querySelector('.used')?.textContent).toBe(
      `Sai da lista em ${dayMonth(plusDays(revokedAt, 30), NOW)}`,
    );
    expect(within(revogada).queryByRole('button')).toBeNull();
  });

  it('o menu da key abre pelo teclado e deixa o destrutivo por último', async () => {
    const { user } = open({ keys: fakeLiveKeys(NOW) });
    const vercel = await row('Produção · Vercel');
    const trigger = within(vercel).getByRole('button', { name: 'Ações da key Produção · Vercel' });

    await user.click(trigger);
    const menu = within(vercel).getByRole('menu');
    expect(
      within(menu)
        .getAllByRole('menuitem')
        .map((item) => item.textContent),
    ).toEqual(['Renomear', 'Trocar key', 'Revogar agora']);
    expect(document.activeElement?.textContent).toBe('Renomear');

    await user.keyboard('{Escape}');
    expect(within(vercel).queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it('sem rota de renomear e de trocar na API, o menu só oferece revogar', async () => {
    const { user } = open({ keys: fakeLiveKeys(NOW), extras: false });
    const vercel = await row('Produção · Vercel');

    await user.click(within(vercel).getByRole('button', { name: /Ações da key/ }));
    expect(
      within(vercel)
        .getAllByRole('menuitem')
        .map((item) => item.textContent),
    ).toEqual(['Revogar agora']);
  });

  it('conta suspensa: a nota explica que a API está pausada', async () => {
    open({ keys: fakeLiveKeys(NOW), suspended: true });
    await screen.findByText('Produção · Vercel');
    expect(screen.getByText('API pausada por falta de pagamento.')).toBeTruthy();
  });
});

describe('sem key de produção (quadro 04)', () => {
  it('explica a diferença e abre a criação já em Produção', async () => {
    const { user } = open({ keys: fakeTestKeys(NOW) });

    expect(
      await screen.findByRole('heading', { name: 'Crie sua primeira key de produção' }),
    ).toBeTruthy();
    expect(screen.getByText(/A key de teste continua valendo no modo Teste\./)).toBeTruthy();

    await user.click(screen.getByRole('button', { name: 'Criar key de produção' }));
    const dialog = screen.getByRole('dialog', { name: 'Nova key' });
    expect(
      (within(dialog).getByRole('radio', { name: /Produção/ }) as HTMLInputElement).checked,
    ).toBe(true);
  });
});

describe('primeira vez no teste (quadro 02)', () => {
  it('cria a key de teste e mostra a key inteira uma única vez, com os atalhos', async () => {
    const { api, user } = open({ mode: 'test' });

    expect(await screen.findByRole('heading', { name: 'Crie sua key de teste' })).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Criar key de teste' }));

    const card = await screen.findByRole('region', { name: 'Sua key de teste' });
    const secret = api.secrets()[0] ?? '';
    expect(secret).toMatch(/^zp_test_/);
    expect(within(card).getByText(secret)).toBeTruthy();
    expect(
      within(card).getByText('Guarde agora: depois desta tela só mostramos o começo dela.'),
    ).toBeTruthy();
    expect(
      screen.getByText('Use esta key para testar à vontade. Ela não envia mensagens de verdade.'),
    ).toBeTruthy();
    expect(api.all()[0]).toMatchObject({ projectId: 'proj_fake_padrao', mode: 'test' });

    await user.click(within(card).getByRole('button', { name: 'Copiar' }));
    expect(await navigator.clipboard.readText()).toBe(secret);
    expect(await within(card).findByText('Copiado')).toBeTruthy();

    // O atalho copia o prompt, e o prompt não leva a key.
    await user.click(within(card).getByRole('button', { name: 'Colar no Lovable' }));
    const prompt = await navigator.clipboard.readText();
    expect(prompt).toBe(KEY_TOOLS[0]?.prompt);
    expect(prompt).not.toContain(secret);
    expect(await within(card).findByText(/Prompt copiado\. Cole no Lovable/)).toBeTruthy();

    expectNotStored(secret);
    await user.click(within(card).getByRole('button', { name: 'Já copiei' }));

    const created = await row('Key de teste');
    expect(within(created).getByText(`${secret.slice(0, 12)}…`)).toBeTruthy();
    expect(document.body.textContent).not.toContain(secret);
    expect(
      screen.getByText('Mostrando keys de teste · as de produção ficam no modo Produção'),
    ).toBeTruthy();
    expectNotStored(secret);
  });

  it('se a criação falha, o erro aparece no lugar e dá para tentar de novo', async () => {
    const { user } = open({ mode: 'test', failCreate: true });
    await user.click(await screen.findByRole('button', { name: 'Criar key de teste' }));
    expect((await screen.findByRole('alert')).textContent).toBe(
      'Não conseguimos criar a key. Tente de novo.',
    );
    expect(screen.getByRole('button', { name: 'Criar key de teste' })).toBeTruthy();
  });
});

describe('nova key e revelação única (folha S2 e quadro 03)', () => {
  it('pede nome, projeto e tipo, e mostra a key criada num modal que só fecha em "Já copiei"', async () => {
    const { api, user } = open({ keys: fakeLiveKeys(NOW), project: 'all' });
    await screen.findByText('Produção · Vercel');

    await user.click(screen.getByRole('button', { name: 'Nova key' }));
    const dialog = screen.getByRole('dialog', { name: 'Nova key' });
    const name = within(dialog).getByRole('textbox', { name: 'Nome' });
    expect(document.activeElement).toBe(name);

    // Sem nome, não cria.
    await user.click(within(dialog).getByRole('button', { name: 'Criar key' }));
    expect(within(dialog).getByRole('alert').textContent).toBe(
      'Dê um nome para saber onde esta key está sendo usada.',
    );
    expect(api.calls.create).toBe(0);

    await user.type(name, 'Produção · Railway');
    await user.selectOptions(
      within(dialog).getByRole('combobox', { name: 'Projeto' }),
      'Agendamentos',
    );
    await user.click(within(dialog).getByRole('button', { name: 'Criar key' }));

    const reveal = await screen.findByRole('dialog', { name: 'Key criada: Produção · Railway' });
    const secret = api.secrets()[0] ?? '';
    expect(secret).toMatch(/^zp_live_/);
    expect(within(reveal).getByText(secret)).toBeTruthy();
    expect(
      within(reveal).getByText(
        'Projeto Agendamentos · produção. Copie agora: por segurança, depois só mostramos o começo.',
      ),
    ).toBeTruthy();
    expect(
      within(reveal).getByText('Ela envia mensagens reais. Guarde como secret no servidor.'),
    ).toBeTruthy();
    expect(api.all()[0]).toMatchObject({ projectId: 'proj_fake_agenda', mode: 'live' });

    // Esc não fecha: a key some para sempre quando o modal fecha.
    await user.keyboard('{Escape}');
    expect(screen.getByRole('dialog', { name: 'Key criada: Produção · Railway' })).toBeTruthy();

    await user.click(within(reveal).getByRole('button', { name: 'Copiar' }));
    expect(await navigator.clipboard.readText()).toBe(secret);

    await user.click(within(reveal).getByRole('button', { name: 'Já copiei' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.body.textContent).not.toContain(secret);
    const created = await row('Produção · Railway');
    expect(within(created).getByText(`${secret.slice(0, 12)}…`)).toBeTruthy();
    expect(created.querySelector('.used')?.textContent).toBe('Nunca usada');
    expectNotStored(secret);
  });

  it('key de teste criada pelo modal avisa que não envia de verdade', async () => {
    const { user } = open({ keys: fakeLiveKeys(NOW) });
    await screen.findByText('Produção · Vercel');
    await user.click(screen.getByRole('button', { name: 'Nova key' }));
    const dialog = screen.getByRole('dialog', { name: 'Nova key' });
    await user.type(within(dialog).getByRole('textbox', { name: 'Nome' }), 'Sandbox local');
    await user.click(within(dialog).getByRole('radio', { name: /Teste/ }));
    await user.click(within(dialog).getByRole('button', { name: 'Criar key' }));

    const reveal = await screen.findByRole('dialog', { name: 'Key criada: Sandbox local' });
    expect(reveal.textContent).toContain('Projeto Meu projeto · teste.');
    expect(reveal.textContent).toContain('Ela não envia mensagens de verdade.');
    await user.click(within(reveal).getByRole('button', { name: 'Já copiei' }));
    // A lista é a de produção: a key de teste não entra nela.
    expect(screen.queryByText('Sandbox local')).toBeNull();
  });

  it('mostra o erro da API e deixa cancelar', async () => {
    const { user } = open({
      keys: fakeLiveKeys(NOW),
      failCreate: new KeysRequestError(422, {
        code: 'validation_failed',
        detail: 'O projeto já tem 20 keys ativas, o máximo permitido.',
        hint: 'Revogue as keys sem uso deste projeto antes de criar outra.',
      }),
    });
    await screen.findByText('Produção · Vercel');
    await user.click(screen.getByRole('button', { name: 'Nova key' }));
    const dialog = screen.getByRole('dialog', { name: 'Nova key' });
    await user.type(within(dialog).getByRole('textbox', { name: 'Nome' }), 'Mais uma');
    await user.click(within(dialog).getByRole('button', { name: 'Criar key' }));

    expect((await within(dialog).findByRole('alert')).textContent).toBe(
      'O projeto já tem 20 keys ativas, o máximo permitido. Revogue as keys sem uso deste projeto antes de criar outra.',
    );
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

describe('revogar com confirmação (folha S2)', () => {
  async function openRevoke(name: string, options: OpenOptions = {}) {
    const view = open({ keys: fakeLiveKeys(NOW), ...options });
    const item = await row(name);
    await view.user.click(within(item).getByRole('button', { name: `Ações da key ${name}` }));
    await view.user.click(within(item).getByRole('menuitem', { name: 'Revogar agora' }));
    return { ...view, dialog: screen.getByRole('dialog', { name: `Revogar "${name}"?` }) };
  }

  it('usada nas últimas 24 h: mostra o último uso e pede o nome', async () => {
    const { api, user, dialog } = await openRevoke('Produção · Vercel');

    expect(dialog.textContent).toContain(
      'Ela foi usada há 3 min por 2 IPs. Tudo que usa esta key para de funcionar agora e recebe erro 401.',
    );
    const confirm = within(dialog).getByRole('button', { name: 'Revogar agora' });
    expect((confirm as HTMLButtonElement).disabled).toBe(true);

    const field = within(dialog).getByRole('textbox', {
      name: 'Digite o nome da key para confirmar',
    });
    await user.type(field, 'Produção');
    expect((confirm as HTMLButtonElement).disabled).toBe(true);
    await user.type(field, ' · Vercel');
    expect((confirm as HTMLButtonElement).disabled).toBe(false);

    await user.click(confirm);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(api.calls.revoke).toBe(1);
    const revoked = await row('Produção · Vercel');
    expect(revoked.querySelector('.k')?.className).toBe('k off');
    expect(revoked.querySelector('.sub')?.textContent).toBe(
      `Revogada em ${dayMonth(NOW.toISOString(), NOW)}`,
    );
    expect(within(revoked).queryByRole('button')).toBeNull();
  });

  it('parada: confirmação simples', async () => {
    const name = 'Edge Function do Supabase — backup do webhook de pedidos';
    const { api, user, dialog } = await openRevoke(name);

    expect(dialog.textContent).toMatch(
      /Ela não é usada desde \d{2}\/\d{2}\. Chamadas com ela passam a receber erro 401\./,
    );
    expect(within(dialog).queryByRole('textbox')).toBeNull();
    await user.click(within(dialog).getByRole('button', { name: 'Revogar' }));

    await waitFor(() => expect(api.calls.revoke).toBe(1));
    expect((await row(name)).querySelector('.k')?.className).toBe('k off');
  });

  it('cancelar não revoga, e a falha aparece no modal', async () => {
    const name = 'Edge Function do Supabase — backup do webhook de pedidos';
    const { api, user, dialog } = await openRevoke(name, { failRevoke: true });

    await user.click(within(dialog).getByRole('button', { name: 'Revogar' }));
    expect((await within(dialog).findByRole('alert')).textContent).toBe(
      'Não conseguimos revogar a key. Tente de novo.',
    );
    await user.click(within(dialog).getByRole('button', { name: 'Cancelar' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(api.all().find((key) => key.name === name)?.status).toBe('active');
  });
});

describe('renomear e trocar (folha S2)', () => {
  it('renomear muda só o nome', async () => {
    const { api, user } = open({ keys: fakeLiveKeys(NOW) });
    const item = await row('Produção · Vercel');
    await user.click(within(item).getByRole('button', { name: /Ações da key/ }));
    await user.click(within(item).getByRole('menuitem', { name: 'Renomear' }));

    const dialog = screen.getByRole('dialog', { name: 'Renomear key' });
    expect(within(dialog).getByText('A key continua a mesma; nada muda no seu app.')).toBeTruthy();
    const field = within(dialog).getByRole('textbox', { name: 'Nome' });
    expect((field as HTMLInputElement).value).toBe('Produção · Vercel');
    await user.type(field, ' (loja nova)');
    await user.click(within(dialog).getByRole('button', { name: 'Salvar' }));

    const renamed = await row('Produção · Vercel (loja nova)');
    expect(within(renamed).getByText('zp_live_7Kx2…')).toBeTruthy();
    expect(api.calls.rename).toBe(1);
  });

  it('trocar cria a key nova, mostra uma vez e mantém a antiga por 24 h', async () => {
    const { api, user } = open({ keys: fakeLiveKeys(NOW) });
    const item = await row('Produção · Vercel');
    await user.click(within(item).getByRole('button', { name: /Ações da key/ }));
    await user.click(within(item).getByRole('menuitem', { name: 'Trocar key' }));

    const dialog = screen.getByRole('dialog', { name: 'Trocar "Produção · Vercel"?' });
    expect(dialog.textContent).toContain('A atual continua valendo por 24 h');
    await user.click(within(dialog).getByRole('button', { name: 'Criar key nova' }));

    const reveal = await screen.findByRole('dialog', { name: 'Key criada: Produção · Vercel' });
    const secret = api.secrets()[0] ?? '';
    expect(within(reveal).getByText(secret)).toBeTruthy();
    await user.click(within(reveal).getByRole('button', { name: 'Já copiei' }));

    const old = await row('Produção · Vercel (antiga)');
    expect(old.querySelector('.used')?.textContent).toBe('Para de valer em 24 h · usada há 3 min');
    expect(document.body.textContent).not.toContain(secret);
  });

  it('do modal de trocar dá para ir direto a revogar', async () => {
    const { user } = open({ keys: fakeLiveKeys(NOW) });
    const item = await row('Produção · Vercel');
    await user.click(within(item).getByRole('button', { name: /Ações da key/ }));
    await user.click(within(item).getByRole('menuitem', { name: 'Trocar key' }));
    await user.click(screen.getByRole('button', { name: 'Revogar agora' }));
    expect(screen.getByRole('dialog', { name: 'Revogar "Produção · Vercel"?' })).toBeTruthy();
  });
});

describe('Ferramentas de IA (D-94)', () => {
  it('a aba existe e fica vazia até a F5', async () => {
    const { user } = open({ keys: fakeLiveKeys(NOW) });
    await screen.findByText('Produção · Vercel');

    const tab = screen.getByRole('tab', { name: 'Ferramentas de IA' });
    expect(tab.getAttribute('aria-selected')).toBe('false');
    await user.click(tab);

    expect(tab.getAttribute('aria-selected')).toBe('true');
    expect(screen.getByRole('heading', { name: 'Nenhuma ferramenta conectada' })).toBeTruthy();
    expect(screen.queryByText('Produção · Vercel')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Nova key' })).toBeNull();

    await user.click(screen.getByRole('tab', { name: 'Keys' }));
    expect(screen.getByText('Produção · Vercel')).toBeTruthy();
  });
});

describe('textos e datas', () => {
  it('valida o nome da key', () => {
    expect(keyNameProblem('   ', 100)).toBe(
      'Dê um nome para saber onde esta key está sendo usada.',
    );
    expect(keyNameProblem('a'.repeat(101), 100)).toBe('O nome pode ter até 100 caracteres.');
    expect(keyNameProblem('Produção · Vercel', 100)).toBeNull();
  });

  it('nenhum prompt dos atalhos leva uma key', () => {
    for (const tool of KEY_TOOLS) expect(tool.prompt).not.toMatch(/zp_(test|live)_/);
  });

  it('fala o tempo em linguagem de gente', () => {
    const at = (ms: number) => new Date(NOW.getTime() - ms).toISOString();
    expect(ago(at(20_000), NOW)).toBe('agora');
    expect(ago(at(3 * 60_000), NOW)).toBe('há 3 min');
    expect(ago(at(60 * 60_000), NOW)).toBe('há 1 h');
    expect(ago(at(24 * 60 * 60_000), NOW)).toBe('há 1 dia');
    expect(ago(at(40 * 24 * 60 * 60_000), NOW)).toBeNull();
    expect(remaining(at(-18 * 60 * 60_000), NOW)).toBe('18 h');
    expect(remaining(at(-20 * 60_000), NOW)).toBe('20 min');
    expect(remaining(at(1000), NOW)).toBeNull();
    expect(daysSince(at(61 * 24 * 60 * 60_000), NOW)).toBe(61);
    expect(dayMonth('2025-06-02T15:00:00.000Z', NOW)).toBe('02/06/2025');
  });
});
