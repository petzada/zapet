// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WaitlistForm } from './WaitlistForm.tsx';
import {
  createWaitlistSubmit,
  WAITLIST_CONSENT_VERSION,
  type WaitlistResult,
  type WaitlistSubmit,
} from './waitlist.ts';

afterEach(cleanup);

const EMAIL = 'pessoa@exemplo.com.br';

function setup(submit?: WaitlistSubmit) {
  const view =
    submit === undefined
      ? render(<WaitlistForm id="lista" />)
      : render(<WaitlistForm id="lista" submit={submit} />);
  const field = screen.getByLabelText('Seu e-mail') as HTMLInputElement;
  const consent = screen.getByRole('checkbox') as HTMLInputElement;
  const row = field.closest('.row') as HTMLElement;
  const send = () => fireEvent.submit(view.container.querySelector('form') as HTMLFormElement);
  const type = (value: string) => fireEvent.change(field, { target: { value } });
  return { ...view, field, consent, row, send, type };
}

const answers = (result: WaitlistResult) => vi.fn<WaitlistSubmit>(async () => result);

// Os estados do quadro S1 de site.html.
describe('formulário da lista de espera', () => {
  it('vazio: campo sem erro e aceite desmarcado (LGPD)', () => {
    const { field, consent, row } = setup();
    expect(field.value).toBe('');
    expect(field.placeholder).toBe('seu@email.com');
    expect(consent.checked).toBe(false);
    expect(row.className).toBe('row');
    // Antes da hidratação, o envio nativo não põe o e-mail na URL.
    expect(field.closest('form')?.getAttribute('method')).toBe('post');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('digitando: o foco marca a linha e não valida enquanto a pessoa digita', () => {
    const { field, row, type } = setup();
    fireEvent.focus(field);
    type('pessoa@exemplo');
    expect(row.className).toBe('row f');
    expect(screen.queryByRole('alert')).toBeNull();
    fireEvent.blur(field);
    expect(row.className).toBe('row');
  });

  it('e-mail inválido: diz o que falta e o texto digitado fica', () => {
    const submit = answers({ status: 'ok' });
    const { field, consent, row, send, type } = setup(submit);
    type('pessoa@exemplo');
    fireEvent.click(consent);
    send();
    expect(screen.getByRole('alert').textContent).toBe('Falta o final do e-mail, como .com.br.');
    expect(row.className).toBe('row e');
    expect(field.value).toBe('pessoa@exemplo');
    expect(field.getAttribute('aria-invalid')).toBe('true');
    expect(submit).not.toHaveBeenCalled();
  });

  it('sem aceite: pede o aceite e não envia', () => {
    const submit = answers({ status: 'ok' });
    const { consent, send, type } = setup(submit);
    type(EMAIL);
    send();
    expect(screen.getByRole('alert').textContent).toBe(
      'Marque o aceite abaixo para a gente poder te avisar.',
    );
    expect(consent.closest('.cons')?.className).toBe('cons e');
    expect(submit).not.toHaveBeenCalled();
    fireEvent.click(consent);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('enviando: o botão mostra o carregando e não envia duas vezes', async () => {
    let finish: (result: WaitlistResult) => void = () => {};
    const submit = vi.fn<WaitlistSubmit>(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const { consent, send, type } = setup(submit);
    type(`  ${EMAIL} `);
    fireEvent.click(consent);
    send();
    const button = screen.getByRole('button', { name: 'Entrando na lista' });
    expect(button.className).toBe('btn pri lg l');
    expect(button.querySelector('.sp')).not.toBeNull();
    send();
    expect(submit).toHaveBeenCalledTimes(1);
    expect(submit).toHaveBeenCalledWith(EMAIL);
    finish({ status: 'ok' });
    await screen.findByText('Pronto, você está na lista!');
  });

  it('entrou: só o campo vira a mensagem de sucesso', async () => {
    const { container, consent, send, type } = setup(answers({ status: 'ok' }));
    type(EMAIL);
    fireEvent.click(consent);
    send();
    await screen.findByText('Pronto, você está na lista!');
    expect(container.querySelector('#lista .row.ok')).not.toBeNull();
    expect(screen.getByText(`Confirmação enviada para ${EMAIL}`)).toBeTruthy();
    expect(screen.getByText('Chamamos a lista em turmas, por ordem de chegada.')).toBeTruthy();
    expect(container.querySelector('form')).toBeNull();
    // O botão que tinha o foco sumiu: o foco vai para a mensagem, e não para o topo da página.
    expect(document.activeElement).toBe(container.querySelector('#lista .row.ok'));
    // D-98: sem bônus nem cupom.
    expect(container.textContent).not.toMatch(/bônus|cupom|grátis/i);
  });

  it('já está na lista: confirma a data, sem tratar como erro', async () => {
    const { field, consent, send, type } = setup(answers({ status: 'duplicate', since: '02/12' }));
    type(EMAIL);
    fireEvent.click(consent);
    send();
    const note = await screen.findByRole('status');
    expect(note.textContent).toBe(
      'Você já está na lista desde 02/12. Avisamos neste e-mail quando abrir o beta.',
    );
    expect(note.className).toBe('msg mut');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(field.value).toBe(EMAIL);
  });

  it('não salvou: falha dita como falha, o e-mail continua e dá para tentar de novo', async () => {
    const submit = vi
      .fn<WaitlistSubmit>()
      .mockRejectedValueOnce(new Error('rede'))
      .mockResolvedValueOnce({ status: 'ok' });
    const { field, consent, type, send } = setup(submit);
    type(EMAIL);
    fireEvent.click(consent);
    send();
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toBe(
      'Não conseguimos salvar agora. Seu e-mail continua aí: tentar de novo.',
    );
    expect(field.value).toBe(EMAIL);
    const retry = screen.getByRole('button', { name: 'tentar de novo' });
    expect(retry.getAttribute('type')).toBe('submit');
    send();
    await screen.findByText('Pronto, você está na lista!');
    expect(submit).toHaveBeenCalledTimes(2);
  });

  it('antirrobô desconfiou: mostra o desafio e o reenvio passa', async () => {
    const submit = vi
      .fn<WaitlistSubmit>()
      .mockResolvedValueOnce({ status: 'challenge' })
      .mockResolvedValueOnce({ status: 'ok' });
    const { container, consent, field, send, type } = setup(submit);
    type(EMAIL);
    fireEvent.click(consent);
    send();
    const chal = await screen.findByRole('alert');
    expect(chal.className).toBe('chal');
    expect(chal.textContent).toContain('Confirme que você não é um robô');
    expect(field.value).toBe(EMAIL);
    expect(container.querySelector('.ts')).not.toBeNull();
    send();
    await screen.findByText('Pronto, você está na lista!');
  });

  it('texto do aceite mudou: pede para recarregar', async () => {
    const { consent, send, type } = setup(answers({ status: 'consent' }));
    type(EMAIL);
    fireEvent.click(consent);
    send();
    expect((await screen.findByRole('alert')).textContent).toMatch(/Recarregue/);
  });

  it('o aceite leva para a política de privacidade', () => {
    setup();
    const link = screen.getByRole('link', { name: 'Privacidade' });
    expect(link.getAttribute('href')).toBe('/privacidade');
  });
});

// F1-04 de ponta a ponta no navegador (jsdom): o formulário com o envio de verdade, contra uma
// API falsa que responde como a `POST /v1/waitlist` (o lado da API está em
// apps/api/src/waitlist/followup.test.ts, com o fake do MillionSend).
describe('formulário ligado à API', () => {
  it('enviar → 201 → a mensagem de sucesso no lugar do campo', async () => {
    const bodies: unknown[] = [];
    const fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body)));
      return new Response(
        JSON.stringify({ status: 'joined', joined_at: new Date().toISOString() }),
        {
          status: 201,
        },
      );
    }) as typeof globalThis.fetch;
    const submit = createWaitlistSubmit({
      apiUrl: 'https://api.exemplo.test',
      token: async () => 'tok',
      fetch,
    });
    const { container, consent, send, type } = setup(submit);
    type(`  ${EMAIL} `);
    fireEvent.click(consent);
    send();
    await screen.findByText('Pronto, você está na lista!');
    expect(screen.getByText(`Confirmação enviada para ${EMAIL}`)).toBeTruthy();
    expect(container.querySelector('#lista .row.ok')).not.toBeNull();
    expect(bodies).toEqual([
      {
        email: EMAIL,
        consent: true,
        consent_version: WAITLIST_CONSENT_VERSION,
        turnstile_token: 'tok',
      },
    ]);
  });

  it('API fora do ar: "não salvou" e o e-mail continua no campo', async () => {
    const fetch = (async () => new Response('{}', { status: 500 })) as typeof globalThis.fetch;
    const submit = createWaitlistSubmit({
      apiUrl: 'https://api.exemplo.test',
      token: async () => 't',
      fetch,
    });
    const { consent, field, send, type } = setup(submit);
    type(EMAIL);
    fireEvent.click(consent);
    send();
    await waitFor(() => expect(screen.getByRole('alert').textContent).toMatch(/Não conseguimos/));
    expect(field.value).toBe(EMAIL);
  });
});
