// Lista de espera (D-66, fase 1): validação do e-mail e o envio para a API (F1-04).
// `POST <api>/v1/waitlist` direto do navegador (CORS pelas origens de SITE_ORIGINS na API), com
// o token do Turnstile invisível. A confirmação por e-mail sai da API, depois de gravar.

import type { TokenSource } from './turnstile.ts';

export type WaitlistResult =
  | { status: 'ok' }
  /** Já estava na lista: não é erro. `since` é a data em que entrou, como "02/12". */
  | { status: 'duplicate'; since: string }
  /** A API recusou o e-mail (a validação daqui deixou passar). */
  | { status: 'invalid' }
  /** Sem aceite, ou o texto do aceite mudou desde que a página abriu. */
  | { status: 'consent' }
  /** O antirrobô desconfiou: mostrar o desafio e enviar de novo. */
  | { status: 'challenge' }
  | { status: 'failed' };

export type WaitlistSubmit = (email: string) => Promise<WaitlistResult>;

/**
 * Versão do texto de aceite do formulário. Tem de ser a mesma de `WAITLIST_CONSENT_VERSION` em
 * `apps/api/src/waitlist/routes.ts` (um teste confere): muda junto com o texto, no mesmo PR.
 */
export const WAITLIST_CONSENT_VERSION = '2026-12-10';

/** Header do 422 que diz qual mensagem do quadro S1 mostrar. */
const ERROR_HEADER = 'Zapet-Waitlist-Error';

export interface WaitlistApiOptions {
  /** Base da API, ex.: `https://api.zapet.dev`. */
  readonly apiUrl: string;
  /** Token novo do Turnstile a cada envio; `null` se não conseguiu. */
  readonly token: TokenSource;
  readonly fetch?: typeof fetch;
}

/** `2026-12-02T13:00:00Z` → `02/12`, no fuso de São Paulo. */
export function sinceLabel(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return new Intl.DateTimeFormat('pt-BR', {
    day: '2-digit',
    month: '2-digit',
    timeZone: 'America/Sao_Paulo',
  }).format(date);
}

/** Envio de verdade para a API. Nunca rejeita: o que não deu certo vira `failed`. */
export function createWaitlistSubmit(options: WaitlistApiOptions): WaitlistSubmit {
  const doFetch = options.fetch ?? ((input, init) => fetch(input, init));
  const url = `${options.apiUrl.replace(/\/+$/, '')}/v1/waitlist`;
  return async (email) => {
    const token = await options.token().catch(() => null);
    if (!token) return { status: 'failed' };
    let response: Response;
    try {
      response = await doFetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          email,
          consent: true,
          consent_version: WAITLIST_CONSENT_VERSION,
          turnstile_token: token,
        }),
      });
    } catch {
      return { status: 'failed' };
    }
    if (response.status === 201) return { status: 'ok' };
    if (response.status === 200) {
      const body = (await response.json().catch(() => null)) as { joined_at?: unknown } | null;
      const since = typeof body?.joined_at === 'string' ? sinceLabel(body.joined_at) : '';
      return since ? { status: 'duplicate', since } : { status: 'ok' };
    }
    if (response.status === 422) {
      const reason = response.headers.get(ERROR_HEADER);
      if (reason === 'invalid_email') return { status: 'invalid' };
      if (reason === 'consent_required') return { status: 'consent' };
      if (reason === 'challenge_required') return { status: 'challenge' };
    }
    return { status: 'failed' };
  };
}

/**
 * Envio sem API configurada (ou sem navegador): nada é gravado, então a resposta honesta é a
 * de falha ("Não conseguimos salvar agora"). Nunca finge sucesso.
 */
export const submitWaitlist: WaitlistSubmit = async () => ({ status: 'failed' });

export type EmailProblem = 'empty' | 'no-at' | 'no-name' | 'no-domain' | 'no-ending' | 'invalid';

/** Diz o que falta no e-mail, em vez de só "inválido". `null` quando está certo. */
export function emailProblem(raw: string): EmailProblem | null {
  const email = raw.trim();
  if (email === '') return 'empty';
  if (/\s/.test(email)) return 'invalid';
  const at = email.indexOf('@');
  if (at === -1) return 'no-at';
  if (at !== email.lastIndexOf('@')) return 'invalid';
  const name = email.slice(0, at);
  const domain = email.slice(at + 1);
  if (name === '') return 'no-name';
  if (domain === '') return 'no-domain';
  const labels = domain.split('.');
  if (labels[0] === '') return 'no-domain';
  if (labels.some((label) => label === '')) return 'no-ending';
  if (labels.length < 2 || (labels.at(-1)?.length ?? 0) < 2) return 'no-ending';
  if (!/^[^\s@]+@[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(email)) return 'invalid';
  return null;
}

/** Partes da mensagem de erro; `strong` sai em negrito. */
export interface ProblemMessage {
  before: string;
  strong?: string;
  after?: string;
}

export const EMAIL_PROBLEM_MESSAGES: Record<EmailProblem, ProblemMessage> = {
  empty: { before: 'Escreva o seu e-mail para entrar na lista.' },
  'no-at': { before: 'Falta o ', strong: '@', after: ' no e-mail.' },
  'no-name': { before: 'Falta a parte antes do ', strong: '@', after: '.' },
  'no-domain': { before: 'Falta a parte depois do ', strong: '@', after: '.' },
  'no-ending': { before: 'Falta o final do e-mail, como ', strong: '.com.br', after: '.' },
  invalid: { before: 'Esse e-mail não parece certo. Confira se não sobrou espaço ou símbolo.' },
};
