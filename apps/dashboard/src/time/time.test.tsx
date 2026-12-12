import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { TeamRole } from '@zapet/contracts';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { shellRoutes } from '../shell';
import { createFakeSession, fakeLiveWorkspace, fakeMe } from '../shell/testing/fakes';
import { createTimeApi, TimeRequestError } from './http';
import { inviteFromPreview } from './invite';
import { Time } from './Time';
import { createFakeTime, type FakeTimeOptions } from './testing/fakes';

function open(options: FakeTimeOptions & { readonly role?: TeamRole } = {}) {
  const api = createFakeTime(options);
  const me =
    options.role && fakeMe.account
      ? { ...fakeMe, account: { ...fakeMe.account, role: options.role } }
      : fakeMe;
  const router = createMemoryRouter(
    shellRoutes({
      services: {
        session: createFakeSession({ me }),
        loadWorkspace: async () => fakeLiveWorkspace,
      },
      pages: { time: <Time api={api} /> },
    }),
    { initialEntries: ['/time'] },
  );
  render(<RouterProvider router={router} />);
  return { api, user: userEvent.setup() };
}

beforeEach(() => {
  localStorage.clear();
});
afterEach(cleanup);

describe('Time e marca (F7-02)', () => {
  it('dono vê os membros e convida com papel; o link aparece para copiar', async () => {
    const { api, user } = open();
    expect(await screen.findByText('Bruno Tavares')).toBeTruthy();
    expect(screen.getByText('dono · você')).toBeTruthy();
    await user.type(screen.getByLabelText('E-mail'), 'nova@pixel.ag');
    await user.selectOptions(screen.getByLabelText('Papel'), 'admin');
    await user.click(screen.getByRole('button', { name: 'Convidar' }));
    expect(await screen.findByText(/Convite enviado para nova@pixel.ag/)).toBeTruthy();
    expect(screen.getByText(/convite=FakeConvite1/)).toBeTruthy();
    const invites = screen.getByRole('region', { name: 'Convites em aberto' });
    expect(within(invites).getByText('nova@pixel.ag')).toBeTruthy();
    expect(api.state.invites[0]?.role).toBe('admin');
  });

  it('dono troca o papel e remove; a lista atualiza', async () => {
    const { api, user } = open();
    await screen.findByText('Bruno Tavares');
    await user.selectOptions(screen.getByLabelText('Papel de Bruno Tavares'), 'member');
    await waitFor(() =>
      expect(api.state.members.find((m) => m.id === 'usr_fake_bruno')?.role).toBe('member'),
    );
    const confirm = vi.spyOn(window, 'confirm');
    const row = screen.getByText('lia.campos@pixel.ag').closest('li');
    if (!row) throw new Error('sem linha');
    await user.click(within(row).getByRole('button', { name: /Remover/ }));
    // Modal do sistema de design, não o `confirm` do navegador. Cancelar não remove.
    const dialog = await screen.findByRole('dialog', { name: /Remover .* do time\?/ });
    await user.click(within(dialog).getByRole('button', { name: 'Cancelar' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByText('lia.campos@pixel.ag')).toBeTruthy();
    await user.click(within(row).getByRole('button', { name: /Remover/ }));
    await user.click(
      within(await screen.findByRole('dialog')).getByRole('button', { name: 'Remover do time' }),
    );
    await waitFor(() => expect(screen.queryByText('lia.campos@pixel.ag')).toBeNull());
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(confirm).not.toHaveBeenCalled();
  });

  it('membro só vê: sem convite, sem remover, marca travada', async () => {
    const { user } = open({ role: 'member' });
    expect(await screen.findByText(/Você pode ver o time/)).toBeTruthy();
    expect(screen.queryByLabelText('E-mail')).toBeNull();
    expect(screen.queryByRole('button', { name: /Remover/ })).toBeNull();
    await user.click(screen.getByRole('tab', { name: 'Marca' }));
    expect(await screen.findByText(/Você pode ver a marca/)).toBeTruthy();
    expect(screen.getByLabelText('Nome que o cliente vê').matches(':disabled')).toBe(true);
  });

  it('abaixo do Agentes 10: bloqueio do time com o plano que libera; marca liberada', async () => {
    const { user } = open({ tier: 'brand' });
    expect(await screen.findByText('Membros de time são do Agentes 10 em diante.')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Ver planos' }).getAttribute('href')).toBe('/conta');
    await user.click(screen.getByRole('tab', { name: 'Marca' }));
    expect(await screen.findByLabelText('Nome que o cliente vê')).toBeTruthy();
  });

  it('abaixo do Agentes 3: marca bloqueada', async () => {
    const { user } = open({ tier: 'none' });
    await user.click(await screen.findByRole('tab', { name: 'Marca' }));
    expect(await screen.findByText(/marca própria no link de conexão é do Agentes 3/)).toBeTruthy();
  });

  it('marca: cor inválida não sai; cor sem contraste avisa; salva nome e cor', async () => {
    const { api, user } = open();
    await user.click(await screen.findByRole('tab', { name: 'Marca' }));
    const name = await screen.findByLabelText('Nome que o cliente vê');
    await user.type(name, 'Agência Pixel');
    const color = screen.getByLabelText('Cor de destaque');
    await user.type(color, '#12');
    await user.click(screen.getByRole('button', { name: 'Salvar' }));
    expect(await screen.findByText(/hex de 6 dígitos/)).toBeTruthy();
    await user.clear(color);
    await user.type(color, '#777777');
    await user.click(screen.getByRole('button', { name: 'Salvar' }));
    expect(await screen.findByText(/não tem contraste/)).toBeTruthy();
    await user.clear(color);
    await user.type(color, '#0E7C66');
    await user.click(screen.getByRole('button', { name: 'Salvar' }));
    await waitFor(() => expect(api.state.brand.accent_color).toBe('#0e7c66'));
    expect(api.state.brand.display_name).toBe('Agência Pixel');
    expect(screen.getByText('Agência Pixel', { selector: '.tpreview-top b' })).toBeTruthy();
  });

  it('logo: recusa SVG no navegador antes de enviar', async () => {
    const { api, user } = open();
    await user.click(await screen.findByRole('tab', { name: 'Marca' }));
    const input = (await screen.findByLabelText(/Enviar/)) as HTMLInputElement;
    const svg = new File(['<svg/>'], 'logo.svg', { type: 'image/svg+xml' });
    // Contorna o `accept` do campo, como um arquivo arrastado faria.
    fireEvent.change(input, { target: { files: [svg] } });
    expect(await screen.findByText(/SVG não é aceito/)).toBeTruthy();
    expect(api.state.brand.logo).toBeNull();
  });

  it('logo: PNG vai para o servidor', async () => {
    const { api, user } = open();
    await user.click(await screen.findByRole('tab', { name: 'Marca' }));
    const input = (await screen.findByLabelText(/Enviar/)) as HTMLInputElement;
    const png = new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], 'logo.png', {
      type: 'image/png',
    });
    await user.upload(input, png);
    await waitFor(() => expect(api.state.brand.logo?.type).toBe('image/png'));
    expect(await screen.findByRole('button', { name: 'Tirar' })).toBeTruthy();
  });

  it('endereço da agência: confere enquanto digita, mostra a prévia e salva', async () => {
    const { api, user } = open({ tier: 'brand', takenSubdomains: ['ocupado'] });
    await user.click(await screen.findByRole('tab', { name: 'Marca' }));
    const field = await screen.findByLabelText('Endereço da sua agência');
    const save = screen.getByRole('button', { name: 'Usar este endereço' });

    await user.type(field, 'api');
    expect(await screen.findByText('Este nome é reservado do Zapet.')).toBeTruthy();
    expect((save as HTMLButtonElement).disabled).toBe(true);

    await user.clear(field);
    await user.type(field, 'ocupado');
    expect(await screen.findByText('Já é de outra conta do Zapet.')).toBeTruthy();

    await user.clear(field);
    await user.type(field, 'Pixel');
    expect(await screen.findByText('Disponível.')).toBeTruthy();
    expect(screen.getByText('https://pixel.zapet.dev/…')).toBeTruthy();
    await user.click(save);
    await waitFor(() =>
      expect(api.state.brand.subdomain).toEqual({ slug: 'pixel', url: 'https://pixel.zapet.dev' }),
    );
    expect(await screen.findByText('No ar')).toBeTruthy();

    await user.click(screen.getByRole('button', { name: 'Tirar' }));
    await waitFor(() => expect(api.state.brand.subdomain).toBeNull());
  });

  it('endereço da agência: abaixo do Agentes 3, a aba mostra o plano que libera', async () => {
    const { user } = open({ tier: 'none' });
    await user.click(await screen.findByRole('tab', { name: 'Marca' }));
    expect(await screen.findByText(/marca própria no link de conexão é do Agentes 3/)).toBeTruthy();
    expect(screen.queryByLabelText('Endereço da sua agência')).toBeNull();
  });
});

describe('cliente HTTP', () => {
  it('manda o cookie e lê o problem+json', async () => {
    const calls: { url: string; init?: RequestInit }[] = [];
    const api = createTimeApi({
      baseUrl: 'https://api.zapet.test/',
      fetch: async (input, init) => {
        calls.push({ url: String(input), ...(init && { init }) });
        return new Response(
          JSON.stringify({
            code: 'plan_upgrade_required',
            detail: 'Membros de time são do Agentes 10 em diante.',
            hint: 'Mude para o Agentes 10.',
          }),
          { status: 402, headers: { 'Content-Type': 'application/problem+json' } },
        );
      },
    });
    const error = await api.team().catch((e: unknown) => e);
    expect(error).toBeInstanceOf(TimeRequestError);
    expect((error as TimeRequestError).status).toBe(402);
    expect(calls[0]?.url).toBe('https://api.zapet.test/dashboard/team');
    expect(calls[0]?.init?.credentials).toBe('include');
  });

  it('convite vira o texto da Entrada', () => {
    expect(
      inviteFromPreview({
        organization_name: 'Agência Pixel',
        inviter_name: 'Bruno',
        role: 'member',
        expires_at: '2026-12-14T15:00:00.000Z',
      }),
    ).toEqual({
      inviterName: 'Bruno',
      organizationName: 'Agência Pixel',
      roleLabel: 'membro',
      expiresLabel: '14/12',
    });
  });
});
