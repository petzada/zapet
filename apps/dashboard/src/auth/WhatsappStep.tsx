// 1º acesso, passo 2: o WhatsApp de quem se cadastrou, confirmado por código (D-82).
// Quadros 05 e 06 de entrada.html e a folha S2. O serviço é injetado: sem ele (enquanto a
// API da confirmação não existe), a Entrada não mostra este passo.
import { type FormEvent, useEffect, useId, useRef, useState } from 'react';
import { Link } from 'react-router';
import { Icon, paths } from '../shell';
import {
  CODE_LENGTH,
  displayPhone,
  formatPhone,
  humanWait,
  nationalDigits,
  onlyDigits,
  phoneProblem,
  RESEND_SECONDS,
} from './onboarding';
import { Crumb, InlineError, Note, Timer, useCountdown } from './parts';

export type SendCodeResult =
  | { readonly status: 'sent' }
  /** O número não tem WhatsApp (parece fixo). */
  | { readonly status: 'no_whatsapp' }
  /** O número já confirmou outra conta. */
  | { readonly status: 'in_use' }
  | { readonly status: 'locked'; readonly retryAfterSeconds: number }
  | { readonly status: 'failed' };

export type ConfirmCodeResult =
  | { readonly status: 'confirmed' }
  | { readonly status: 'wrong'; readonly attemptsLeft: number }
  | { readonly status: 'expired' }
  /** Tentativas esgotadas: trava por um tempo. */
  | { readonly status: 'locked'; readonly retryAfterSeconds: number }
  | { readonly status: 'failed' };

export interface WhatsappVerifier {
  /** `phone` em E.164, por exemplo `+5511987654321`. */
  sendCode(phone: string): Promise<SendCodeResult>;
  confirmCode(phone: string, code: string): Promise<ConfirmCodeResult>;
}

/** Quanto tempo a marca verde fica na tela antes de abrir o Início. */
const CONFIRMED_PAUSE_MS = 900;

const e164 = (digits: string): string => `+55${digits}`;

export interface WhatsappStepProps {
  readonly verifier: WhatsappVerifier;
  readonly totalSteps: number;
  readonly onBack: () => void;
  readonly onDone: () => void;
}

export function WhatsappStep({ verifier, totalSteps, onBack, onDone }: WhatsappStepProps) {
  const [digits, setDigits] = useState('');
  const [stage, setStage] = useState<'phone' | 'code'>('phone');

  return stage === 'phone' ? (
    <PhoneCard
      verifier={verifier}
      totalSteps={totalSteps}
      digits={digits}
      onDigits={setDigits}
      onBack={onBack}
      onSent={() => setStage('code')}
    />
  ) : (
    <CodeCard
      verifier={verifier}
      totalSteps={totalSteps}
      digits={digits}
      onChangeNumber={() => setStage('phone')}
      onDone={onDone}
    />
  );
}

type PhoneProblem =
  | { readonly kind: 'field'; readonly text: string }
  | { readonly kind: 'in_use' }
  | { readonly kind: 'locked'; readonly seconds: number };

