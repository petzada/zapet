// Cards de entrar, link enviado e link expirado (entrada.html, quadros 01, 02, 03, 07, 08 e S1).
// No beta fechado (F2-16), o mesmo card de entrar ganha a variante do convite do beta.
import { type FormEvent, type ReactNode, useId, useRef, useState } from 'react';
import { Icon } from '../shell';
import type { SignupLinkResult } from './api';
import {
  emailProblem,
  humanWait,
  type LastLogin,
  MAGIC_LINK_MINUTES,
  RESEND_SECONDS,
} from './onboarding';
import {
  CardBanner,
  Ext,
  GoogleMark,
  InlineError,
  legalLinks,
  Mascot,
  Note,
  Timer,
  useCountdown,
} from './parts';

/** Resultado de pedir o link; `offline` quando a chamada nem chegou na API. */
export type LinkOutcome = SignupLinkResult | { readonly status: 'offline' };

export type CardProblem = 'google' | 'google_closed' | 'robot' | 'failed' | 'invite_mismatch';

/** Convite para uma organização (quadro 07). */
export interface Invite {
  readonly inviterName: string;
  readonly organizationName: string;
  /** Papel já em texto de tela, por exemplo "desenvolvedor". */
  readonly roleLabel: string;
  /** Validade já em texto de tela, por exemplo "17/12". */
  readonly expiresLabel: string;
}

const problemText: Record<CardProblem, ReactNode> = {
  google_closed: (
    <>
      <b>Não deu para entrar com o Google.</b> A janela foi fechada antes do fim. Tente de novo ou
      use o e-mail.
    </>
  ),
  google: (
    <>
      <b>Não deu para entrar com o Google.</b> Tente de novo ou use o e-mail.
    </>
  ),
  robot: (
    <>
      <b>Não conseguimos confirmar que é uma pessoa pedindo o link.</b> Recarregue a página e tente
      de novo.
    </>
  ),
  failed: (
    <>
      <b>Não conseguimos enviar o link agora.</b> Tente de novo em instantes ou continue com Google.
    </>
  ),
  invite_mismatch: (
    <>
      <b>Este convite é para outro e-mail.</b> Entre com o e-mail que recebeu o convite.
    </>
  ),
};

/** O convite do beta só vale para o e-mail convidado (F2-14). */
export const INVITE_MISMATCH =
  'Este convite é para outro e-mail. Use o e-mail que recebeu o convite.';

const INVALID_ON_SERVER = 'Esse e-mail não parece completo. Confira o endereço, com o @.';

interface EmailFormProps {
  readonly initialEmail: string;
  readonly autoFocus: boolean;
  readonly buttonLabel: string;
  readonly onSend: (email: string) => Promise<LinkOutcome>;
  readonly onProblem: (problem: CardProblem | null) => void;
  /** Confere algo fora do campo antes de enviar (o aceite do convite); `false` segura o envio. */
  readonly beforeSend?: () => boolean;
}

/** Campo de e-mail + botão de pedir o link, com os estados da folha S1. */
function EmailForm({
  initialEmail,
  autoFocus,
  buttonLabel,
  onSend,
  onProblem,
  beforeSend,
}: EmailFormProps) {
  const [email, setEmail] = useState(initialEmail);
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const limit = useCountdown();
  const [limited, setLimited] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const id = useId();
  const waiting = limited && limit.seconds > 0;

  async function submit(event: FormEvent): Promise<void> {
    event.preventDefault();
    if (sending || waiting) return;
    const problem = emailProblem(email);
    setError(problem);
    if (problem) {
      inputRef.current?.focus();
      return;
    }
    if (beforeSend && !beforeSend()) return;
    onProblem(null);
    setSending(true);
    const result = await onSend(email.trim().toLowerCase());
    setSending(false);
    if (result.status === 'rate_limited') {
      setLimited(true);
      limit.start(result.retryAfterSeconds);
    } else if (result.status === 'invalid_email') {
      setError(INVALID_ON_SERVER);
    } else if (result.status === 'refused' && result.reason === 'invite_email_mismatch') {
      setError(INVITE_MISMATCH);
      inputRef.current?.focus();
    } else if (result.status === 'robot' || result.status === 'failed') {
      onProblem(result.status);
    }
  }

  return (
    <form className="stack" noValidate onSubmit={(event) => void submit(event)}>
      <div className="field">
        <label htmlFor={`${id}-email`}>E-mail</label>
        <input
          ref={inputRef}
          id={`${id}-email`}
          className={error ? 'inp e' : 'inp'}
          type="email"
          name="email"
          autoComplete="email"
          inputMode="email"
          placeholder="voce@empresa.com.br"
          // biome-ignore lint/a11y/noAutofocus: tela de um campo só; o foco já começa nele (quadro 01).
          autoFocus={autoFocus}
          value={email}
          disabled={sending}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? `${id}-error` : undefined}
          onChange={(event) => {
            setEmail(event.target.value);
            if (error) setError(null);
          }}
          onBlur={() => {
            if (email.trim()) setError(emailProblem(email));
          }}
        />
        {error && <InlineError id={`${id}-error`}>{error}</InlineError>}
      </div>
      {waiting && (
        <Note kind="warn" icon="clock">
          <b>Você pediu muitos links em poucos minutos.</b>{' '}
          {`Espere ${humanWait(limit.seconds)} para pedir outro. O último link enviado continua valendo.`}
        </Note>
      )}
      <button
        type="submit"
        className={sending ? 'btn pri lg full l' : 'btn pri lg full'}
        aria-busy={sending || undefined}
        disabled={waiting}
      >
        {buttonLabel}
        {sending && <span className="sp" />}
      </button>
    </form>
  );
}

