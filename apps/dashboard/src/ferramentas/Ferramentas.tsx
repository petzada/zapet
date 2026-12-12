// Aba "Ferramentas de IA" em API keys (F5-08, ferramentas.html, quadros 01 e 02 e folha S2):
// à esquerda, como conectar a sua IA (sem key: a ferramenta abre o navegador e a pessoa autoriza
// em `/autorizar`); à direita, o que já está conectado, com desconexão na hora.
//
// A lista se atualiza sozinha enquanto a aba está aberta: depois de autorizar na outra aba, a
// ferramenta aparece aqui sem recarregar ("Conectou agora", S2).
import { mascot } from '@zapet/ui';
import esperando from '@zapet/ui/mascote/esperando.webp';
import {
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
} from 'react';
import { CodeBlock } from '../inicio';
import { ago, dayMonth, daysSince } from '../keys/format';
import { Icon } from '../shell';
import type { ConnectedTool, FerramentasApi } from './api';
import {
  CAN,
  CANNOT,
  cursorInstallLink,
  type InstallToolId,
  installSteps,
  MODE_LABEL,
  mcpUrl,
  TOOL_IDS,
  TOOL_NAMES,
  toolInitials,
  toolName,
} from './content';
import { FerramentasRequestError } from './http';

/** De quanto em quanto tempo a lista se relê com a aba aberta. */
export const TOOLS_POLL_MS = 15_000;
/** Quanto tempo o toast de desconectado fica na tela. */
export const TOOLS_TOAST_MS = 5_000;

export type ToolsLoad =
  | { readonly status: 'loading' }
  | { readonly status: 'error' }
  | { readonly status: 'ready'; readonly tools: readonly ConnectedTool[] };

export interface ConnectedTools {
  readonly load: ToolsLoad;
  /** Ferramenta que apareceu enquanto a aba estava aberta (S2, "Conectou agora"). */
  readonly justConnected: ConnectedTool | null;
  readonly retry: () => void;
  readonly removed: (tool: ConnectedTool) => void;
}

const active = (tools: readonly ConnectedTool[]): ConnectedTool[] =>
  tools.filter((tool) => tool.status === 'active');

/**
 * Ferramentas conectadas do projeto (`null`: todos). Com `live`, relê de tempos em tempos e marca
 * a que chegou depois da primeira carga. Sem `api`, não faz nada (o painel sem a fatia F5-08).
 */
export function useConnectedTools(
  api: FerramentasApi | null,
  projectId: string | null,
  live: boolean,
): ConnectedTools {
  const [load, setLoad] = useState<ToolsLoad>({ status: 'loading' });
  const [justConnected, setJustConnected] = useState<ConnectedTool | null>(null);
  const [attempt, setAttempt] = useState(0);
  const known = useRef<Set<string> | null>(null);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `attempt` existe para recarregar.
  useEffect(() => {
    if (!api) return;
    let current = true;
    setLoad({ status: 'loading' });
    setJustConnected(null);
    known.current = null;
    api.list(projectId).then(
      (tools) => {
        if (!current) return;
        const list = active(tools);
        known.current = new Set(list.map((tool) => tool.id));
        setLoad({ status: 'ready', tools: list });
      },
      () => {
        if (current) setLoad({ status: 'error' });
      },
    );
    return () => {
      current = false;
    };
  }, [api, projectId, attempt]);

  useEffect(() => {
    if (!api || !live) return;
    let current = true;
    const timer = setInterval(() => {
      if (document.visibilityState === 'hidden' || known.current === null) return;
      api.list(projectId).then(
        (tools) => {
          if (!current || known.current === null) return;
          const list = active(tools);
          const fresh = list.find((tool) => !known.current?.has(tool.id));
          known.current = new Set(list.map((tool) => tool.id));
          setLoad({ status: 'ready', tools: list });
          if (fresh) setJustConnected(fresh);
        },
        // Falhou no meio: a lista de antes continua; a próxima volta tenta de novo.
        () => undefined,
      );
    }, TOOLS_POLL_MS);
    return () => {
      current = false;
      clearInterval(timer);
    };
  }, [api, projectId, live]);

  const retry = useCallback(() => setAttempt((count) => count + 1), []);
  const removed = useCallback((tool: ConnectedTool) => {
    known.current?.delete(tool.id);
    setJustConnected((shown) => (shown?.id === tool.id ? null : shown));
    setLoad((state) =>
      state.status === 'ready'
        ? { status: 'ready', tools: state.tools.filter((item) => item.id !== tool.id) }
        : state,
    );
  }, []);

  return { load, justConnected, retry, removed };
}

export interface FerramentasPanelProps {
  readonly api: FerramentasApi;
  readonly connection: ConnectedTools;
  /** Origem da API: o MCP mora em `<origem>/mcp`. */
  readonly apiOrigin: string;
  /** Ferramenta marcada de saída (a das 2 perguntas). */
  readonly initialTool: InstallToolId;
  /** "Conectadas a Clínica Sorriso"; `null` com todos os projetos. */
  readonly projectName: string | null;
  /** Dono e admin veem as ferramentas de todos, com o e-mail de quem conectou. */
  readonly seesAll: boolean;
  readonly now: () => Date;
}

