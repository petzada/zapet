import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  createWaitlistSubmit,
  emailProblem,
  sinceLabel,
  submitWaitlist,
  WAITLIST_CONSENT_VERSION,
} from './waitlist.ts';

describe('emailProblem', () => {
  it('aceita e-mails certos, com espaço sobrando nas pontas', () => {
    expect(emailProblem('pessoa@exemplo.com.br')).toBeNull();
    expect(emailProblem('  pessoa.nome+tag@sub.exemplo.com  ')).toBeNull();
  });

  it('diz o que falta, em vez de só "inválido"', () => {
    expect(emailProblem('')).toBe('empty');
    expect(emailProblem('   ')).toBe('empty');
    expect(emailProblem('pessoa')).toBe('no-at');
    expect(emailProblem('@exemplo.com')).toBe('no-name');
    expect(emailProblem('pessoa@')).toBe('no-domain');
    expect(emailProblem('pessoa@.com')).toBe('no-domain');
    expect(emailProblem('pessoa@exemplo')).toBe('no-ending');
    expect(emailProblem('pessoa@exemplo.')).toBe('no-ending');
    expect(emailProblem('pessoa@exemplo.c')).toBe('no-ending');
  });

  it('recusa espaço no meio, dois @ e símbolo no domínio', () => {
    expect(emailProblem('pes soa@exemplo.com')).toBe('invalid');
    expect(emailProblem('pessoa@@exemplo.com')).toBe('invalid');
    expect(emailProblem('pessoa@exem_plo.com')).toBe('invalid');
  });
});

describe('submitWaitlist (sem API)', () => {
  it('não finge sucesso: nada é gravado, então responde falha', async () => {
    await expect(submitWaitlist('pessoa@exemplo.com')).resolves.toEqual({ status: 'failed' });
  });
});

describe('createWaitlistSubmit (F1-04): o envio de verdade para a API', () => {
  const API = 'https://api.exemplo.test/';
  const EMAIL = 'pessoa@exemplo.com.br';

  function api(respond: () => Response | Promise<Response>) {
    const calls: { url: string; init: RequestInit }[] = [];
    const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(input), init: init ?? {} });
      return respond();
    }) as typeof globalThis.fetch;
    return { calls, fetch };
  }

  const problem = (reason: string) =>
    new Response('{}', { status: 422, headers: { 'Zapet-Waitlist-Error': reason } });

  it('manda e-mail, aceite com a versão e o token do Turnstile; 201 é sucesso', async () => {
    const { calls, fetch } = api(() => new Response('{}', { status: 201 }));
    const submit = createWaitlistSubmit({ apiUrl: API, token: async () => 'tok-1', fetch });
    await expect(submit(EMAIL)).resolves.toEqual({ status: 'ok' });
    expect(calls[0]?.url).toBe('https://api.exemplo.test/v1/waitlist');
    expect(calls[0]?.init.method).toBe('POST');
    expect(JSON.parse(String(calls[0]?.init.body))).toEqual({
      email: EMAIL,
      consent: true,
      consent_version: WAITLIST_CONSENT_VERSION,
      turnstile_token: 'tok-1',
    });
    // Sem cookie nem credencial: o site não tem sessão.
    expect(calls[0]?.init.credentials).toBeUndefined();
  });

  it('200 é "já está na lista", com a data da primeira inscrição', async () => {
    const { fetch } = api(
      () =>
        new Response(
          JSON.stringify({ status: 'already_joined', joined_at: '2026-12-02T15:00:00Z' }),
          {
            status: 200,
          },
        ),
    );
    const submit = createWaitlistSubmit({ apiUrl: API, token: async () => 't', fetch });
    await expect(submit(EMAIL)).resolves.toEqual({ status: 'duplicate', since: '02/12' });
  });

  it('422 vira a mensagem certa pelo header', async () => {
    for (const [reason, status] of [
      ['invalid_email', 'invalid'],
      ['consent_required', 'consent'],
      ['challenge_required', 'challenge'],
    ] as const) {
      const { fetch } = api(() => problem(reason));
      const submit = createWaitlistSubmit({ apiUrl: API, token: async () => 't', fetch });
      await expect(submit(EMAIL)).resolves.toEqual({ status });
    }
  });

  it('sem token, rede caída, 429 ou 500: "não salvou", nunca sucesso', async () => {
    const noToken = api(() => new Response('{}', { status: 201 }));
    await expect(
      createWaitlistSubmit({ apiUrl: API, token: async () => null, fetch: noToken.fetch })(EMAIL),
    ).resolves.toEqual({ status: 'failed' });
    expect(noToken.calls).toHaveLength(0);

    const down = (async () => {
      throw new TypeError('rede');
    }) as typeof fetch;
    await expect(
      createWaitlistSubmit({ apiUrl: API, token: async () => 't', fetch: down })(EMAIL),
    ).resolves.toEqual({ status: 'failed' });

    for (const code of [429, 500]) {
      const { fetch } = api(() => new Response('{}', { status: code }));
      await expect(
        createWaitlistSubmit({ apiUrl: API, token: async () => 't', fetch })(EMAIL),
      ).resolves.toEqual({ status: 'failed' });
    }
  });

  it('a data sai no fuso de São Paulo', () => {
    expect(sinceLabel('2026-12-03T01:00:00Z')).toBe('02/12');
    expect(sinceLabel('lixo')).toBe('');
  });

  it('a versão do aceite é a mesma que a API exige', () => {
    const route = readFileSync(
      new URL('../../../api/src/waitlist/routes.ts', import.meta.url),
      'utf8',
    );
    expect(route).toContain(`WAITLIST_CONSENT_VERSION = '${WAITLIST_CONSENT_VERSION}'`);
  });
});