function GoogleButton({
  last,
  onGoogle,
  onProblem,
  beforeSend,
}: {
  readonly last: boolean;
  readonly onGoogle: () => Promise<boolean>;
  readonly onProblem: (problem: CardProblem | null) => void;
  readonly beforeSend?: () => boolean;
}) {
  const [loading, setLoading] = useState(false);

  async function go(): Promise<void> {
    if (loading) return;
    if (beforeSend && !beforeSend()) return;
    onProblem(null);
    setLoading(true);
    // Deu certo: o navegador já está indo para o Google, e o botão segue carregando.
    if (await onGoogle()) return;
    setLoading(false);
    onProblem('google');
  }

  return (
    <button
      type="button"
      className={loading ? 'btn sec lg full gbtn l' : 'btn sec lg full gbtn'}
      aria-busy={loading || undefined}
      onClick={() => void go()}
    >
      <GoogleMark />
      Continuar com Google
      {last && <span className="last">último acesso</span>}
      {loading && <span className="sp" />}
    </button>
  );
}

function initials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  return ((words[0]?.[0] ?? '') + (words[1]?.[0] ?? '')).toUpperCase();
}

/**
 * Beta fechado (F2-16, D-97):
 * - `closed`: cadastro fechado e sem link de convite; o card serve para quem já tem conta e
 *   oferece o "Pedir convite";
 * - `beta_invite`: chegou pelo link do convite do beta; cria a conta com o aceite dos termos.
 */
export type LoginVariant = 'default' | 'closed' | 'beta_invite';

export interface LoginCardProps {
  /** O que este navegador lembra do último acesso (quadro 02). */
  readonly last: LastLogin | null;
  readonly invite?: Invite | null;
  readonly variant?: LoginVariant;
  /** "Pedir convite" (cadastro fechado). */
  readonly onAskInvite?: () => void;
  /** Aviso que já chega pronto, por exemplo a volta do Google com erro. */
  readonly initialProblem?: CardProblem | null;
  /** E-mail já digitado antes de trocar de tela ("Trocar" no link enviado). */
  readonly email?: string;
  readonly onSendLink: (email: string) => Promise<LinkOutcome>;
  /** `true` quando o navegador já está indo para o Google. */
  readonly onGoogle: () => Promise<boolean>;
}

