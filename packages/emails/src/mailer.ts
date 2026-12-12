// A porta de entrada dos e-mails: monta o conteúdo, aplica as preferências de aviso e envia
// pelo `EmailSender`. A API e os crons usam isto, nunca o fornecedor direto.

import {
  type EmailConfig,
  type EmailEnv,
  emailConfigFromEnv,
  panelPaths,
  panelUrl,
} from './config.js';
import { type EmailContent, type RenderedEmail, render } from './layout.js';
import { millionSendFromEnv } from './millionsend.js';
import {
  createUnsubscribeToken,
  type NoticeKind,
  type NoticePreferences,
  noticeEnabled,
  unsubscribeUrl,
} from './preferences.js';
import type { EmailSender } from './sender.js';
import * as t from './templates.js';

/** E-mails de conta e de pagamento: sempre saem (não têm "desligar"). */
export interface AccountEmails {
  readonly magic_link: t.MagicLinkData;
  readonly welcome: t.WelcomeData;
  readonly trial_reminder: t.TrialReminderData;
  readonly receipt: t.ReceiptData;
  readonly payment_failed: t.PaymentFailedData;
  readonly api_paused: t.ApiPausedData;
  readonly trial_ended_payment_failed: t.TrialEndedPaymentFailedData;
  readonly numbers_disconnected: t.NumbersDisconnectedData;
  readonly data_deletion: t.DataDeletionData;
  /** Franquia de IA (D-136): avisos de 80% e 100%, para donos e admins. */
  readonly ai_allowance: t.AiAllowanceData;
  /** Convite de time (F7-02): link de uso único para entrar na conta com o papel dado. */
  readonly team_invite: t.TeamInviteData;
}

/** Avisos (D-83): respeitam as preferências; o link de desligar é montado aqui. */
export interface NoticeEmails {
  readonly instance_disconnected: Omit<t.InstancesDisconnectedData, 'unsubscribeUrl'>;
  readonly webhook_paused: Omit<t.WebhookPausedData, 'unsubscribeUrl'>;
  readonly export_ready: Omit<t.ExportReadyData, 'unsubscribeUrl'>;
}

export type AccountKind = keyof AccountEmails;
/** E-mails de quem ainda não tem conta (a lista de espera do site, F1-04). */
export type LeadKind = 'waitlist_confirmation';
export type EmailKind = AccountKind | NoticeKind | LeadKind;

/** Só monta a confirmação da lista de espera (prévia e testes). */
export function renderWaitlistConfirmation(
  data: t.WaitlistConfirmationData,
  config: EmailConfig,
): RenderedEmail {
  return render(t.waitlistConfirmation(data, config), withMascot(config));
}

const accountTemplates: {
  readonly [K in AccountKind]: (data: AccountEmails[K], config: EmailConfig) => EmailContent;
} = {
  magic_link: t.magicLink,
  welcome: t.welcome,
  trial_reminder: t.trialReminder,
  receipt: t.receipt,
  payment_failed: t.paymentFailed,
  api_paused: t.apiPaused,
  trial_ended_payment_failed: t.trialEndedPaymentFailed,
  numbers_disconnected: t.numbersDisconnected,
  data_deletion: t.dataDeletion,
  ai_allowance: t.aiAllowance,
  team_invite: t.teamInvite,
};

type NoticeData = {
  readonly [K in NoticeKind]: NoticeEmails[K] & { readonly unsubscribeUrl: string };
};

const noticeTemplates: {
  readonly [K in NoticeKind]: (data: NoticeData[K], config: EmailConfig) => EmailContent;
} = {
  instance_disconnected: t.instancesDisconnected,
  webhook_paused: t.webhookPaused,
  export_ready: t.exportReady,
};

/** Só monta (HTML + texto), sem enviar: prévia, testes e a prova nos clientes de e-mail. */
export function renderAccountEmail<K extends AccountKind>(
  kind: K,
  data: AccountEmails[K],
  config: EmailConfig,
): RenderedEmail {
  return render(accountTemplates[kind](data, config), withMascot(config));
}

export function renderNoticeEmail<K extends NoticeKind>(
  kind: K,
  data: NoticeData[K],
  config: EmailConfig,
): RenderedEmail {
  return render(noticeTemplates[kind](data, config), withMascot(config));
}

function withMascot(config: EmailConfig): { mascotUrl?: string } {
  return config.mascotUrl ? { mascotUrl: config.mascotUrl } : {};
}

export interface SendOptions {
  /** Mesma chave, mesmo e-mail: o fornecedor não manda de novo (cron que repete, retry). */
  readonly idempotencyKey?: string;
}

export interface NoticeOptions extends SendOptions {
  /** Dono da preferência e do link de desligar. */
  readonly userId: string;
  readonly preferences?: NoticePreferences;
}

export type SendResult =
  | { readonly status: 'sent'; readonly id: string }
  | { readonly status: 'skipped'; readonly reason: 'notice_disabled' };

