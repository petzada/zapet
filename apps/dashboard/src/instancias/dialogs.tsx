// Modais da tela Instâncias (instancias.html, folhas S2 e S3): criar, renomear, excluir e a
// confirmação de ligar ou desligar a Inbox. Um por vez, por cima da tela.
import {
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
  useEffect,
  useId,
  useRef,
  useState,
} from 'react';
import { instanceNameProblem, MAX_INSTANCE_NAME_LENGTH } from '../inicio/content';
import type { Project } from '../shell';
import { type InstanciasApi, TEST_INSTANCE_LIMIT, type TestInstance } from './api';
import { InstanciasRequestError } from './http';

/**
 * O que dizer quando uma chamada falha: o próximo passo que a API mandou (`hint` do
 * problem+json), ou o que aconteceu (`detail`). Sem resposta da API, o texto da tela.
 */
export function problemText(error: unknown, fallback: string): string {
  if (error instanceof InstanciasRequestError) return error.hint ?? error.detail ?? fallback;
  return fallback;
}

/** Nome como vai para a API: sem espaço nas pontas nem espaço repetido. */
const cleanName = (value: string): string => value.trim().replace(/\s+/g, ' ');

const FOCUSABLE = 'input:not([disabled]), select:not([disabled]), button:not([disabled])';

interface DialogProps {
  readonly title: string;
  /** Com uma chamada em andamento, Esc e "Cancelar" esperam. */
  readonly busy: boolean;
  readonly onClose: () => void;
  readonly onSubmit: () => void;
  readonly children: ReactNode;
}

/** Moldura do modal: foco entra e fica dentro, Esc fecha, e o foco volta para quem abriu. */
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
    <div className="scrim instancias-scrim">
      <form
        ref={box}
        className="modal instancias-modal"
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
  /** Ação destrutiva: o botão fica vermelho. */
  readonly danger?: boolean;
  readonly disabled?: boolean;
  readonly cancel?: string;
}

function Foot({ busy, onClose, confirm, danger, disabled, cancel = 'Cancelar' }: FootProps) {
  const tone = danger ? 'dan' : 'pri';
  return (
    <div className="foot">
      <button type="button" className="btn sec" disabled={busy} onClick={onClose}>
        {cancel}
      </button>
      <button
        type="submit"
        className={`btn ${tone}${busy ? ' l' : ''}${disabled ? ' d' : ''}`}
        disabled={disabled}
        aria-busy={busy || undefined}
      >
        {busy && <span className="sp" />}
        {confirm}
      </button>
    </div>
  );
}

export interface CreateDialogProps {
  readonly api: InstanciasApi;
  /** Projetos onde dá para criar. Com um só, o campo de projeto não aparece. */
  readonly projects: readonly Project[];
  readonly defaultProjectId: string;
  /** Quantas instâncias de teste cada projeto já tem. */
  readonly counts: Readonly<Record<string, number>>;
  readonly onCreated: (instance: TestInstance) => void;
  readonly onClose: () => void;
}

/** "Nova instância" (S2), no modo teste: só nome e projeto; nasce conectada. */
export function CreateDialog(props: CreateDialogProps) {
  const { api, projects, counts, onCreated, onClose } = props;
  const [name, setName] = useState('');
  const [projectId, setProjectId] = useState(props.defaultProjectId);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const nameId = useId();
  const projectFieldId = useId();
  const hintId = useId();
  const full = (counts[projectId] ?? 0) >= TEST_INSTANCE_LIMIT;

  async function submit(): Promise<void> {
    if (busy || full) return;
    const invalid = instanceNameProblem(name);
    setProblem(invalid);
    if (invalid) return;
    setBusy(true);
    try {
      onCreated(await api.create(projectId, cleanName(name)));
    } catch (error) {
      setProblem(problemText(error, 'Não conseguimos criar a instância. Tente de novo.'));
      setBusy(false);
    }
  }

  return (
    <Dialog
      title="Nova instância de teste"
      busy={busy}
      onClose={onClose}
      onSubmit={() => void submit()}
    >
      <div className="field">
        <label htmlFor={nameId}>Nome</label>
        <input
          id={nameId}
          className={problem ? 'inp e' : 'inp'}
          value={name}
          maxLength={MAX_INSTANCE_NAME_LENGTH}
          placeholder="Ex.: Atendimento da loja"
          autoComplete="off"
          aria-invalid={problem ? true : undefined}
          aria-describedby={hintId}
          onChange={(event) => {
            setName(event.target.value);
            setProblem(null);
          }}
        />
        {problem ? (
          <span id={hintId} className="hint err" role="alert">
            {problem}
          </span>
        ) : (
          <span id={hintId} className="hint">
            Só para você reconhecer. O código usa o ID, que nunca muda.
          </span>
        )}
      </div>
      {projects.length > 1 && (
        <div className="field">
          <label htmlFor={projectFieldId}>Projeto</label>
          <select
            id={projectFieldId}
            className="inp sel"
            value={projectId}
            onChange={(event) => {
              setProjectId(event.target.value);
              setProblem(null);
            }}
          >
            {projects.map((project) => (
              <option key={project.id} value={project.id}>
                {project.name}
              </option>
            ))}
          </select>
          <span className="hint">A instância não troca de projeto depois de criada.</span>
        </div>
      )}
      {full && (
        <p className="limit" role="alert">
          {`Este projeto já tem ${TEST_INSTANCE_LIMIT} instâncias de teste, o máximo por projeto. Exclua uma para criar outra.`}
        </p>
      )}
      <Foot busy={busy} onClose={onClose} confirm="Criar instância" disabled={full} />
    </Dialog>
  );
}