export function LoginCard({
  last,
  invite,
  variant = 'default',
  onAskInvite,
  initialProblem,
  email,
  onSendLink,
  onGoogle,
}: LoginCardProps) {
  const [problem, setProblem] = useState<CardProblem | null>(initialProblem ?? null);
  const [accepted, setAccepted] = useState(false);
  const [termsMissing, setTermsMissing] = useState(false);
  const termsId = useId();
  const betaInvite = variant === 'beta_invite' && !invite;
  const heading = invite
    ? { title: 'Entre para aceitar o convite', lead: 'Use o e-mail que recebeu o convite.' }
    : betaInvite
      ? {
          title: 'Seu convite para o beta chegou',
          lead: 'Crie sua conta com o e-mail que recebeu o convite. Sem senha.',
        }
      : last
        ? { title: 'Que bom te ver de novo', lead: 'Entre do mesmo jeito da última vez.' }
        : variant === 'closed'
          ? {
              title: 'Entre na sua conta',
              lead: 'O Zapet está em beta fechado: conta nova só com convite.',
            }
          : {
              title: 'Entre ou crie sua conta',
              lead: 'Mesmo caminho para as duas coisas. Sem senha.',
            };
  const initialEmail = email ?? (invite || betaInvite ? '' : (last?.email ?? ''));
  // Clickwrap do cadastro pelo convite: a caixa nunca começa marcada e segura os dois botões.
  const checkTerms = betaInvite
    ? () => {
        setTermsMissing(!accepted);
        return accepted;
      }
    : undefined;

  return (
    <div className="acard">
      {invite && (
        <div className="invite">
          <div className="avt" aria-hidden="true">
            {initials(invite.inviterName)}
          </div>
          <div>
            <b>{`${invite.inviterName} te convidou para ${invite.organizationName}`}</b>
            <span>{`Papel: ${invite.roleLabel} · convite vale até ${invite.expiresLabel}`}</span>
          </div>
        </div>
      )}
      {problem && <CardBanner>{problemText[problem]}</CardBanner>}
      <div>
        <h1>{heading.title}</h1>
        <p className="lead">{heading.lead}</p>
      </div>
      <GoogleButton
        last={!invite && !betaInvite && last?.method === 'google'}
        onGoogle={onGoogle}
        onProblem={setProblem}
        {...(checkTerms && { beforeSend: checkTerms })}
      />
      <div className="or">ou com e-mail</div>
      <EmailForm
        initialEmail={initialEmail}
        autoFocus={!initialEmail}
        buttonLabel={betaInvite ? 'Criar conta com o link' : 'Enviar link de acesso'}
        onSend={onSendLink}
        onProblem={setProblem}
        {...(checkTerms && { beforeSend: checkTerms })}
      />
      {betaInvite ? (
        <>
          <TermsCheck
            accepted={accepted}
            describedBy={termsMissing ? termsId : undefined}
            onChange={(value) => {
              setAccepted(value);
              if (value) setTermsMissing(false);
            }}
          />
          {termsMissing && (
            <InlineError id={termsId}>Falta aceitar os termos para criar a conta.</InlineError>
          )}
          <p className="fine">{`Mandamos um link que vale ${MAGIC_LINK_MINUTES} minutos.`}</p>
        </>
      ) : (
        <p className="fine">
          {`Mandamos um link que vale ${MAGIC_LINK_MINUTES} minutos. Ao continuar, você aceita os `}
          <Ext href={legalLinks.terms} strong>
            termos de uso
          </Ext>
          .
          {variant === 'closed' && onAskInvite && (
            <>
              {' Ainda não tem convite? '}
              <button type="button" className="lnk" onClick={onAskInvite}>
                Pedir convite
              </button>
            </>
          )}
        </p>
      )}
    </div>
  );
}

/** Aceite ativo dos termos (D-93.16), o mesmo texto do passo das perguntas (quadro 04). */
export function TermsCheck({
  accepted,
  describedBy,
  onChange,
}: {
  readonly accepted: boolean;
  readonly describedBy?: string | undefined;
  readonly onChange: (accepted: boolean) => void;
}) {
  return (
    <label className="terms">
      <input
        className="sr"
        type="checkbox"
        checked={accepted}
        aria-describedby={describedBy}
        aria-invalid={describedBy ? true : undefined}
        onChange={(event) => onChange(event.target.checked)}
      />
      <span className={accepted ? 'cbx on' : 'cbx'} aria-hidden="true">
        <Icon name="check" />
      </span>
      <span>
        Li e aceito os{' '}
        <Ext href={legalLinks.terms} strong>
          termos de uso
        </Ext>{' '}
        e a{' '}
        <Ext href={legalLinks.privacy} strong>
          política de privacidade
        </Ext>
        . Sei que a conexão é pelo WhatsApp Web (não oficial) e que o WhatsApp pode desconectar um
        número.
      </span>
    </label>
  );
}

export interface SentCardProps {
  readonly email: string;
  /** "Trocar": volta para o card de entrar, com o e-mail no campo. */
  readonly onChangeEmail: () => void;
  readonly onResend: (email: string) => Promise<LinkOutcome>;
}