function PhoneCard({
  verifier,
  totalSteps,
  digits,
  onDigits,
  onBack,
  onSent,
}: {
  readonly verifier: WhatsappVerifier;
  readonly totalSteps: number;
  readonly digits: string;
  readonly onDigits: (digits: string) => void;
  readonly onBack: () => void;
  readonly onSent: () => void;
}) {
  const [problem, setProblem] = useState<PhoneProblem | null>(null);
  const [sending, setSending] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const id = useId();
  const fieldError = problem?.kind === 'field' ? problem.text : null;

  async function submit(event: FormEvent): Promise<void> {
    event.preventDefault();
    if (sending) return;
    const invalid = phoneProblem(digits);
    if (invalid) {
      setProblem({ kind: 'field', text: invalid });
      inputRef.current?.focus();
      return;
    }
    setProblem(null);
    setSending(true);
    let result: SendCodeResult;
    try {
      result = await verifier.sendCode(e164(digits));
    } catch {
      result = { status: 'failed' };
    }
    setSending(false);
    if (result.status === 'sent') onSent();
    else if (result.status === 'no_whatsapp') {
      setProblem({
        kind: 'field',
        text: 'Este número não tem WhatsApp. Parece um fixo: use o celular.',
      });
    } else if (result.status === 'in_use') setProblem({ kind: 'in_use' });
    else if (result.status === 'locked') {
      setProblem({ kind: 'locked', seconds: result.retryAfterSeconds });
    } else {
      setProblem({
        kind: 'field',
        text: 'Não conseguimos mandar o código agora. Tente de novo em instantes.',
      });
    }
  }

  function tryAnother(): void {
    onDigits('');
    setProblem(null);
    inputRef.current?.focus();
  }

  return (
    <form className="acard w" noValidate onSubmit={(event) => void submit(event)}>
      <Crumb step={2} total={totalSteps} />
      <div>
        <h1>Qual é o seu WhatsApp?</h1>
        <p className="lead">
          O sandbox entrega as mensagens de teste de verdade só para este número. Mandamos um código
          pelo WhatsApp para confirmar que é seu.
        </p>
      </div>
      <div className="field">
        <label htmlFor={`${id}-phone`}>Seu número</label>
        <div className={fieldError ? 'inp e' : sending ? 'inp d' : 'inp'}>
          <span className="pre">+55</span>
          <input
            ref={inputRef}
            id={`${id}-phone`}
            type="tel"
            name="phone"
            autoComplete="tel-national"
            inputMode="numeric"
            placeholder="(11) 98765-4321"
            // biome-ignore lint/a11y/noAutofocus: passo de um campo só; o foco já começa nele (quadro 05).
            autoFocus
            value={formatPhone(digits)}
            disabled={sending}
            aria-invalid={fieldError ? true : undefined}
            aria-describedby={`${id}-help`}
            onChange={(event) => {
              onDigits(nationalDigits(event.target.value));
              if (problem) setProblem(null);
            }}
          />
        </div>
        {fieldError ? (
          <InlineError id={`${id}-help`}>{fieldError}</InlineError>
        ) : (
          <div className="hint" id={`${id}-help`}>
            Use o celular que fica com você. Não precisa ser o número que vai virar instância.
          </div>
        )}
      </div>
      {problem?.kind === 'in_use' && (
        <>
          <Note kind="warn" icon="alert">
            <b>Este número já confirmou outra conta Zapet.</b> Cada WhatsApp confirma uma conta só.
            Se a outra conta é sua, entre nela; se não reconhece, fale com o suporte.
          </Note>
          <div className="row">
            <button type="button" className="btn sec" onClick={tryAnother}>
              Usar outro número
            </button>
            <Link className="btn gho" to={paths.ajuda}>
              Falar com o suporte
            </Link>
          </div>
        </>
      )}
      {problem?.kind === 'locked' && (
        <Note kind="warn" icon="lock">
          <b>Muitas tentativas erradas.</b>{' '}
          {`Por segurança, espere ${humanWait(problem.seconds)} para pedir outro código. Seu cadastro fica salvo.`}
        </Note>
      )}
      <div className="foot">
        <button type="button" className="btn gho" onClick={onBack} disabled={sending}>
          Voltar
        </button>
        <span className="grow" />
        <button
          type="submit"
          className={sending ? 'btn pri l' : 'btn pri'}
          aria-busy={sending || undefined}
        >
          <Icon name="send" />
          Mandar código pelo WhatsApp
          {sending && <span className="sp" />}
        </button>
      </div>
    </form>
  );
}

type CodeState =
  | { readonly kind: 'typing' }
  | { readonly kind: 'checking' }
  | { readonly kind: 'wrong'; readonly attemptsLeft: number }
  | { readonly kind: 'expired' }
  | { readonly kind: 'locked' }
  | { readonly kind: 'failed' }
  | { readonly kind: 'confirmed' };