export function FerramentasPanel(props: FerramentasPanelProps) {
  const { api, connection, now, projectName } = props;
  const [revoking, setRevoking] = useState<ConnectedTool | null>(null);
  const [toast, setToast] = useState<ConnectedTool | null>(null);

  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), TOOLS_TOAST_MS);
    return () => clearTimeout(timer);
  }, [toast]);

  return (
    <div className="cols ftools">
      <ConnectCard
        apiOrigin={props.apiOrigin}
        initialTool={props.initialTool}
        justConnected={connection.justConnected}
        now={now}
      />
      <ToolsList
        connection={connection}
        projectName={projectName}
        seesAll={props.seesAll}
        now={now}
        onRevoke={setRevoking}
      />
      {revoking && (
        <RevokeDialog
          api={api}
          target={revoking}
          onCancel={() => setRevoking(null)}
          onRevoked={(tool) => {
            setRevoking(null);
            connection.removed(tool);
            setToast(tool);
          }}
        />
      )}
      <div className="toasts" aria-live="polite">
        {toast && (
          <div className="toast" role="status">
            <span className="tic ok">
              <Icon name="check" />
            </span>
            <div className="tb">
              <b>{toolName(toast.clientName)} desconectado</b>
              <span>
                {toast.projectName} · modo {MODE_LABEL[toast.mode]}
              </span>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

/* ── Conectar a sua IA ── */

function ConnectCard({
  apiOrigin,
  initialTool,
  justConnected,
  now,
}: {
  readonly apiOrigin: string;
  readonly initialTool: InstallToolId;
  readonly justConnected: ConnectedTool | null;
  readonly now: () => Date;
}) {
  const [tool, setTool] = useState<InstallToolId>(initialTool);
  const url = mcpUrl(apiOrigin);
  const steps = installSteps(tool, url);
  const titleId = useId();
  const used = justConnected?.lastUsedAt ? ago(justConnected.lastUsedAt, now()) : null;

  return (
    <section className="card conn-c" aria-labelledby={titleId}>
      {justConnected && (
        <div className="note-ok" role="status">
          <Icon name="check" />
          <span>
            <b>{toolName(justConnected.clientName)} conectado</b>
            {used ? ` · usou ${used}` : ''}. Peça para ele criar uma instância.
          </span>
        </div>
      )}
      <div>
        <h3 id={titleId}>Conectar a sua IA</h3>
        <p className="lead">
          Sem key: a ferramenta abre o navegador e você autoriza aqui no Zapet.
        </p>
      </div>
      <fieldset className="tools">
        <legend className="sr">Ferramenta</legend>
        {TOOL_IDS.map((id) => (
          <button
            key={id}
            type="button"
            className={id === tool ? 'chip s' : 'chip'}
            aria-pressed={id === tool}
            onClick={() => setTool(id)}
          >
            {TOOL_NAMES[id]}
          </button>
        ))}
      </fieldset>
      {tool === 'cursor' && (
        <a className="btn pri add" href={cursorInstallLink(url)}>
          <Icon name="plus" />
          Adicionar ao Cursor
        </a>
      )}
      {steps.lead && <p className="or2">{steps.lead}</p>}
      <CodeBlock label={`Como instalar no ${TOOL_NAMES[tool]}`} snippets={[steps.snippet]} />
      {steps.after && <p className="or2">{steps.after}</p>}
      <CanDo />
    </section>
  );
}

/** O que a IA pode e não pode (quadros 01, 03 e 04). */
export function CanDo() {
  return (
    <div className="cando">
      <div className="yes">
        <h4>A sua IA pode</h4>
        <ul>
          {CAN.map((item) => (
            <li key={item}>
              <Icon name="check" />
              {item}
            </li>
          ))}
        </ul>
      </div>
      <div className="no">
        <h4>Não pode</h4>
        <ul>
          {CANNOT.map((item) => (
            <li key={item}>
              <Icon name="x" />
              {item}
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

/* ── O que está conectado ── */

function usedText(tool: ConnectedTool, now: Date): string {
  if (!tool.lastUsedAt) return 'ainda não usou';
  const recent = ago(tool.lastUsedAt, now);
  if (recent) return `usou ${recent}`;
  return `sem uso há ${daysSince(tool.lastUsedAt, now)} dias`;
}

function ToolsList({
  connection,
  projectName,
  seesAll,
  now,
  onRevoke,
}: {
  readonly connection: ConnectedTools;
  readonly projectName: string | null;
  readonly seesAll: boolean;
  readonly now: () => Date;
  readonly onRevoke: (tool: ConnectedTool) => void;
}) {
  const { load } = connection;
  const titleId = useId();
  if (load.status === 'loading') {
    return (
      <div
        className="card tlist"
        aria-busy="true"
        role="status"
        aria-label="Carregando as ferramentas"
      >
        {['a', 'b', 'c'].map((row) => (
          <div key={row} className="sk tl-sk" />
        ))}
      </div>
    );
  }
  if (load.status === 'error') {
    return (
      <div className="card tlist">
        <div className="note-warn" role="alert">
          <Icon name="alert" />
          <span>
            <b>Não conseguimos carregar as ferramentas conectadas.</b>
          </span>
          <button type="button" className="btn sec sm" onClick={connection.retry}>
            Tentar de novo
          </button>
        </div>
      </div>
    );
  }
  if (load.tools.length === 0) {
    return (
      <div className="card kcenter">
        <div className="empty flat">
          <img
            className="sm"
            src={esperando}
            alt=""
            width={mascot.esperando.width}
            height={mascot.esperando.height}
          />
          <h3>Nenhuma ferramenta conectada</h3>
          <p>
            Quando você autorizar, ela aparece aqui com o último uso. Dá para desconectar a qualquer
            hora.
          </p>
        </div>
      </div>
    );
  }
  const at = now();
  return (
    <section className="card tlist" aria-labelledby={titleId}>
      <div className="card-h">
        <h3 id={titleId}>
          {projectName ? `Conectadas a ${projectName}` : 'Ferramentas conectadas'}
        </h3>
        <small>{load.tools.length}</small>
      </div>
      <ul className="tl-rows">
        {load.tools.map((tool) => {
          const name = toolName(tool.clientName);
          const where = [
            projectName ? null : tool.projectName,
            `autorizada em ${dayMonth(tool.authorizedAt, at)}`,
            seesAll ? tool.userEmail : null,
          ].filter(Boolean);
          return (
            <li key={tool.id} className="tl">
              <span className="ti" aria-hidden="true">
                {toolInitials(tool.clientName)}
              </span>
              <div className="tx">
                <b>
                  <span className="nm">{name}</span>
                  <span className={`ttag ${tool.mode}`}>{MODE_LABEL[tool.mode]}</span>
                </b>
                <span className="s2">{where.join(' · ')}</span>
                <span className="s2">{usedText(tool, at)}</span>
              </div>
              <button
                type="button"
                className="btn gho sm"
                aria-label={`Desconectar ${name}`}
                onClick={() => onRevoke(tool)}
              >
                Desconectar
              </button>
            </li>
          );
        })}
      </ul>
      <p className="tl-foot">
        Cada autorização vale para um projeto. Desconectar corta o acesso na hora.
      </p>
    </section>
  );
}

/* ── Desconectar ── */

function problemText(error: unknown, fallback: string): string {
  if (error instanceof FerramentasRequestError && error.detail) {
    return error.hint ? `${error.detail} ${error.hint}` : error.detail;
  }
  return fallback;
}

function RevokeDialog({
  api,
  target,
  onCancel,
  onRevoked,
}: {
  readonly api: FerramentasApi;
  readonly target: ConnectedTool;
  readonly onCancel: () => void;
  readonly onRevoked: (tool: ConnectedTool) => void;
}) {
  const name = toolName(target.clientName);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  async function submit(event: FormEvent): Promise<void> {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setProblem(null);
    try {
      onRevoked(await api.revoke(target.id));
    } catch (error) {
      setProblem(problemText(error, 'Não conseguimos desconectar. Tente de novo.'));
      setBusy(false);
    }
  }

  return (
    <Modal title={`Desconectar o ${name}?`} onClose={busy ? undefined : onCancel}>
      <form onSubmit={(event) => void submit(event)} noValidate>
        <p>
          O {name} perde acesso a {target.projectName} (modo {MODE_LABEL[target.mode]}) na hora.
          Para voltar, é só autorizar de novo.
        </p>
        {problem && (
          <span className="hint err" role="alert">
            {problem}
          </span>
        )}
        <div className="foot">
          <button type="button" className="btn sec" data-autofocus onClick={onCancel}>
            Cancelar
          </button>
          <button
            type="submit"
            className={busy ? 'btn dan l' : 'btn dan'}
            aria-busy={busy || undefined}
          >
            {busy && <span className="sp" />}
            Desconectar
          </button>
        </div>
      </form>
    </Modal>
  );
}

const FOCUSABLE =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

function Modal({
  title,
  onClose,
  children,
}: {
  readonly title: string;
  readonly onClose: (() => void) | undefined;
  readonly children: ReactNode;
}) {
  const titleId = useId();
  const box = useRef<HTMLDivElement | null>(null);

  // O foco entra no modal ao abrir e volta para onde estava ao fechar.
  useEffect(() => {
    const before = document.activeElement;
    const first =
      box.current?.querySelector<HTMLElement>('[data-autofocus]') ??
      box.current?.querySelector<HTMLElement>(FOCUSABLE);
    first?.focus();
    return () => {
      if (before instanceof HTMLElement && before.isConnected) before.focus();
    };
  }, []);

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>): void {
    if (event.key === 'Escape' && onClose) {
      event.stopPropagation();
      onClose();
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
      className="scrim keys-scrim"
      onPointerDown={(event) => {
        if (event.target === event.currentTarget) onClose?.();
      }}
    >
      <div
        ref={box}
        className="modal"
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