type ResendState = 'idle' | 'sending' | 'resent' | 'limited' | 'failed';

export function SentCard({ email, onChangeEmail, onResend }: SentCardProps) {
  const wait = useCountdown(RESEND_SECONDS);
  const [state, setState] = useState<ResendState>('idle');

  async function resend(): Promise<void> {
    if (state === 'sending') return;
    setState('sending');
    const result = await onResend(email);
    if (result.status === 'sent') {
      wait.start(RESEND_SECONDS);
      setState('resent');
    } else if (result.status === 'rate_limited') {
      wait.start(result.retryAfterSeconds);
      setState('limited');
    } else {
      setState('failed');
    }
  }

  return (
    <>
      <Mascot pose="esperando" />
      <div className="acard">
        <div>
          <h1>Confira seu e-mail</h1>
          <p className="lead">
            {`Mandamos um link de acesso. Ele vale ${MAGIC_LINK_MINUTES} minutos e entra direto, sem senha.`}
          </p>
        </div>
        <div className="addr">
          <Icon name="send" />
          <span>{email}</span>
          <button type="button" className="lnk" onClick={onChangeEmail}>
            Trocar
          </button>
        </div>
        <div className="row">
          <a
            className="btn sec grow"
            href="https://mail.google.com/"
            target="_blank"
            rel="noreferrer"
          >
            <Icon name="ext" />
            Abrir o Gmail
          </a>
          <a
            className="btn sec grow"
            href="https://outlook.live.com/mail/"
            target="_blank"
            rel="noreferrer"
          >
            <Icon name="ext" />
            Abrir o Outlook
          </a>
        </div>
        {state === 'limited' && wait.seconds > 0 && (
          <Note kind="warn" icon="clock">
            <b>Você pediu muitos links em poucos minutos.</b>{' '}
            {`Espere ${humanWait(wait.seconds)} para pedir outro. O último link enviado continua valendo.`}
          </Note>
        )}
        {state === 'failed' && (
          <InlineError>Não conseguimos reenviar agora. Tente de novo em instantes.</InlineError>
        )}
        <div className="sp-between">
          <span>
            {state === 'resent'
              ? 'Mandamos outro link. O anterior deixou de valer.'
              : 'Não chegou? Olhe o spam e as Promoções.'}
          </span>
          {wait.seconds > 0 ? (
            <Timer label="Reenviar em" seconds={wait.seconds} />
          ) : (
            <button
              type="button"
              className="lnk"
              disabled={state === 'sending'}
              aria-busy={state === 'sending' || undefined}
              onClick={() => void resend()}
            >
              Reenviar link
            </button>
          )}
        </div>
      </div>
    </>
  );
}

export interface ExpiredCardProps {
  readonly initialEmail: string;
  readonly onSendLink: (email: string) => Promise<LinkOutcome>;
  readonly onGoogle: () => Promise<boolean>;
}

/** Link expirado ou já usado (quadro 08). */
export function ExpiredCard({ initialEmail, onSendLink, onGoogle }: ExpiredCardProps) {
  const [problem, setProblem] = useState<CardProblem | null>(null);

  async function google(): Promise<void> {
    setProblem(null);
    if (!(await onGoogle())) setProblem('google');
  }

  return (
    <>
      <Mascot pose="preocupado" />
      <div className="acard">
        {problem && <CardBanner>{problemText[problem]}</CardBanner>}
        <div>
          <h1>Este link não vale mais</h1>
          <p className="lead">
            {`Ele expirou (vale ${MAGIC_LINK_MINUTES} minutos) ou já foi usado. Cada link entra uma vez só.`}
          </p>
        </div>
        <EmailForm
          initialEmail={initialEmail}
          autoFocus={!initialEmail}
          buttonLabel="Mandar outro link"
          onSend={onSendLink}
          onProblem={setProblem}
        />
        <p className="fine">
          Ou{' '}
          <button type="button" className="lnk" onClick={() => void google()}>
            continue com Google
          </button>
          .
        </p>
      </div>
    </>
  );
}

/** Esqueleto do card no tamanho final (S1, "Volta do Google carregando"). */
export function LoadingCard() {
  return (
    <div className="acard" role="status" aria-busy="true" aria-label="Abrindo sua conta">
      <div className="sk" />
      <div className="sk" />
      <div className="sk" />
      <div className="sk" />
    </div>
  );
}
