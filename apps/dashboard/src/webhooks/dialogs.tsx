// Os modais da tela de Webhooks (design/telas/webhooks.html, folha S3 e quadro 04): evento de
// teste, editar URL (com o teste antes de salvar), gerar novo segredo, remover e reativar com a
// escolha do que fazer com os eventos guardados.
import { type WebhookEventType, WebhookEventTypeValues } from '@zapet/contracts';
import {
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
  useEffect,
  useId,
  useRef,
  useState,
} from 'react';
import { Icon } from '../shell';
import type { BacklogAction, UrlTest } from './api';
import { isLovableUrl, LOVABLE_PROBLEM, LOVABLE_PROMPT, urlProblem, urlTestText } from './format';
import { problemText, useCopy, withCode } from './parts';

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex="0"]';

interface ModalProps {
  readonly title: string;
  readonly onClose: () => void;
  /** Enquanto uma chamada está no ar, Esc e clicar fora não fecham. */
  readonly busy?: boolean;
  readonly children: ReactNode;
}

/** Modal do kit (`.scrim` + `.modal`): foco preso, Esc fecha, foco volta para quem abriu. */
function Modal({ title, onClose, busy = false, children }: ModalProps) {
  const titleId = useId();
  const box = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const before = document.activeElement;
    const items = box.current?.querySelectorAll<HTMLElement>(FOCUSABLE);
    // O primeiro campo, se houver; senão, o primeiro botão.
    const field = box.current?.querySelector<HTMLElement>('input, select');
    (field ?? items?.[0])?.focus();
    return () => {
      if (before instanceof HTMLElement && before.isConnected) before.focus();
    };
  }, []);

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>): void {
    if (event.key === 'Escape') {
      event.stopPropagation();
      if (!busy) onClose();
      return;
    }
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

  return (
    <div
      className="scrim wh-scrim"
      onPointerDown={(event) => {
        if (event.target === event.currentTarget && !busy) onClose();
      }}
    >
      <div
        ref={box}
        className="modal wh-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        onKeyDown={onKeyDown}
      >
        <h3 id={titleId}>{title}</h3>
        {children}
      </div>
    </div>
  );
}

function BusyButton({
  busy,
  className,
  children,
  ...rest
}: {
  readonly busy: boolean;
  readonly className: string;
  readonly children: ReactNode;
  readonly type?: 'button' | 'submit';
  readonly onClick?: () => void;
  readonly disabled?: boolean;
}) {
  return (
    <button
      type={rest.type ?? 'button'}
      className={busy ? `${className} l` : className}
      aria-busy={busy}
      disabled={busy || rest.disabled}
      onClick={rest.onClick}
    >
      {busy && <span className="sp" aria-hidden="true" />}
      {children}
    </button>
  );
}

/** Roda a ação do modal, com o botão carregando e o erro da API no lugar. */
function useAction(): {
  busy: boolean;
  error: string | null;
  run: (action: () => Promise<void>, fallback: string) => Promise<void>;
} {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  async function run(action: () => Promise<void>, fallback: string): Promise<void> {
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (problem) {
      if (mounted.current) setError(problemText(problem, fallback));
    } finally {
      if (mounted.current) setBusy(false);
    }
  }
  return { busy, error, run };
}

// ── Enviar evento de teste ──

export interface TestEventDialogProps {
  readonly onClose: () => void;
  readonly onSend: (type: WebhookEventType) => Promise<void>;
}

export function TestEventDialog({ onClose, onSend }: TestEventDialogProps) {
  const selectId = useId();
  const [type, setType] = useState<WebhookEventType>('message.received');
  const { busy, error, run } = useAction();

  function submit(event: FormEvent): void {
    event.preventDefault();
    void run(() => onSend(type), 'Não deu para enviar o evento de teste. Tente de novo.');
  }

  return (
    <Modal title="Enviar evento de teste" onClose={onClose} busy={busy}>
      <form onSubmit={submit} noValidate>
        <p>Mandamos um evento de exemplo para a sua URL, marcado com "test": true.</p>
        <div className="field">
          <label htmlFor={selectId}>Evento</label>
          <div className="wh-select">
            <select
              id={selectId}
              className="inp sel mono"
              value={type}
              disabled={busy}
              onChange={(event) => setType(event.target.value as WebhookEventType)}
            >
              {WebhookEventTypeValues.map((value) => (
                <option key={value} value={value}>
                  {value}
                </option>
              ))}
            </select>
            <span className="chev" aria-hidden="true">
              <Icon name="chev" />
            </span>
          </div>
          {error && (
            <div className="hint err" role="alert">
              {withCode(error)}
            </div>
          )}
        </div>
        <div className="foot">
          <button type="button" className="btn sec" onClick={onClose} disabled={busy}>
            Cancelar
          </button>
          <BusyButton type="submit" className="btn pri" busy={busy}>
            Enviar
          </BusyButton>
        </div>
      </form>
    </Modal>
  );
}

