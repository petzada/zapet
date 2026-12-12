// Código de pareamento do celular (quadro 02 de `conexao.html`, D-107): número → código de 8
// caracteres. O código se renova sozinho a cada `refresh_in` (60 s) enquanto a página está à
// vista, sem contador na tela (D-128); "Gerar outro código" pede um novo na hora.
import { CONNECT_PAIRING_REFRESH_SECONDS } from '@zapet/contracts';
import { type FormEvent, useEffect, useId, useRef, useState } from 'react';
import { type ConnectApi, ConnectRequestError } from './api';
import { whoAsked } from './copy';
import { pairingChars, phoneDigits } from './format';
import { useVisible } from './hooks';
import { Icon } from './Icon';
import type { PanelEvents } from './QrPanel';

/** Menor número aceito antes de chamar a API: DDD + 8 dígitos. */
const MIN_DIGITS = 10;
const COPIED_MS = 2000;

function errorText(error: unknown, what: 'o código' | 'outro código'): string {
  if (error instanceof ConnectRequestError) {
    if (error.code === 'invalid_phone' || error.code === 'validation_failed') {
      return 'Este número não parece certo. Confira o DDD e os dígitos.';
    }
    if (error.status === 429) {
      return error.retryAfter
        ? `Muitas tentativas seguidas. Espere ${error.retryAfter} s e tente de novo.`
        : 'Muitas tentativas seguidas. Tente de novo em instantes.';
    }
    if (error.status === 0) return 'Sem resposta. Confira a internet e tente de novo.';
  }
  return `Não conseguimos gerar ${what} agora. Tente de novo.`;
}

