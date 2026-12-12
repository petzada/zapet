// Modais da Inbox (inbox.html, folha S2): exportar e apagar os dados do contato (LGPD, D-63) e
// ligar a Inbox da instância. Um por vez, por cima da tela.
import {
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
  useEffect,
  useId,
  useRef,
  useState,
} from 'react';
import type { ExportFormat, InboxApi, InboxInstance, PanelChat } from './api';
import { chatLabel, thousands } from './format';
import { InboxRequestError } from './http';

/** O próximo passo que a API mandou (`hint`), o que aconteceu (`detail`) ou o texto da tela. */
export function problemText(error: unknown, fallback: string): string {
  if (error instanceof InboxRequestError) return error.hint ?? error.detail ?? fallback;
  return fallback;
}

const FOCUSABLE = 'input:not([disabled]), button:not([disabled])';

interface DialogProps {
  readonly title: string;
  readonly busy: boolean;
  readonly onClose: () => void;
  readonly onSubmit: () => void;
  readonly children: ReactNode;
}

/** Moldura do modal: o foco entra e fica dentro, Esc fecha e o foco volta para quem abriu. */
function Dialog({ title, busy, onClose, onSubmit, children }: DialogProps) {
  const titleId = useId();
  const box = useRef<HTMLFormElement | null>(null);

  useEffect(() => {
    const before = document.activeElement;
    box.current?.querySelector<HTMLElement>(FOCUSABLE)?.focus();
    return () => {
      if (before instanceof HTMLElement && before.isConnected) before.focus();
    };
  }, []);

  function onKeyDown(event: KeyboardEvent<HTMLFormElement>): void {
    if (event.key === 'Escape') {
      event.preventDefault();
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
    <div className="scrim inbox-scrim">
      <form
        ref={box}
        className="modal inbox-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        noValidate
        onKeyDown={onKeyDown}
        onSubmit={(event: FormEvent) => {
          event.preventDefault();
          onSubmit();
        }}
      >
        <h3 id={titleId}>{title}</h3>
        {children}
      </form>
    </div>
  );
}

interface FootProps {
  readonly busy: boolean;
  readonly onClose: () => void;
  readonly confirm: string;
  readonly danger?: boolean;
  readonly disabled?: boolean;
}

function Foot({ busy, onClose, confirm, danger, disabled }: FootProps) {
  return (
    <div className="foot">
      <button type="button" className="btn sec" disabled={busy} onClick={onClose}>
        Cancelar
      </button>
      <button
        type="submit"
        className={`btn ${danger ? 'dan' : 'pri'}${busy ? ' l' : ''}${disabled ? ' d' : ''}`}
        disabled={disabled}
        aria-busy={busy || undefined}
      >
        {busy && <span className="sp" />}
        {confirm}
      </button>
    </div>
  );
}

function ErrorLine({ text }: { readonly text: string | null }) {
  return text ? (
    <p className="ierr" role="alert">
      {text}
    </p>
  ) : null;
}

/** Baixa o arquivo pelo navegador, sem abrir aba. */
function download(blob: Blob, filename: string): void {
  if (typeof URL.createObjectURL !== 'function') return;
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.rel = 'noopener noreferrer';
  document.body.append(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

interface ContactDialogProps {
  readonly api: InboxApi;
  readonly chat: PanelChat;
  readonly instance: InboxInstance | null;
  readonly onClose: () => void;
}

export function ExportDialog({ api, chat, instance, onClose }: ContactDialogProps) {
  const [format, setFormat] = useState<ExportFormat>('json');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const label = chatLabel(chat);

  async function submit(): Promise<void> {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const blob = await api.exportChat(chat.instanceId, chat.id, format);
      download(blob, `${chat.id}.${format}`);
      onClose();
    } catch (failure) {
      setError(problemText(failure, 'Não conseguimos exportar agora. Tente de novo.'));
      setBusy(false);
    }
  }

  return (
    <Dialog title={`Exportar dados de ${label}`} busy={busy} onClose={onClose} onSubmit={submit}>
      <p>
        {`Todas as mensagens, mídias ainda guardadas e dados do contato${
          chat.phone ? ` em ${chat.phone}` : ''
        }${instance ? `, na instância ${instance.name}` : ''}.`}
      </p>
      <fieldset className="chips">
        <legend className="sr">Formato</legend>
        {(['json', 'csv'] as const).map((value) => (
          <label key={value} className={format === value ? 'chip s' : 'chip'}>
            <input
              type="radio"
              className="sr"
              name="format"
              value={value}
              checked={format === value}
              onChange={() => setFormat(value)}
            />
            {value.toUpperCase()}
          </label>
        ))}
      </fieldset>
      <ErrorLine text={error} />
      <Foot busy={busy} onClose={onClose} confirm="Baixar" />
    </Dialog>
  );
}

const digits = (value: string): string => value.replace(/\D/g, '');

/** Palavra que confirma quando a conversa não tem telefone (grupo, ou número ainda oculto). */
export const DELETE_WORD = 'apagar';

export interface DeleteDialogProps extends ContactDialogProps {
  /** Mensagens guardadas agora, para o texto do modal. */
  readonly messages: number | null;
  readonly onDeleted: (deletedMessages: number) => void;
}

export function DeleteDialog({ api, chat, messages, onClose, onDeleted }: DeleteDialogProps) {
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inputId = useId();
  const matches = chat.phone
    ? digits(typed) !== '' && digits(typed) === digits(chat.phone)
    : typed.trim().toLowerCase() === DELETE_WORD;

  async function submit(): Promise<void> {
    if (busy || !matches) return;
    setBusy(true);
    setError(null);
    try {
      const result = await api.deleteChat(chat.instanceId, chat.id);
      onDeleted(result.deletedMessages);
    } catch (failure) {
      setError(problemText(failure, 'Não conseguimos apagar agora. Nada foi apagado.'));
      setBusy(false);
    }
  }

  const what = messages === null ? 'as mensagens' : `as ${thousands(messages)} mensagens`;
  return (
    <Dialog title="Apagar os dados deste contato?" busy={busy} onClose={onClose} onSubmit={submit}>
      <ul>
        <li>
          {'Apagamos '}
          <b>{what}</b>
          {`, as mídias e os dados de ${chat.phone ?? chatLabel(chat)} guardados no Zapet.`}
        </li>
        <li>Não dá para desfazer.</li>
        <li>
          O que o webhook já entregou ao seu app continua com você: apague lá também, se for o caso.
        </li>
      </ul>
      <div className="field">
        <label htmlFor={inputId}>
          {chat.phone ? 'Digite o número para confirmar' : `Digite "${DELETE_WORD}" para confirmar`}
        </label>
        <input
          id={inputId}
          className="inp mono"
          autoComplete="off"
          inputMode={chat.phone ? 'tel' : 'text'}
          placeholder={chat.phone ?? DELETE_WORD}
          value={typed}
          onChange={(event) => setTyped(event.target.value)}
        />
      </div>
      <ErrorLine text={error} />
      <Foot busy={busy} onClose={onClose} confirm="Apagar dados" danger disabled={!matches} />
    </Dialog>
  );
}

export interface EnableDialogProps {
  readonly api: InboxApi;
  readonly instance: InboxInstance;
  readonly onClose: () => void;
  readonly onEnabled: () => void;
}

export function EnableDialog({ api, instance, onClose, onEnabled }: EnableDialogProps) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(): Promise<void> {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await api.setInbox(instance.id, true);
      onEnabled();
    } catch (failure) {
      setError(problemText(failure, 'Não conseguimos ligar a Inbox agora. Tente de novo.'));
      setBusy(false);
    }
  }

  return (
    <Dialog
      title={`Ligar a Inbox de "${instance.name}"?`}
      busy={busy}
      onClose={onClose}
      onSubmit={submit}
    >
      <p>
        Começamos a guardar as mensagens a partir de agora. O que passou enquanto estava desligada
        não volta.
      </p>
      <ErrorLine text={error} />
      <Foot busy={busy} onClose={onClose} confirm="Ligar Inbox" />
    </Dialog>
  );
}