// ── Editar URL ──

type UrlCheck =
  | { readonly state: 'idle' }
  | { readonly state: 'testing' }
  | { readonly state: 'passed'; readonly text: string }
  | { readonly state: 'failed'; readonly text: string; readonly lovable: boolean };

export interface EditUrlDialogProps {
  readonly url: string;
  readonly onClose: () => void;
  /** Manda um evento de teste para a URL, antes de salvar. */
  readonly onTest: (url: string) => Promise<UrlTest>;
  readonly onSave: (url: string) => Promise<void>;
}

export function EditUrlDialog({ url, onClose, onTest, onSave }: EditUrlDialogProps) {
  const inputId = useId();
  const hintId = useId();
  const [value, setValue] = useState(url);
  const [check, setCheck] = useState<UrlCheck>({ state: 'idle' });
  const save = useAction();
  const prompt = useCopy();
  const testing = check.state === 'testing';
  const busy = testing || save.busy;

  async function test(): Promise<void> {
    const problem = urlProblem(value);
    if (problem) {
      setCheck({ state: 'failed', text: problem, lovable: false });
      return;
    }
    // D-93: para lovable.app o motivo é conhecido, nem precisa mandar o evento.
    if (isLovableUrl(value)) {
      setCheck({ state: 'failed', text: LOVABLE_PROBLEM, lovable: true });
      return;
    }
    setCheck({ state: 'testing' });
    try {
      const result = await onTest(value.trim());
      setCheck(
        result.ok
          ? { state: 'passed', text: urlTestText(result) }
          : { state: 'failed', text: urlTestText(result), lovable: false },
      );
    } catch {
      setCheck({
        state: 'failed',
        text: 'Não deu para testar esta URL agora. Você pode salvar e mandar um evento de teste depois.',
        lovable: false,
      });
    }
  }

  function doSave(): void {
    const problem = urlProblem(value);
    if (problem) {
      setCheck({ state: 'failed', text: problem, lovable: false });
      return;
    }
    void save.run(() => onSave(value.trim()), 'Não deu para salvar a URL. Tente de novo.');
  }

  function submit(event: FormEvent): void {
    event.preventDefault();
    if (busy) return;
    if (check.state === 'passed') doSave();
    else void test();
  }

  const failed = check.state === 'failed' || save.error !== null;
  const invalid = check.state === 'failed' && urlProblem(value) !== null;

  return (
    <Modal title="Editar URL do webhook" onClose={onClose} busy={busy}>
      <form onSubmit={submit} noValidate>
        <div className="field">
          <label htmlFor={inputId}>URL</label>
          <input
            id={inputId}
            className={failed ? 'inp mono e' : 'inp mono'}
            type="url"
            inputMode="url"
            autoComplete="off"
            spellCheck={false}
            value={value}
            aria-invalid={failed}
            aria-describedby={hintId}
            disabled={busy}
            onChange={(event) => {
              setValue(event.target.value);
              setCheck({ state: 'idle' });
            }}
          />
          <div id={hintId} aria-live="polite">
            {check.state === 'idle' && !save.error && (
              <div className="hint">Antes de salvar, mandamos um evento de teste para ela.</div>
            )}
            {check.state === 'testing' && <div className="hint">Mandando um evento de teste…</div>}
            {check.state === 'passed' && !save.error && (
              <div className="hint ok">✓ {check.text}</div>
            )}
            {check.state === 'failed' && !save.error && (
              <div className="hint err">
                {withCode(check.text)}
                {check.lovable && (
                  <>
                    {' '}
                    <button
                      type="button"
                      className="wh-link"
                      onClick={() => void prompt.copy(LOVABLE_PROMPT)}
                    >
                      {prompt.state === 'ok'
                        ? 'Prompt copiado'
                        : prompt.state === 'fail'
                          ? 'Não deu para copiar'
                          : 'Copiar prompt'}
                    </button>
                  </>
                )}
              </div>
            )}
            {save.error && <div className="hint err">{withCode(save.error)}</div>}
          </div>
        </div>
        <div className="foot">
          {check.state === 'failed' && !invalid ? (
            <>
              <BusyButton className="btn gho" busy={save.busy} onClick={doSave}>
                Salvar mesmo assim
              </BusyButton>
              <BusyButton type="submit" className="btn pri" busy={testing} disabled={save.busy}>
                Testar de novo
              </BusyButton>
            </>
          ) : (
            <>
              <button type="button" className="btn sec" onClick={onClose} disabled={busy}>
                Cancelar
              </button>
              <BusyButton type="submit" className="btn pri" busy={busy}>
                {check.state === 'passed' ? 'Salvar' : 'Testar'}
              </BusyButton>
            </>
          )}
        </div>
      </form>
    </Modal>
  );
}

