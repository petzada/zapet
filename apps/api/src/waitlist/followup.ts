// Depois do cadastro na lista de espera (F1-04): o lead já está no Neon; aqui ele vai para o
// segmento do MillionSend e, se entrou agora, recebe a confirmação (sem bônus, D-98).
//
// Roda em `waitUntil`, depois da resposta: nada aqui muda o que o site vê. Toda falha é engolida
// e avisada por `onFailure` (log com metadados e Sentry), nunca derruba o cadastro.
// - Sem `MILLIONSEND_API_KEY` ou sem `MILLIONSEND_WAITLIST_SEGMENT_ID`: não sincroniza o contato.
// - Sem o Mailer (chave, `EMAIL_FROM`, `EMAIL_APP_URL`): não manda a confirmação.
// - Quem já estava na lista (`created: false`) não recebe outra confirmação; o contato é
//   sincronizado de novo (cobre os leads gravados antes desta fatia).
// - A confirmação leva `Idempotency-Key` derivada do e-mail (hash, sem o e-mail em claro): uma
//   repetição não manda duas.
import type { ContactList, Mailer } from '@zapet/emails';

export type WaitlistFollowUpStep = 'contact' | 'preferences_link' | 'confirmation';

export interface WaitlistFollowUpDeps {
  /** Contatos do MillionSend; `null` sem chave configurada. */
  readonly contacts: ContactList | null;
  /** UUID do segmento "Zapet — lista de espera"; `null` sem configuração. */
  readonly segmentId: string | null;
  /** Envio da confirmação; `null` sem configuração completa. */
  readonly mailer: Mailer | null;
  /** Origem do site para o link do e-mail (a primeira de `SITE_ORIGINS`). */
  readonly siteUrl?: string | undefined;
  /** Uma falha, já engolida. Nunca recebe o e-mail. */
  readonly onFailure: (step: WaitlistFollowUpStep, error: unknown) => void;
}

export interface WaitlistLead {
  readonly email: string;
  /** `true` se entrou agora; `false` se já estava na lista. */
  readonly created: boolean;
}

/** Nunca rejeita. */
export async function waitlistFollowUp(
  deps: WaitlistFollowUpDeps,
  lead: WaitlistLead,
): Promise<void> {
  let contactId: string | null = null;
  if (deps.contacts && deps.segmentId) {
    try {
      contactId = (await deps.contacts.addToSegment(lead.email, deps.segmentId)).id;
    } catch (error) {
      deps.onFailure('contact', error);
    }
  }

  if (!lead.created || !deps.mailer) return;

  let leaveUrl: string | undefined;
  if (deps.contacts && contactId) {
    try {
      leaveUrl = await deps.contacts.preferencesLink(contactId);
    } catch (error) {
      // Sem o link, o rodapé diz para responder pedindo para sair; a confirmação sai igual.
      deps.onFailure('preferences_link', error);
    }
  }

  try {
    await deps.mailer.sendWaitlistConfirmation(
      lead.email,
      {
        email: lead.email,
        ...(deps.siteUrl ? { siteUrl: deps.siteUrl } : {}),
        ...(leaveUrl ? { leaveUrl } : {}),
      },
      { idempotencyKey: await confirmationKey(lead.email) },
    );
  } catch (error) {
    deps.onFailure('confirmation', error);
  }
}

/** `waitlist-confirmation-<sha256 do e-mail, 32 hex>`: estável e sem o e-mail em claro. */
export async function confirmationKey(email: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(email.trim().toLowerCase()),
  );
  const hex = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
  return `waitlist-confirmation-${hex.slice(0, 32)}`;
}
