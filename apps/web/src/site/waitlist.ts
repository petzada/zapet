// Lista de espera (D-66, fase 1): validação do e-mail e o contrato do envio.
// O envio de verdade (POST /v1/waitlist, Turnstile, e-mail de confirmação) entra na F1-04.

export type WaitlistResult =
  | { status: 'ok' }
  /** Já estava na lista: não é erro. `since` é a data em que entrou, como "02/12". */
  | { status: 'duplicate'; since: string }
  | { status: 'failed' };

export type WaitlistSubmit = (email: string) => Promise<WaitlistResult>;

/**
 * Envio padrão enquanto a F1-04 não liga o formulário na API: nada é gravado, então a
 * resposta honesta é a de falha ("Não conseguimos salvar agora"). Nunca finge sucesso.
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