// ── Confirmações: gerar novo segredo, pausar e remover ──

interface ConfirmDialogProps {
  readonly title: string;
  readonly confirmLabel: string;
  readonly danger?: boolean;
  readonly fallback: string;
  readonly onClose: () => void;
  readonly onConfirm: () => Promise<void>;
  readonly children: ReactNode;
}

function ConfirmDialog({
  title,
  confirmLabel,
  danger = false,
  fallback,
  onClose,
  onConfirm,
  children,
}: ConfirmDialogProps) {
  const { busy, error, run } = useAction();
  return (
    <Modal title={title} onClose={onClose} busy={busy}>
      {children}
      {error && (
        <p className="wh-modal-err" role="alert">
          {withCode(error)}
        </p>
      )}
      <div className="foot">
        <button type="button" className="btn sec" onClick={onClose} disabled={busy}>
          Cancelar
        </button>
        <BusyButton
          className={danger ? 'btn dan' : 'btn pri'}
          busy={busy}
          onClick={() => void run(onConfirm, fallback)}
        >
          {confirmLabel}
        </BusyButton>
      </div>
    </Modal>
  );
}

export interface SimpleDialogProps {
  readonly onClose: () => void;
  readonly onConfirm: () => Promise<void>;
}

export function RotateSecretDialog({ onClose, onConfirm }: SimpleDialogProps) {
  return (
    <ConfirmDialog
      title="Gerar um novo segredo?"
      confirmLabel="Gerar novo segredo"
      fallback="Não deu para gerar o segredo. Tente de novo."
      onClose={onClose}
      onConfirm={onConfirm}
    >
      <p>
        O segredo atual continua valendo por <b>24 horas</b>. Nesse período mandamos as duas
        assinaturas, então seu app não perde nada enquanto você troca.
      </p>
    </ConfirmDialog>
  );
}

export function PauseDialog({ onClose, onConfirm }: SimpleDialogProps) {
  return (
    <ConfirmDialog
      title="Pausar as entregas?"
      confirmLabel="Pausar entregas"
      fallback="Não deu para pausar. Tente de novo."
      onClose={onClose}
      onConfirm={onConfirm}
    >
      <p>
        Seu app para de receber eventos. Eles ficam guardados por até <b>72 horas</b>: ao reativar,
        você escolhe reenviar todos, só os mais recentes ou descartar.
      </p>
    </ConfirmDialog>
  );
}

export function RemoveDialog({ onClose, onConfirm }: SimpleDialogProps) {
  return (
    <ConfirmDialog
      title="Remover o webhook?"
      confirmLabel="Remover webhook"
      danger
      fallback="Não deu para remover o webhook. Tente de novo."
      onClose={onClose}
      onConfirm={onConfirm}
    >
      <p>
        Seu app para de receber os eventos deste projeto neste modo, e o log de entregas some junto.
        Não dá para desfazer: para voltar, você cadastra a URL de novo e recebe outro segredo.
      </p>
    </ConfirmDialog>
  );
}

// ── Reativar: o que fazer com os eventos guardados (D-93.9) ──