export interface RenameDialogProps {
  readonly api: InstanciasApi;
  readonly instance: TestInstance;
  readonly onRenamed: (instance: TestInstance) => void;
  readonly onClose: () => void;
}

/** "Renomear" (S2): o ID não muda, e a tela diz isso. */
export function RenameDialog({ api, instance, onRenamed, onClose }: RenameDialogProps) {
  const [name, setName] = useState(instance.name);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const nameId = useId();
  const hintId = useId();

  async function submit(): Promise<void> {
    if (busy) return;
    const invalid = instanceNameProblem(name);
    setProblem(invalid);
    if (invalid) return;
    const next = cleanName(name);
    if (next === instance.name) {
      onClose();
      return;
    }
    setBusy(true);
    try {
      onRenamed(await api.rename(instance.id, next));
    } catch (error) {
      setProblem(problemText(error, 'Não conseguimos salvar o nome. Tente de novo.'));
      setBusy(false);
    }
  }

  return (
    <Dialog title="Renomear instância" busy={busy} onClose={onClose} onSubmit={() => void submit()}>
      <div className="field">
        <label htmlFor={nameId}>Nome</label>
        <input
          id={nameId}
          className={problem ? 'inp e' : 'inp'}
          value={name}
          maxLength={MAX_INSTANCE_NAME_LENGTH}
          autoComplete="off"
          aria-invalid={problem ? true : undefined}
          aria-describedby={hintId}
          onChange={(event) => {
            setName(event.target.value);
            setProblem(null);
          }}
        />
        {problem ? (
          <span id={hintId} className="hint err" role="alert">
            {problem}
          </span>
        ) : (
          <span id={hintId} className="hint">
            O ID <code>{instance.id}</code> continua o mesmo; nada quebra no seu código.
          </span>
        )}
      </div>
      <Foot busy={busy} onClose={onClose} confirm="Salvar" />
    </Dialog>
  );
}

export interface RemoveDialogProps {
  readonly api: InstanciasApi;
  readonly instance: TestInstance;
  readonly onRemoved: (instance: TestInstance) => void;
  readonly onClose: () => void;
}

/** "Excluir" (S2), para a instância de teste: some na hora, sem os 7 dias. Pede o nome. */
export function RemoveDialog({ api, instance, onRemoved, onClose }: RemoveDialogProps) {
  const [typed, setTyped] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const fieldId = useId();
  const hintId = useId();
  const matches = cleanName(typed) === cleanName(instance.name);

  async function submit(): Promise<void> {
    if (busy || !matches) return;
    setBusy(true);
    setProblem(null);
    try {
      await api.remove(instance.id);
      onRemoved(instance);
    } catch (error) {
      setProblem(
        problemText(error, 'Não conseguimos excluir. A instância continua aqui. Tente de novo.'),
      );
      setBusy(false);
    }
  }

  return (
    <Dialog
      title={`Excluir "${instance.name}"?`}
      busy={busy}
      onClose={onClose}
      onSubmit={() => void submit()}
    >
      <ul>
        <li>A instância de teste some na hora. Não dá para restaurar.</li>
        <li>
          Chamadas para <code>{instance.id}</code> passam a voltar 404.
        </li>
      </ul>
      <div className="field">
        <label htmlFor={fieldId}>Digite o nome da instância para confirmar</label>
        <input
          id={fieldId}
          className={problem ? 'inp e' : 'inp'}
          value={typed}
          autoComplete="off"
          aria-invalid={problem ? true : undefined}
          aria-describedby={problem ? hintId : undefined}
          onChange={(event) => setTyped(event.target.value)}
        />
        {problem && (
          <span id={hintId} className="hint err" role="alert">
            {problem}
          </span>
        )}
      </div>
      <Foot busy={busy} onClose={onClose} confirm="Excluir instância" danger disabled={!matches} />
    </Dialog>
  );
}

export interface InboxDialogProps {
  /** O que a pessoa pediu: `false` desliga a Inbox (só relay), `true` volta a guardar. */
  readonly store: boolean;
  readonly onConfirm: () => void;
  readonly onClose: () => void;
}

/** "Desligar a Inbox" e "Religar a Inbox" (S3): diz o que muda antes de mudar. */
export function InboxDialog({ store, onConfirm, onClose }: InboxDialogProps) {
  return (
    <Dialog
      title={store ? 'Voltar a guardar conversas?' : 'Parar de guardar conversas?'}
      busy={false}
      onClose={onClose}
      onSubmit={onConfirm}
    >
      <p>
        {store
          ? 'Guardamos a partir de agora. O que chegou enquanto estava em só relay não volta.'
          : 'Daqui em diante, o webhook continua entregando tudo, mas nada fica guardado. A Inbox, o suporte com IA e o log de entregas deixam de ver o conteúdo.'}
      </p>
      <Foot
        busy={false}
        onClose={onClose}
        confirm={store ? 'Voltar a guardar' : 'Parar de guardar'}
      />
    </Dialog>
  );
}
