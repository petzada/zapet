// Sessão expirada (erros.html, quadro 06 e folha S1): modal por cima da tela. A página
// continua montada atrás, então o que a pessoa digitou fica onde estava.
import { type FormEvent, type KeyboardEvent, useEffect, useId, useRef, useState } from 'react';
import { useHref } from 'react-router';
import { Icon } from '../shell/Icon';
import { paths } from '../shell/paths';
import { formatHour } from './format';
import type { SessionEnded } from './session-ended';

/**
 * Como entrar de novo sem sair da tela. Quem monta o painel passa as chamadas da Entrada
 * (Google e link mágico). Sem isso, o modal abre a Entrada em outra aba.
 */
export interface ReauthActions {
  /** Abre o login do Google sem descarregar esta página (outra aba ou janela). */
  readonly google?: () => void;
  /** Manda o link de acesso. Rejeita se não conseguir. */
  readonly sendMagicLink: (email: string) => Promise<void>;
}

export interface SessionEndedModalProps {
  readonly ended: SessionEnded;
  /** E-mail de quem estava logado: já vem preenchido. */
  readonly email: string;
  readonly reauth?: ReauthActions;
}

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled])';

function copy(ended: SessionEnded): { title: string; lead: string } {
  if (ended.reason === 'signed_out_elsewhere') {
    const when = ended.at ? ` às ${formatHour(ended.at)}` : '';
    return {
      title: 'Você saiu desta conta',
      lead: `Alguém clicou em "Sair de todos os aparelhos"${when}. Entre de novo para continuar.`,
    };
  }
  return {
    title: 'Sua sessão expirou',
    lead: 'Por segurança, entre de novo para continuar de onde parou.',
  };
}

type LinkState = 'idle' | 'sending' | 'sent' | 'failed';

export function SessionEndedModal({ ended, email: knownEmail, reauth }: SessionEndedModalProps) {
  const titleId = useId();
  const leadId = useId();
  const emailId = useId();
  const hintId = useId();
  const box = useRef<HTMLDivElement | null>(null);
  const entrarHref = useHref(paths.entrar);
  const [email, setEmail] = useState(knownEmail);
  const [link, setLink] = useState<LinkState>('idle');
  const { title, lead } = copy(ended);

  // O foco entra no modal ao abrir e volta para onde estava ao fechar.
  useEffect(() => {
    const before = document.activeElement;
    box.current?.querySelector<HTMLElement>(FOCUSABLE)?.focus();
    return () => {
      if (before instanceof HTMLElement && before.isConnected) before.focus();
    };
  }, []);

  // Tab não sai do modal. Esc não fecha: sem sessão, a tela de trás não salva nada.
  function keepFocus(event: KeyboardEvent<HTMLDivElement>): void {
    if (event.key !== 'Tab' || !box.current) return;
    const items = [...box.current.querySelectorAll<HTMLElement>(FOCUSABLE)];
    const first = items[0];
    const last = items[items.length - 1];
    if (!first || !last) return;
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  }

  async function sendLink(event: FormEvent): Promise<void> {
    event.preventDefault();
    if (!reauth || link === 'sending' || !email.trim()) return;
    setLink('sending');
    try {
      await reauth.sendMagicLink(email.trim());
      setLink('sent');
    } catch {
      setLink('failed');
    }
  }

  return (
    <div className="scrim erros-scrim">
      <div
        ref={box}
        className="modal erros-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={leadId}
        onKeyDown={keepFocus}
      >
        <h3 id={titleId}>{title}</h3>
        <p id={leadId}>{lead}</p>
        {reauth ? (
          <form className="stack" onSubmit={(event) => void sendLink(event)} noValidate>
            {reauth.google && (
              <>
                <button type="button" className="btn sec lg full" onClick={reauth.google}>
                  Continuar com Google
                </button>
                <div className="or">ou</div>
              </>
            )}
            <div className="field">
              <label htmlFor={emailId}>E-mail</label>
              <input
                id={emailId}
                className="inp"
                type="email"
                autoComplete="email"
                value={email}
                aria-invalid={link === 'failed' || undefined}
                aria-describedby={link === 'failed' ? hintId : undefined}
                onChange={(event) => {
                  setEmail(event.target.value);
                  if (link !== 'sending') setLink('idle');
                }}
              />
              {link === 'failed' && (
                <span id={hintId} className="hint err" role="alert">
                  Não conseguimos mandar o link. Confira o e-mail e tente de novo.
                </span>
              )}
            </div>
            <button
              type="submit"
              className={`btn pri lg full${link === 'sending' ? ' l' : ''}`}
              aria-busy={link === 'sending' || undefined}
            >
              {link === 'sent' ? 'Mandar outro link' : 'Mandar link de acesso'}
              {link === 'sending' && <span className="sp" />}
            </button>
            <div className="erros-note kept" role="status">
              <Icon name="check" />
              <span>
                {link === 'sent'
                  ? `Mandamos o link para ${email.trim()}. Abra o link e volte para esta aba: o que você digitou continua aqui.`
                  : 'O que você digitou nesta página fica guardado. Depois de entrar, você volta para cá.'}
              </span>
            </div>
          </form>
        ) : (
          <>
            <div className="erros-note kept">
              <Icon name="check" />
              <span>
                O que você digitou nesta página fica guardado. A entrada abre em outra aba; depois
                de entrar, volte para cá.
              </span>
            </div>
            <div className="foot">
              <a className="btn pri" href={entrarHref} target="_blank" rel="noopener">
                Entrar de novo
              </a>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