/** Sugestão do "só os mais recentes". */
export const BACKLOG_LATEST_DEFAULT = 100;

export interface ReactivateDialogProps {
  /** Quantos eventos ficaram guardados durante a pausa. */
  readonly count: number;
  readonly onClose: () => void;
  /** Sem eventos guardados, `action` vem `null`: é só reativar. */
  readonly onConfirm: (action: BacklogAction | null, limit?: number) => Promise<void>;
}

export function ReactivateDialog({ count, onClose, onConfirm }: ReactivateDialogProps) {
  const group = useId();
  const limitId = useId();
  const [action, setAction] = useState<BacklogAction>('redeliver_all');
  const [limit, setLimit] = useState(String(Math.min(count, BACKLOG_LATEST_DEFAULT)));
  const [limitError, setLimitError] = useState<string | null>(null);
  const { busy, error, run } = useAction();

  function submit(event: FormEvent): void {
    event.preventDefault();
    if (count === 0) {
      void run(() => onConfirm(null), 'Não deu para reativar o webhook. Tente de novo.');
      return;
    }
    let chosen: number | undefined;
    if (action === 'redeliver_latest') {
      chosen = Number(limit);
      if (!Number.isInteger(chosen) || chosen < 1 || chosen > count) {
        setLimitError(`Escolha um número de 1 a ${count}.`);
        return;
      }
    }
    setLimitError(null);
    void run(() => onConfirm(action, chosen), 'Não deu para reativar o webhook. Tente de novo.');
  }

  const options: { readonly value: BacklogAction; readonly label: string; readonly sub: string }[] =
    [
      {
        value: 'redeliver_all',
        label: count === 1 ? 'Reenviar o evento guardado' : `Reenviar todos os ${count}`,
        sub: 'Chegam no seu app marcados com "redelivered": true.',
      },
      {
        value: 'redeliver_latest',
        label: 'Reenviar só os mais recentes',
        sub: 'O resto é descartado.',
      },
      { value: 'discard', label: 'Descartar todos', sub: 'Seu app só recebe o que chegar agora.' },
    ];

  return (
    <Modal title="Reativar o webhook" onClose={onClose} busy={busy}>
      <form onSubmit={submit} noValidate>
        {count === 0 ? (
          <p>Seu app volta a receber os eventos na hora. Nenhum evento ficou guardado.</p>
        ) : (
          <>
            <p>
              {count === 1
                ? '1 evento ficou guardado enquanto o webhook estava pausado.'
                : `${count} eventos ficaram guardados enquanto o webhook estava pausado.`}{' '}
              O que fazemos com {count === 1 ? 'ele' : 'eles'}?
            </p>
            <div className="wh-choices" role="radiogroup" aria-label="Eventos guardados">
              {options
                .filter((option) => option.value !== 'redeliver_latest' || count > 1)
                .map((option) => (
                  <label key={option.value} className="wh-choice">
                    <input
                      type="radio"
                      name={group}
                      value={option.value}
                      checked={action === option.value}
                      disabled={busy}
                      onChange={() => setAction(option.value)}
                    />
                    <span>
                      <b>{option.label}</b>
                      <small>{option.sub}</small>
                    </span>
                  </label>
                ))}
            </div>
            {action === 'redeliver_latest' && (
              <div className="field">
                <label htmlFor={limitId}>Quantos reenviar</label>
                <input
                  id={limitId}
                  className={limitError ? 'inp e' : 'inp'}
                  type="number"
                  inputMode="numeric"
                  min={1}
                  max={count}
                  value={limit}
                  disabled={busy}
                  aria-invalid={limitError !== null}
                  onChange={(event) => {
                    setLimit(event.target.value);
                    setLimitError(null);
                  }}
                />
                {limitError && (
                  <div className="hint err" role="alert">
                    {limitError}
                  </div>
                )}
              </div>
            )}
          </>
        )}
        {error && (
          <p className="wh-modal-err" role="alert">
            {withCode(error)}
          </p>
        )}
        <div className="foot">
          <button type="button" className="btn sec" onClick={onClose} disabled={busy}>
            Cancelar
          </button>
          <BusyButton type="submit" className="btn pri" busy={busy}>
            Reativar
          </BusyButton>
        </div>
      </form>
    </Modal>
  );
}
