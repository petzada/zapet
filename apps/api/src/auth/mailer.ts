// Envio do e-mail do link mágico. O provedor real (MillionSend, D-96) vem de `packages/emails`
// (F6-01), ligado em `auth/routes.ts`; sem a config de e-mail, o link mágico responde erro, sem vazar o
// link em log (ele é uma credencial). Nos testes entra um mailer falso que guarda as mensagens.

export interface MagicLinkMessage {
  readonly to: string;
  /** Link de uso único. Nunca vai para log, Sentry ou resposta HTTP. */
  readonly url: string;
}

export type MagicLinkMailer = (message: MagicLinkMessage) => Promise<void>;

export class MailerNotConfiguredError extends Error {
  constructor() {
    super('auth: nenhum provedor de e-mail configurado para o link mágico');
    this.name = 'MailerNotConfiguredError';
  }
}

/** Mailer do Worker enquanto não houver provedor: recusa sem logar o link. */
export const unconfiguredMailer: MagicLinkMailer = async () => {
  throw new MailerNotConfiguredError();
};

/** Mailer em memória, para testes e para o Worker local de E2E. */
export function createMemoryMailer(): MagicLinkMailer & { readonly outbox: MagicLinkMessage[] } {
  const outbox: MagicLinkMessage[] = [];
  const mailer = async (message: MagicLinkMessage) => {
    outbox.push(message);
  };
  return Object.assign(mailer, { outbox });
}