function CodeCard({
  verifier,
  totalSteps,
  digits,
  onChangeNumber,
  onDone,
}: {
  readonly verifier: WhatsappVerifier;
  readonly totalSteps: number;
  readonly digits: string;
  readonly onChangeNumber: () => void;
  readonly onDone: () => void;
}) {
  const [code, setCode] = useState('');
  const [state, setState] = useState<CodeState>({ kind: 'typing' });
  const [focused, setFocused] = useState(false);
  const [resending, setResending] = useState(false);
  const resend = useCountdown(RESEND_SECONDS);
  const lock = useCountdown();
  const inputRef = useRef<HTMLInputElement | null>(null);
  const phone = e164(digits);
  const complete = code.length === CODE_LENGTH;
  const locked = state.kind === 'locked';
  const off = locked || state.kind === 'expired' || state.kind === 'confirmed';
  // Depois de um erro, a próxima tecla troca o código inteiro: o foco "volta para a 1ª casa".
  const restart = state.kind === 'wrong';

  useEffect(() => {
    if (state.kind !== 'confirmed') return;
    const timer = setTimeout(onDone, CONFIRMED_PAUSE_MS);
    return () => clearTimeout(timer);
  }, [state.kind, onDone]);

  useEffect(() => {
    if (state.kind !== 'wrong') return;
    inputRef.current?.focus();
    inputRef.current?.select();
  }, [state]);

  async function confirm(event: FormEvent): Promise<void> {
    event.preventDefault();
    if (!complete || off || state.kind === 'checking') return;
    setState({ kind: 'checking' });
    let result: ConfirmCodeResult;
    try {
      result = await verifier.confirmCode(phone, code);
    } catch {
      result = { status: 'failed' };
    }
    if (result.status === 'confirmed') setState({ kind: 'confirmed' });
    else if (result.status === 'wrong') {
      setState({ kind: 'wrong', attemptsLeft: result.attemptsLeft });
    } else if (result.status === 'expired') setState({ kind: 'expired' });
    else if (result.status === 'locked') {
      setCode('');
      lock.start(result.retryAfterSeconds);
      setState({ kind: 'locked' });
    } else setState({ kind: 'failed' });
  }

  async function sendAgain(): Promise<void> {
    if (resending) return;
    setResending(true);
    let result: SendCodeResult;
    try {
      result = await verifier.sendCode(phone);
    } catch {
      result = { status: 'failed' };
    }
    setResending(false);
    if (result.status === 'sent') {
      setCode('');
      setState({ kind: 'typing' });
      resend.start(RESEND_SECONDS);
      inputRef.current?.focus();
    } else if (result.status === 'locked') {
      setCode('');
      lock.start(result.retryAfterSeconds);
      setState({ kind: 'locked' });
    } else setState({ kind: 'failed' });
  }

  const pairClass = ['pair', 'in', restart && 'e', off && state.kind !== 'confirmed' && 'd']
    .filter(Boolean)
    .join(' ');

  return (
    <form className="acard w" noValidate onSubmit={(event) => void confirm(event)}>
      <Crumb step={2} total={totalSteps} />
      <div>
        <h1>Digite o código</h1>
        <p className="lead">
          {`Mandamos ${CODE_LENGTH} números para `}
          <b>{displayPhone(digits)}</b> pelo WhatsApp da Zapet.{' '}
          <button type="button" className="lnk" onClick={onChangeNumber}>
            Trocar número
          </button>
        </p>
      </div>
      {locked && (
        <Note kind="warn" icon="lock">
          <b>Muitas tentativas erradas.</b>{' '}
          {`Por segurança, espere ${humanWait(lock.seconds || 1)} para pedir outro código. Seu cadastro fica salvo.`}
        </Note>
      )}
      <div className="otp">
        <div className="otpbox">
          <div className={pairClass} aria-hidden="true">
            {Array.from({ length: CODE_LENGTH }, (_, index) => index).map((index) => (
              <Digit
                key={index}
                index={index}
                value={code[index] ?? ''}
                focus={focused && !off && !restart && index === code.length}
              />
            ))}
          </div>
          <input
            ref={inputRef}
            type="text"
            name="code"
            inputMode="numeric"
            autoComplete="one-time-code"
            aria-label={`Código de ${CODE_LENGTH} números`}
            maxLength={CODE_LENGTH}
            // biome-ignore lint/a11y/noAutofocus: passo de um campo só; o foco já começa no código (quadro 06).
            autoFocus
            value={code}
            disabled={off || state.kind === 'checking'}
            onFocus={() => setFocused(true)}
            onBlur={() => setFocused(false)}
            onChange={(event) => {
              setCode(onlyDigits(event.target.value).slice(0, CODE_LENGTH));
              if (state.kind !== 'typing') setState({ kind: 'typing' });
            }}
            onPaste={(event) => {
              // Colar distribui as 6 casas, mesmo com espaço ou traço no meio ("482 913").
              event.preventDefault();
              setCode(onlyDigits(event.clipboardData.getData('text')).slice(0, CODE_LENGTH));
              setState({ kind: 'typing' });
            }}
          />
        </div>
        {state.kind === 'wrong' && (
          <InlineError>
            {state.attemptsLeft === 1
              ? 'Código errado. Resta 1 tentativa.'
              : `Código errado. Restam ${state.attemptsLeft} tentativas.`}
          </InlineError>
        )}
        {state.kind === 'failed' && (
          <InlineError>Não conseguimos conferir agora. Tente de novo em instantes.</InlineError>
        )}
        {state.kind === 'expired' && (
          <>
            <InlineError icon="clock">Este código expirou.</InlineError>
            <button
              type="button"
              className={resending ? 'btn sec l' : 'btn sec'}
              aria-busy={resending || undefined}
              onClick={() => void sendAgain()}
            >
              Mandar outro código
              {resending && <span className="sp" />}
            </button>
          </>
        )}
        {locked &&
          (lock.seconds > 0 ? (
            <Timer label="Liberado em" seconds={lock.seconds} />
          ) : (
            <button type="button" className="btn sec" onClick={() => void sendAgain()}>
              Mandar outro código
            </button>
          ))}
        {state.kind === 'confirmed' && (
          <span className="status s-ok" role="status">
            <span className="dot" />
            WhatsApp confirmado
          </span>
        )}
      </div>
      <div className="wa">
        <span>Como chega no seu WhatsApp:</span>
        <div className="bub in">
          Zapet: seu código é <b>123 456</b>. Vale 10 minutos. Não passe para ninguém.
        </div>
      </div>
      <div className="foot">
        <span className="grow">Não chegou? Confira se o número está certo.</span>
        {!off &&
          (resend.seconds > 0 ? (
            <Timer label="Reenviar em" seconds={resend.seconds} />
          ) : (
            <button
              type="button"
              className="lnk"
              disabled={resending}
              onClick={() => void sendAgain()}
            >
              Mandar de novo
            </button>
          ))}
        <button
          type="submit"
          className={state.kind === 'checking' ? 'btn pri l' : 'btn pri'}
          aria-busy={state.kind === 'checking' || undefined}
          disabled={!complete || off}
        >
          Confirmar
          {state.kind === 'checking' && <span className="sp" />}
        </button>
      </div>
    </form>
  );
}

function Digit({
  index,
  value,
  focus,
}: {
  readonly index: number;
  readonly value: string;
  readonly focus: boolean;
}) {
  return (
    <>
      {index === CODE_LENGTH / 2 && <span className="sep">–</span>}
      <span className={focus ? 'f' : undefined}>{value}</span>
    </>
  );
}
