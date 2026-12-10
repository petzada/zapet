// Configuração dos e-mails. Remetente e endereços vêm do ambiente do Worker (D-110): nada de
// domínio fixo no código. Os nomes das variáveis estão em `EmailEnv`.

export interface EmailConfig {
  /** Remetente, ex.: `Zapet <avisos@zapet.dev>`. O domínio precisa estar verificado no MillionSend. */
  readonly from: string;
  /** Para onde vai a resposta (o suporte, D-39). Sem ela, a resposta volta ao remetente. */
  readonly replyTo?: string;
  /** Origem do painel, ex.: `https://app.zapet.dev`. Os botões apontam para cá. */
  readonly appUrl: string;
  /**
   * URL absoluta (https) da imagem do mascote comemorando, em PNG. Sem ela o e-mail sai sem a
   * imagem e continua completo (quadro "Imagens bloqueadas" de `emails.html`).
   */
  readonly mascotUrl?: string;
}

/**
 * Variáveis do Worker lidas por `emailConfigFromEnv` e `millionSendFromEnv`.
 * Secrets: `MILLIONSEND_API_KEY` e `EMAIL_UNSUBSCRIBE_SECRET`. O resto é `vars` do wrangler.
 */
export interface EmailEnv {
  /** Chave `sending_access` do MillionSend, restrita ao domínio (secret). */
  readonly MILLIONSEND_API_KEY?: string | undefined;
  /** Base da API do MillionSend. Opcional; padrão `https://api.millionsend.com`. */
  readonly MILLIONSEND_API_URL?: string | undefined;
  /** Remetente, ex.: `Zapet <avisos@zapet.dev>`. */
  readonly EMAIL_FROM?: string | undefined;
  /** Endereço do suporte para o `reply_to`. Opcional. */
  readonly EMAIL_REPLY_TO?: string | undefined;
  /** Origem do painel, ex.: `https://app.zapet.dev`. */
  readonly EMAIL_APP_URL?: string | undefined;
  /** URL https do PNG do mascote comemorando. Opcional. */
  readonly EMAIL_MASCOT_URL?: string | undefined;
  /** Segredo HMAC dos links "Desligar avisos" (secret, 32+ caracteres). */
  readonly EMAIL_UNSUBSCRIBE_SECRET?: string | undefined;
}

export class EmailConfigError extends Error {
  override readonly name = 'EmailConfigError';
}

const ADDRESS = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;
const NAMED = /^[^<>]+<([^\s@<>]+@[^\s@<>]+\.[^\s@<>]+)>$/;

/** Aceita `a@b.c` ou `Nome <a@b.c>`. */
export function isMailbox(value: string): boolean {
  const v = value.trim();
  return ADDRESS.test(v) || NAMED.test(v);
}

/** Só o endereço de um remetente `Nome <a@b.c>`. */
export function mailboxAddress(value: string): string {
  const v = value.trim();
  return NAMED.exec(v)?.[1] ?? v;
}

/** `https://…`, ou `http://localhost` para desenvolvimento. */
export function isSafeUrl(value: string): boolean {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.protocol === 'https:') return true;
  return url.protocol === 'http:' && (url.hostname === 'localhost' || url.hostname === '127.0.0.1');
}

function trimmed(value: string | undefined): string | undefined {
  const v = value?.trim();
  return v ? v : undefined;
}

/** Valida e normaliza (sem barra no fim do `appUrl`). Lança `EmailConfigError`. */
export function checkEmailConfig(config: EmailConfig): EmailConfig {
  if (!isMailbox(config.from)) throw new EmailConfigError('EMAIL_FROM inválido');
  if (config.replyTo !== undefined && !isMailbox(config.replyTo)) {
    throw new EmailConfigError('EMAIL_REPLY_TO inválido');
  }
  if (!isSafeUrl(config.appUrl)) throw new EmailConfigError('EMAIL_APP_URL precisa ser https');
  if (config.mascotUrl !== undefined && !isSafeUrl(config.mascotUrl)) {
    throw new EmailConfigError('EMAIL_MASCOT_URL precisa ser https');
  }
  return {
    from: config.from.trim(),
    appUrl: config.appUrl.trim().replace(/\/+$/, ''),
    ...(config.replyTo === undefined ? {} : { replyTo: config.replyTo.trim() }),
    ...(config.mascotUrl === undefined ? {} : { mascotUrl: config.mascotUrl.trim() }),
  };
}

/** Configuração a partir do ambiente, ou `null` se faltar `EMAIL_FROM` ou `EMAIL_APP_URL`. */
export function emailConfigFromEnv(env: EmailEnv): EmailConfig | null {
  const from = trimmed(env.EMAIL_FROM);
  const appUrl = trimmed(env.EMAIL_APP_URL);
  if (!from || !appUrl) return null;
  const replyTo = trimmed(env.EMAIL_REPLY_TO);
  const mascotUrl = trimmed(env.EMAIL_MASCOT_URL);
  return checkEmailConfig({
    from,
    appUrl,
    ...(replyTo ? { replyTo } : {}),
    ...(mascotUrl ? { mascotUrl } : {}),
  });
}

/** Caminhos do painel (`apps/dashboard/src/shell/paths.ts`) usados nos botões. */
export const panelPaths = {
  playground: '/playground',
  instancias: '/instancias',
  webhooks: '/webhooks',
  conta: '/conta',
  notificacoes: '/conta/notificacoes',
  /** Página sem login do "Desligar avisos" (DESIGN.md: descadastro pelo e-mail, com Desfazer). */
  desligarAviso: '/avisos/desligar',
} as const;

export function panelUrl(config: EmailConfig, path: string): string {
  return `${config.appUrl}${path}`;
}
