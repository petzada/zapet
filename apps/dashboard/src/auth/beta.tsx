// Beta fechado por convite (F2-16, D-97): os cards de quando o cadastro não pode seguir e o
// "Pedir convite", que grava na mesma lista de espera do site. O desenho (entrada.html) não tem
// estes quadros: seguem o card de link expirado (quadro 08) e as peças da folha S1.
import { type FormEvent, useEffect, useId, useRef, useState } from 'react';
import { Icon } from '../shell';
import type { RequestInviteResult } from './api';
import { emailProblem } from './onboarding';
import { CardBanner, Ext, InlineError, legalLinks, Mascot } from './parts';

/** Por que a pessoa não pode criar conta agora. */
export type ClosedReason = 'invite_required' | 'invite_invalid' | 'no_account';

/** Resultado do "Pedir convite"; `offline` quando a chamada nem chegou na API. */
export type InviteRequestOutcome = RequestInviteResult | { readonly status: 'offline' };

const closedText: Record<ClosedReason, { readonly title: string; readonly lead: string }> = {
  invite_required: {
    title: 'O Zapet está em beta fechado',
    lead: 'Só cria conta quem recebeu convite. Peça o seu: avisamos por e-mail quando abrir uma vaga.',
  },
  invite_invalid: {
    title: 'Este convite não vale mais',
    lead: 'Ele expirou, já foi usado ou foi trocado por um mais novo. Abra o convite mais recente ou peça outro.',
  },
  no_account: {
    title: 'Você não faz parte de um time no Zapet',
    lead: 'Seu acesso ao time foi removido ou o convite não foi aceito. Peça um convite novo a quem administra o time, ou peça o seu convite do beta para ter uma conta própria.',
  },
};

type FormProblem = 'consent' | 'stale' | 'robot' | 'failed';

const formProblemText: Record<Exclude<FormProblem, 'consent'>, string> = {
  stale: 'O texto do aceite mudou desde que a página abriu. Recarregue e envie de novo.',
  robot: 'Não conseguimos confirmar que é uma pessoa pedindo. Recarregue a página e tente de novo.',
  failed: 'Não conseguimos salvar o pedido agora. Tente de novo em instantes.',
};

export interface ClosedCardProps {
  readonly reason: ClosedReason;
  readonly initialEmail: string;
  readonly onRequest: (email: string) => Promise<InviteRequestOutcome>;
  /** "Já tenho conta": volta para o card de entrar. */
  readonly onSignIn: () => void;
}

/** Sem convite, ou com um link de convite que não vale mais, com o "Pedir convite". */
export function ClosedCard({ reason, initialEmail, onRequest, onSignIn }: ClosedCardProps) {
  const [email, setEmail] = useState(initialEmail);
  const [consent, setConsent] = useState(false);
  const [emailError, setEmailError] = useState<string | null>(null);
  const [problem, setProblem] = useState<FormProblem | null>(null);
  const [sending, setSending] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const id = useId();
  const text = closedText[reason];
  const headingRef = useRef<HTMLHeadingElement | null>(null);

  // O card troca o de entrar no meio do envio: o foco vai para o título, que diz o que houve.
  useEffect(() => {
    headingRef.current?.focus();
  }, []);

  async function submit(event: FormEvent): Promise<void> {
    event.preventDefault();
    if (sending) return;
    const invalid = emailProblem(email);
    setEmailError(invalid);
    if (invalid) {
      inputRef.current?.focus();
      return;
    }
    if (!consent) {
      setProblem('consent');
      return;
    }
    setProblem(null);
    setSending(true);
    const result = await onRequest(email.trim().toLowerCase());
    setSending(false);
    if (result.status === 'invalid_email') {
      setEmailError('Esse e-mail não parece completo. Confira o endereço, com o @.');
      inputRef.current?.focus();
    } else if (result.status === 'consent') {
      setProblem('stale');
    } else if (result.status === 'robot' || result.status === 'failed') {
      setProblem(result.status);
    }
  }

  return (
    <>
      <Mascot pose={reason === 'invite_invalid' ? 'preocupado' : 'curioso'} />
      <form className="acard" noValidate onSubmit={(event) => void submit(event)}>
        {problem && problem !== 'consent' && <CardBanner>{formProblemText[problem]}</CardBanner>}
        <div>
          <h1 ref={headingRef} tabIndex={-1}>
            {text.title}
          </h1>
          <p className="lead">{text.lead}</p>
        </div>
        <div className="field">
          <label htmlFor={`${id}-email`}>E-mail</label>
          <input
            ref={inputRef}
            id={`${id}-email`}
            className={emailError ? 'inp e' : 'inp'}
            type="email"
            name="email"
            autoComplete="email"
            inputMode="email"
            placeholder="voce@empresa.com.br"
            value={email}
            disabled={sending}
            aria-invalid={emailError ? true : undefined}
            aria-describedby={emailError ? `${id}-error` : undefined}
            onChange={(event) => {
              setEmail(event.target.value);
              if (emailError) setEmailError(null);
            }}
          />
          {emailError && <InlineError id={`${id}-error`}>{emailError}</InlineError>}
        </div>
        <label className="terms">
          <input
            className="sr"
            type="checkbox"
            checked={consent}
            aria-invalid={problem === 'consent' ? true : undefined}
            aria-describedby={problem === 'consent' ? `${id}-consent` : undefined}
            onChange={(event) => {
              setConsent(event.target.checked);
              if (problem === 'consent') setProblem(null);
            }}
          />
          <span className={consent ? 'cbx on' : 'cbx'} aria-hidden="true">
            <Icon name="check" />
          </span>
          <span>
            Aceito receber e-mails do Zapet sobre o beta. Dá para sair com 1 clique. Veja a{' '}
            <Ext href={legalLinks.privacy} strong>
              política de privacidade
            </Ext>
            .
          </span>
        </label>
        {problem === 'consent' && (
          <InlineError id={`${id}-consent`}>
            Marque o aceite para a gente poder te avisar.
          </InlineError>
        )}
        <button
          type="submit"
          className={sending ? 'btn pri lg full l' : 'btn pri lg full'}
          aria-busy={sending || undefined}
        >
          Pedir convite
          {sending && <span className="sp" />}
        </button>
        <p className="fine">
          Já tem conta?{' '}
          <button type="button" className="lnk" onClick={onSignIn}>
            Entrar com seu e-mail
          </button>
          .
        </p>
      </form>
    </>
  );
}

export interface RequestedCardProps {
  readonly email: string;
  /** Data em que já estava na lista, como "02/12"; sem ela, o pedido é novo. */
  readonly since?: string;
  readonly onBack: () => void;
}

/** "Pedir convite" enviado. */
export function RequestedCard({ email, since, onBack }: RequestedCardProps) {
  return (
    <>
      <Mascot pose="esperando" />
      <div className="acard" role="status">
        <div>
          <h1>{since ? 'Você já está na lista' : 'Pedido anotado'}</h1>
          <p className="lead">
            {since
              ? `Seu pedido é de ${since}. Avisamos neste e-mail quando abrir uma vaga no beta.`
              : 'Avisamos neste e-mail quando abrir uma vaga no beta. O convite chega com um link só seu.'}
          </p>
        </div>
        <div className="addr">
          <Icon name="send" />
          <span>{email}</span>
        </div>
        <p className="fine">
          Já tem conta?{' '}
          <button type="button" className="lnk" onClick={onBack}>
            Entrar
          </button>
          .
        </p>
      </div>
    </>
  );
}