export interface MailerOptions {
  readonly sender: EmailSender;
  readonly config: EmailConfig;
  /**
   * Segredo dos links "Desligar avisos". Sem ele, o rodapé aponta para Notificações no painel
   * (pede login, mas continua funcionando).
   */
  readonly unsubscribeSecret?: string;
}

export class Mailer {
  readonly #sender: EmailSender;
  readonly #config: EmailConfig;
  readonly #secret: string | undefined;

  constructor(options: MailerOptions) {
    this.#sender = options.sender;
    this.#config = options.config;
    this.#secret = options.unsubscribeSecret;
  }

  get config(): EmailConfig {
    return this.#config;
  }

  async send<K extends AccountKind>(
    kind: K,
    to: string,
    data: AccountEmails[K],
    options: SendOptions = {},
  ): Promise<SendResult> {
    return this.#deliver(kind, to, renderAccountEmail(kind, data, this.#config), options);
  }

  /**
   * Confirmação de quem entrou na lista de espera (F1-04). Use uma `idempotencyKey` derivada do
   * e-mail (sem o e-mail em claro): uma nova tentativa não manda duas confirmações.
   */
  async sendWaitlistConfirmation(
    to: string,
    data: t.WaitlistConfirmationData,
    options: SendOptions = {},
  ): Promise<SendResult> {
    return this.#deliver(
      'waitlist_confirmation',
      to,
      renderWaitlistConfirmation(data, this.#config),
      options,
    );
  }

  async notify<K extends NoticeKind>(
    kind: K,
    to: string,
    data: NoticeEmails[K],
    options: NoticeOptions,
  ): Promise<SendResult> {
    if (!noticeEnabled(options.preferences, kind)) {
      return { status: 'skipped', reason: 'notice_disabled' };
    }
    const link = this.#secret
      ? unsubscribeUrl(
          this.#config,
          await createUnsubscribeToken(this.#secret, { userId: options.userId, kind }),
        )
      : panelUrl(this.#config, panelPaths.notificacoes);
    const full = { ...data, unsubscribeUrl: link } as NoticeData[K];
    return this.#deliver(kind, to, renderNoticeEmail(kind, full, this.#config), options);
  }

  async #deliver(
    kind: EmailKind,
    to: string,
    email: RenderedEmail,
    options: SendOptions,
  ): Promise<SendResult> {
    const sent = await this.#sender.send({
      from: this.#config.from,
      to,
      subject: email.subject,
      html: email.html,
      text: email.text,
      tags: [{ name: 'kind', value: kind }],
      ...(this.#config.replyTo ? { replyTo: this.#config.replyTo } : {}),
      ...(options.idempotencyKey ? { idempotencyKey: options.idempotencyKey } : {}),
    });
    return { status: 'sent', id: sent.id };
  }
}

/** Mailer de produção a partir do ambiente, ou `null` se faltar chave, remetente ou painel. */
export function mailerFromEnv(
  env: EmailEnv,
  options: { fetch?: typeof fetch } = {},
): Mailer | null {
  const config = emailConfigFromEnv(env);
  const sender = millionSendFromEnv(env, options);
  if (!config || !sender) return null;
  const secret = env.EMAIL_UNSUBSCRIBE_SECRET?.trim();
  return new Mailer({ sender, config, ...(secret ? { unsubscribeSecret: secret } : {}) });
}

// ------------------------------------------------------------------------------------------------
// Link mágico da F2-01 (`apps/api/src/auth/mailer.ts`)
// ------------------------------------------------------------------------------------------------

/** Mesmo formato do `MagicLinkMessage` da API. */
export interface MagicLinkRequest {
  readonly to: string;
  /** Link de uso único. Nunca vai para log, Sentry ou resposta HTTP. */
  readonly url: string;
}

export type MagicLinkSender = (message: MagicLinkRequest) => Promise<void>;

/**
 * Função no formato do `MagicLinkMailer` da API. O erro do envio sobe sem o link (a mensagem do
 * `EmailError` só tem status e nome do erro do fornecedor).
 */
export function createMagicLinkSender(
  mailer: Mailer,
  options: { expiresInMinutes?: number } = {},
): MagicLinkSender {
  return async ({ to, url }) => {
    await mailer.send('magic_link', to, {
      email: to,
      url,
      ...(options.expiresInMinutes ? { expiresInMinutes: options.expiresInMinutes } : {}),
    });
  };
}

/** O que a API liga no lugar do `unconfiguredMailer`; `null` sem configuração completa. */
export function magicLinkSenderFromEnv(
  env: EmailEnv,
  options: { fetch?: typeof fetch; expiresInMinutes?: number } = {},
): MagicLinkSender | null {
  const mailer = mailerFromEnv(env, options.fetch ? { fetch: options.fetch } : {});
  if (!mailer) return null;
  return createMagicLinkSender(
    mailer,
    options.expiresInMinutes ? { expiresInMinutes: options.expiresInMinutes } : {},
  );
}
