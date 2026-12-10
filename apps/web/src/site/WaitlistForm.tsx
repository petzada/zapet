import { mascot } from '@zapet/ui';
import comemorando from '@zapet/ui/mascote/comemorando.webp';
import { type FormEvent, useState } from 'react';
import { Icon } from './Icon.tsx';
import { LINKS } from './links.ts';
import {
  EMAIL_PROBLEM_MESSAGES,
  type EmailProblem,
  emailProblem,
  submitWaitlist,
  type WaitlistSubmit,
} from './waitlist.ts';

type Phase =
  | { kind: 'idle' }
  | { kind: 'invalid'; problem: EmailProblem }
  | { kind: 'noconsent' }
  | { kind: 'sending' }
  | { kind: 'duplicate'; since: string }
  | { kind: 'failed' }
  | { kind: 'ok'; email: string };

interface WaitlistFormProps {
  /** Id do formulário; o campo de e-mail fica com `<id>-email`. */
  id: string;
  submit?: WaitlistSubmit;
}

/**
 * Formulário da lista de espera (quadro S1 de site.html): só o e-mail e o aceite.
 * Valida ao enviar, não enquanto a pessoa digita. Ao entrar, só o campo vira a mensagem
 * de sucesso, com a mesma altura: nada em volta sai do lugar.
 */
export function WaitlistForm({ id, submit = submitWaitlist }: WaitlistFormProps) {
  const [email, setEmail] = useState('');
  const [consent, setConsent] = useState(false);
  const [focused, setFocused] = useState(false);
  const [phase, setPhase] = useState<Phase>({ kind: 'idle' });

  const emailId = `${id}-email`;
  const messageId = `${id}-msg`;

  async function onSubmit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (phase.kind === 'sending') return;
    const problem = emailProblem(email);
    if (problem !== null) {
      setPhase({ kind: 'invalid', problem });
      return;
    }
    if (!consent) {
      setPhase({ kind: 'noconsent' });
      return;
    }
    const clean = email.trim();
    setPhase({ kind: 'sending' });
    try {
      const result = await submit(clean);
      if (result.status === 'ok') setPhase({ kind: 'ok', email: clean });
      else if (result.status === 'duplicate') setPhase({ kind: 'duplicate', since: result.since });
      else setPhase({ kind: 'failed' });
    } catch {
      setPhase({ kind: 'failed' });
    }
  }

  if (phase.kind === 'ok') {
    return (
      <div className="wl" id={id}>
        <div className="row ok" role="status">
          <img
            src={comemorando}
            alt=""
            width={mascot.comemorando.width}
            height={mascot.comemorando.height}
          />
          <span className="okt">
            <b>Pronto, você está na lista!</b>
            <span>Confirmação enviada para {phase.email}</span>
          </span>
        </div>
        <div className="msg mut">
          <Icon name="spark" />
          <span>Chamamos a lista em turmas, por ordem de chegada.</span>
        </div>
      </div>
    );
  }

  const sending = phase.kind === 'sending';
  const invalid = phase.kind === 'invalid';
  const noConsent = phase.kind === 'noconsent';
  const rowClass = ['row', invalid ? 'e' : focused ? 'f' : ''].filter(Boolean).join(' ');
  const hasMessage = phase.kind !== 'idle' && !sending;

  return (
    <form className="wl" id={id} noValidate onSubmit={onSubmit}>
      <div className={rowClass}>
        <input
          className="in"
          id={emailId}
          type="email"
          name="email"
          autoComplete="email"
          inputMode="email"
          placeholder="seu@email.com"
          aria-label="Seu e-mail"
          aria-invalid={invalid}
          aria-describedby={hasMessage ? messageId : undefined}
          readOnly={sending}
          value={email}
          onChange={(event) => {
            setEmail(event.target.value);
            if (phase.kind !== 'idle' && phase.kind !== 'noconsent') setPhase({ kind: 'idle' });
          }}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
        />
        <button
          type="submit"
          className={sending ? 'btn pri lg l' : 'btn pri lg'}
          aria-busy={sending}
          aria-label={sending ? 'Entrando na lista' : undefined}
        >
          Entrar na lista
          {sending ? <span className="sp" /> : null}
        </button>
      </div>

      {invalid ? <ProblemLine id={messageId} problem={phase.problem} /> : null}
      {noConsent ? (
        <div className="msg err" id={messageId} role="alert">
          <Icon name="alert" />
          <span>Marque o aceite abaixo para a gente poder te avisar.</span>
        </div>
      ) : null}
      {phase.kind === 'duplicate' ? (
        <div className="msg mut" id={messageId} role="status">
          <Icon name="clock" />
          <span>
            Você já está na lista desde {phase.since}. Avisamos neste e-mail quando abrir o beta.
          </span>
        </div>
      ) : null}
      {phase.kind === 'failed' ? (
        <div className="msg err" id={messageId} role="alert">
          <Icon name="alert" />
          <span>
            Não conseguimos salvar agora. Seu e-mail continua aí:{' '}
            <button type="submit" className="retry">
              tentar de novo
            </button>
            .
          </span>
        </div>
      ) : null}

      <label className={noConsent ? 'cons e' : 'cons'}>
        <span className={consent ? 'cbx on' : 'cbx'}>
          <input
            type="checkbox"
            name="consent"
            required
            aria-invalid={noConsent}
            checked={consent}
            onChange={(event) => {
              setConsent(event.target.checked);
              if (noConsent) setPhase({ kind: 'idle' });
            }}
          />
          <Icon name="check" />
        </span>
        <span>
          Aceito receber e-mails do Zapet sobre o beta. Dá para sair com 1 clique.{' '}
          <a href={LINKS.privacy}>Privacidade</a>
        </span>
      </label>
    </form>
  );
}

function ProblemLine({ id, problem }: { id: string; problem: EmailProblem }) {
  const message = EMAIL_PROBLEM_MESSAGES[problem];
  return (
    <div className="msg err" id={id} role="alert">
      <Icon name="alert" />
      <span>
        {message.before}
        {message.strong === undefined ? null : <b>{message.strong}</b>}
        {message.after}
      </span>
    </div>
  );
}