export function CodePanel({
  token,
  api,
  online,
  phoneDevice,
  inviter,
  instanceName,
  onSwitch,
  onConnected,
  onGone,
}: PanelEvents & {
  readonly token: string;
  readonly api: ConnectApi;
  readonly online: boolean;
  readonly phoneDevice: boolean;
  readonly inviter: string | null;
  readonly instanceName: string;
  readonly onSwitch: () => void;
}) {
  const [step, setStep] = useState<'number' | 'code'>('number');
  const [phone, setPhone] = useState('');
  const [fieldError, setFieldError] = useState<string | null>(null);
  const [codeError, setCodeError] = useState<string | null>(null);
  const [code, setCode] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [deadline, setDeadline] = useState<number | null>(null);
  const [due, setDue] = useState(false);
  const visible = useVisible();
  const inputId = useId();
  const hintId = useId();
  const alive = useRef(true);
  const events = useRef({ onConnected, onGone });
  events.current = { onConnected, onGone };

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const generate = async (number: string, from: 'number' | 'code'): Promise<void> => {
    setBusy(true);
    setDue(false);
    try {
      const body = await api.pairingCode(token, number);
      if (!alive.current) return;
      if (body.status === 'connected') {
        events.current.onConnected(body.connected_phone_masked);
        return;
      }
      const seconds = body.refresh_in > 0 ? body.refresh_in : CONNECT_PAIRING_REFRESH_SECONDS;
      setCode(body.pairing_code);
      setFieldError(null);
      setCodeError(null);
      setCopied(false);
      setDeadline(Date.now() + seconds * 1000);
      setStep('code');
    } catch (error) {
      if (!alive.current) return;
      if (error instanceof ConnectRequestError && error.linkProblem) {
        events.current.onGone(error.linkProblem);
        return;
      }
      if (from === 'number') setFieldError(errorText(error, 'o código'));
      else setCodeError(errorText(error, 'outro código'));
    } finally {
      if (alive.current) setBusy(false);
    }
  };

  // Renovação sem contador (D-128): no prazo, marca como "vencido"; renova quando a página
  // estiver à vista e com internet (no celular, a pessoa sai para o WhatsApp para digitar).
  useEffect(() => {
    if (step !== 'code' || deadline === null) return;
    const id = setTimeout(() => setDue(true), Math.max(0, deadline - Date.now()));
    return () => clearTimeout(id);
  }, [step, deadline]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: renova só quando vence ou volta.
  useEffect(() => {
    if (due && visible && online && step === 'code' && !busy) void generate(phone, 'code');
  }, [due, visible, online, step]);

  const submit = (event: FormEvent): void => {
    event.preventDefault();
    if (busy) return;
    if (phoneDigits(phone).length < MIN_DIGITS) {
      setFieldError('Digite o número com DDD, ex.: 11 98765-4321.');
      return;
    }
    void generate(phone.trim(), 'number');
  };

  const copy = async (): Promise<void> => {
    if (!code) return;
    try {
      await navigator.clipboard.writeText(pairingChars(code));
      setCopied(true);
      setTimeout(() => alive.current && setCopied(false), COPIED_MS);
    } catch {
      // Sem permissão de área de transferência: o código continua na tela para digitar.
    }
  };

  if (step === 'number') {
    return (
      <form className="cx-code" onSubmit={submit} noValidate>
        <p className="who">{whoAsked(inviter)}</p>
        <h1>Conecte o WhatsApp da {instanceName}</h1>
        <p className="lead">
          {phoneDevice
            ? 'Você está no celular, então em vez de QR vamos usar um código.'
            : 'Em vez do QR, vamos usar um código.'}{' '}
          Primeiro, o número que vai ser conectado:
        </p>
        <div className="field">
          <label htmlFor={inputId}>Número do WhatsApp</label>
          <input
            id={inputId}
            className={`inp mono${fieldError ? ' e' : ''}`}
            type="tel"
            inputMode="tel"
            autoComplete="tel"
            placeholder="+55 11 98765-4321"
            value={phone}
            aria-invalid={fieldError !== null}
            aria-describedby={hintId}
            onChange={(event) => {
              setPhone(event.target.value);
              if (fieldError) setFieldError(null);
            }}
          />
          <div
            id={hintId}
            className={`hint${fieldError ? ' err' : ''}`}
            role={fieldError ? 'alert' : undefined}
          >
            {fieldError ??
              `Com DDD. Tem que ser o número ${phoneDevice ? 'deste celular' : 'do celular que vai conectar'}.`}
          </div>
        </div>
        <button
          type="submit"
          className={`btn pri lg${busy ? ' l' : ''}`}
          disabled={!online}
          aria-busy={busy}
        >
          Gerar código
          {busy && <span className="sp" aria-hidden="true" />}
        </button>
        <div className="foot">
          <button type="button" className="alt" onClick={onSwitch}>
            {phoneDevice ? 'Prefiro usar QR em outro aparelho' : 'Prefiro usar o QR'}
          </button>
        </div>
      </form>
    );
  }

  const chars = pairingChars(code ?? '');
  return (
    <div className="cx-code">
      <p className="who">{whoAsked(inviter)}</p>
      <h1>Digite este código no WhatsApp</h1>
      <div className="code-box">
        <div
          className={`pair sm${busy ? ' skel' : ''}`}
          role="img"
          aria-label={`Código de pareamento: ${chars.split('').join(' ')}`}
          aria-busy={busy}
        >
          {chars.split('').map((char, index) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: a posição é a identidade da casa.
            <CodeCell key={index} char={char} sep={index === 4 && chars.length === 8} />
          ))}
        </div>
        <button type="button" className="btn sec sm" onClick={copy} disabled={busy}>
          <Icon name={copied ? 'check' : 'copy'} />
          {copied ? 'Código copiado' : 'Copiar código'}
        </button>
        <button
          type="button"
          className="alt"
          disabled={busy || !online}
          onClick={() => void generate(phone, 'code')}
        >
          Gerar outro código
        </button>
        {codeError && (
          <p className="hint err" role="alert">
            {codeError}
          </p>
        )}
      </div>
      <ol className="howto">
        <li>
          <span>
            Abra o <b>WhatsApp</b>
          </span>
        </li>
        <li>
          <span>
            <b>Aparelhos conectados › Conectar aparelho</b>
          </span>
        </li>
        <li>
          <span>
            Toque em <b>Conectar com número de telefone</b> e digite o código
          </span>
        </li>
      </ol>
      <div className="foot stack">
        <span className="status s-wait">
          <span className="dot" />
          Aguardando o código
        </span>
        <button
          type="button"
          className="alt"
          onClick={() => {
            setStep('number');
            setDeadline(null);
            setDue(false);
            setCodeError(null);
          }}
        >
          Mudar o número
        </button>
      </div>
    </div>
  );
}

function CodeCell({ char, sep }: { readonly char: string; readonly sep: boolean }) {
  return (
    <>
      {sep && (
        <span className="sep" aria-hidden="true">
          –
        </span>
      )}
      <span aria-hidden="true">{char}</span>
    </>
  );
}
