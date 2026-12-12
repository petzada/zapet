// API keys (F2-25, keys.html): lista por projeto, criar, mostrar a key inteira uma única vez,
// revogar com confirmação, e a aba "Ferramentas de IA" (F5-08, D-94: `../ferramentas`).
//
// A key inteira vive só no estado desta tela, enquanto o bloco de revelação está aberto. Não
// vai para `localStorage`, log nem URL; ao fechar com "Já copiei", some.
import { mascot } from '@zapet/ui';
import esperando from '@zapet/ui/mascote/esperando.webp';
import espiando from '@zapet/ui/mascote/espiando.webp';
import preocupado from '@zapet/ui/mascote/preocupado.webp';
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
import { useSearchParams } from 'react-router';
import { getAnswers } from '../auth/onboarding';
import {
  type FerramentasApi,
  FerramentasPanel,
  preferredTool,
  useConnectedTools,
} from '../ferramentas';
import { ALL_PROJECTS, externalLinks, Icon, type Project, useShell } from '../shell';
import { useMenu } from '../shell/useMenu';
import {
  type ApiKeyItem,
  type CreatedKey,
  type KeyMode,
  type KeysApi,
  MAX_KEY_NAME_LENGTH,
  REVOKED_VISIBLE_DAYS,
  ROTATION_GRACE_HOURS,
  UNUSED_WARNING_DAYS,
} from './api';
import {
  FIRST_TEST_KEY_NAME,
  HEAD_DEFAULT,
  HEAD_FIRST_TEST,
  KEY_TOOLS,
  keyNameProblem,
  MODE_LABEL,
  UNNAMED_KEY,
} from './content';
import { ago, DAY, dayMonth, daysSince, plusDays, remaining } from './format';
import { KeysRequestError } from './http';

/** Quanto tempo o botão fica em "Copiado" antes de voltar. */
const COPIED_MS = 2000;

export interface KeysProps {
  readonly api: KeysApi;
  /** Aba "Ferramentas de IA" (F5-08). Sem ela, a aba mostra só o vazio. */
  readonly tools?: { readonly api: FerramentasApi; readonly apiOrigin: string };
  /** Relógio da tela; os testes fixam. */
  readonly now?: () => Date;
}

type Tab = 'keys' | 'tools';

type Load =
  | { readonly status: 'loading' }
  | { readonly status: 'error'; readonly message: string }
  | { readonly status: 'ready'; readonly keys: readonly ApiKeyItem[] };

type Dialog =
  | { readonly kind: 'create'; readonly mode: KeyMode }
  | { readonly kind: 'revoke'; readonly key: ApiKeyItem }
  | { readonly kind: 'rename'; readonly key: ApiKeyItem }
  | { readonly kind: 'rotate'; readonly key: ApiKeyItem };

interface Revealed {
  readonly created: CreatedKey;
  /** A 1ª key de teste aparece na própria página, com os atalhos (quadro 02). */
  readonly first: boolean;
}

const realNow = (): Date => new Date();

/** Os textos da API marcam código com crases: na tela viram `<code>`. */
function withCode(text: string): ReactNode {
  let offset = 0;
  return text.split('`').map((part, index) => {
    const start = offset;
    offset += part.length + 1;
    return index % 2 === 1 ? <code key={start}>{part}</code> : part;
  });
}

/** O texto da API quando ela explicou o erro; senão, o da tela. */
function problemText(error: unknown, fallback: string): string {
  if (error instanceof KeysRequestError && error.detail) {
    return error.hint ? `${error.detail} ${error.hint}` : error.detail;
  }
  return fallback;
}

const keyName = (key: ApiKeyItem): string => key.name?.trim() || UNNAMED_KEY;

/** `?aba=ferramentas` abre direto na aba de ferramentas (o link da página de autorização). */
export const TOOLS_TAB_PARAM = 'ferramentas';

export function Keys({ api, tools, now = realNow }: KeysProps) {
  const { me, workspace, mode, projectId } = useShell();
  const [params] = useSearchParams();
  const [tab, setTab] = useState<Tab>(() =>
    params.get('aba') === TOOLS_TAB_PARAM ? 'tools' : 'keys',
  );
  const toolsProject = projectId === ALL_PROJECTS ? null : projectId;
  const connection = useConnectedTools(tools?.api ?? null, toolsProject, tab === 'tools');
  const toolCount = tools && connection.load.status === 'ready' ? connection.load.tools.length : 0;
  const [load, setLoad] = useState<Load>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [revealed, setRevealed] = useState<Revealed | null>(null);
  const [firstBusy, setFirstBusy] = useState(false);
  const [firstProblem, setFirstProblem] = useState<string | null>(null);
  const keysTabId = useId();
  const toolsTabId = useId();
  const panelId = useId();

  // biome-ignore lint/correctness/useExhaustiveDependencies: `attempt` existe para recarregar.
  useEffect(() => {
    let current = true;
    setLoad({ status: 'loading' });
    // Trocar de modo ou de projeto fecha o que estava aberto: a key revelada não fica na tela.
    setRevealed(null);
    setDialog(null);
    setFirstProblem(null);
    api.list({ projectId, mode }).then(
      (keys) => {
        if (current) setLoad({ status: 'ready', keys });
      },
      (error: unknown) => {
        if (!current) return;
        setLoad({
          status: 'error',
          message: problemText(error, 'Confira a internet e tente de novo.'),
        });
      },
    );
    return () => {
      current = false;
    };
  }, [api, projectId, mode, attempt]);

  const projects = workspace.projects;
  const targetProjectId =
    projectId !== ALL_PROJECTS
      ? projectId
      : (projects.find((project) => project.id === me.account?.default_project_id)?.id ??
        projects[0]?.id ??
        projectId);
  const projectName = (id: string): string =>
    projects.find((project) => project.id === id)?.name ?? 'Outro projeto';

  const keys = load.status === 'ready' ? load.keys : [];
  const inScope = (key: ApiKeyItem): boolean =>
    key.mode === mode && (projectId === ALL_PROJECTS || key.projectId === projectId);

  function put(key: ApiKeyItem): void {
    setLoad((state) =>
      state.status === 'ready'
        ? { status: 'ready', keys: state.keys.map((item) => (item.id === key.id ? key : item)) }
        : state,
    );
  }

  function added(created: CreatedKey, first: boolean): void {
    if (inScope(created.key)) {
      setLoad((state) =>
        state.status === 'ready' ? { status: 'ready', keys: [created.key, ...state.keys] } : state,
      );
    }
    setDialog(null);
    setRevealed({ created, first });
  }

  /** Relê a lista sem trocar a tela pelo esqueleto (depois de trocar uma key). */
  async function refresh(): Promise<void> {
    try {
      const next = await api.list({ projectId, mode });
      setLoad({ status: 'ready', keys: next });
    } catch {
      // A lista de antes continua na tela; a próxima carga corrige.
    }
  }

  async function createFirstTestKey(): Promise<void> {
    if (firstBusy) return;
    setFirstBusy(true);
    setFirstProblem(null);
    try {
      const created = await api.create({
        projectId: targetProjectId,
        mode: 'test',
        name: FIRST_TEST_KEY_NAME,
      });
      added(created, true);
    } catch (error) {
      setFirstProblem(problemText(error, 'Não conseguimos criar a key. Tente de novo.'));
    } finally {
      setFirstBusy(false);
    }
  }

  const firstReveal = revealed?.first ? revealed : null;
  const empty = load.status === 'ready' && keys.length === 0;
  const suspended = me.account?.tenant_status === 'suspended';

  return (
    <div className="keys">
      <div className="head">
        <div className="grow">
          <h2>API keys</h2>
          <p>{firstReveal ? HEAD_FIRST_TEST : HEAD_DEFAULT}</p>
          <div className="ktabs" role="tablist" aria-label="Seções de API keys">
            <button
              type="button"
              role="tab"
              id={keysTabId}
              aria-selected={tab === 'keys'}
              aria-controls={panelId}
              className={tab === 'keys' ? 'ktab s' : 'ktab'}
              onClick={() => setTab('keys')}
            >
              Keys
            </button>
            <button
              type="button"
              role="tab"
              id={toolsTabId}
              aria-selected={tab === 'tools'}
              aria-controls={panelId}
              className={tab === 'tools' ? 'ktab s' : 'ktab'}
              onClick={() => setTab('tools')}
            >
              Ferramentas de IA
              {toolCount > 0 && <span className="n">{toolCount}</span>}
            </button>
          </div>
        </div>
        {tab === 'keys' && load.status === 'ready' && !firstReveal && (
          <div className="ha">
            <button
              type="button"
              className={empty ? 'btn sec' : 'btn pri'}
              onClick={() => setDialog({ kind: 'create', mode })}
            >
              <Icon name="plus" />
              Nova key
            </button>
          </div>
        )}
      </div>

      <div
        className="kpanel"
        role="tabpanel"
        id={panelId}
        aria-labelledby={tab === 'keys' ? keysTabId : toolsTabId}
      >
        {tab === 'tools' ? (
          tools ? (
            <FerramentasPanel
              api={tools.api}
              connection={connection}
              apiOrigin={tools.apiOrigin}
              initialTool={preferredTool(getAnswers()?.tool)}
              projectName={toolsProject ? projectName(toolsProject) : null}
              seesAll={me.account?.role === 'owner' || me.account?.role === 'admin'}
              now={now}
            />
          ) : (
            <ToolsEmpty />
          )
        ) : (
          <>
            {suspended && (
              <div className="note-warn" role="status">
                <Icon name="alert" />
                <span>
                  <b>API pausada por falta de pagamento.</b> Suas keys continuam valendo e voltam a
                  funcionar assim que o pagamento cair.
                </span>
              </div>
            )}
            {load.status === 'loading' ? (
              <Skeleton />
            ) : load.status === 'error' ? (
              <div className="card panel-err" role="alert">
                <img
                  src={preocupado}
                  alt=""
                  width={mascot.preocupado.width}
                  height={mascot.preocupado.height}
                />
                <h3>Não conseguimos carregar suas keys</h3>
                <p>{withCode(load.message)}</p>
                <button
                  type="button"
                  className="btn sec sm"
                  onClick={() => setAttempt((count) => count + 1)}
                >
                  Tentar de novo
                </button>
              </div>
            ) : firstReveal ? (
              <FirstReveal secret={firstReveal.created.secret} onDone={() => setRevealed(null)} />
            ) : empty ? (
              mode === 'test' ? (
                <div className="card kcenter">
                  <div className="empty flat">
                    <img
                      className="sm"
                      src={espiando}
                      alt=""
                      width={mascot.espiando.width}
                      height={mascot.espiando.height}
                    />
                    <h3>Crie sua key de teste</h3>
                    <p>
                      Ela serve para testar à vontade: nada é enviado de verdade. Mostramos a key
                      inteira uma única vez.
                    </p>
                    <div className="acts">
                      <button
                        type="button"
                        className={firstBusy ? 'btn pri l' : 'btn pri'}
                        aria-busy={firstBusy || undefined}
                        onClick={() => void createFirstTestKey()}
                      >
                        {firstBusy && <span className="sp" />}
                        <Icon name="plus" />
                        Criar key de teste
                      </button>
                    </div>
                    {firstProblem && (
                      <span className="hint err" role="alert">
                        {withCode(firstProblem)}
                      </span>
                    )}
                  </div>
                </div>
              ) : (
                <div className="card kcenter">
                  <div className="empty flat">
                    <img
                      className="sm"
                      src={espiando}
                      alt=""
                      width={mascot.espiando.width}
                      height={mascot.espiando.height}
                    />
                    <h3>Crie sua primeira key de produção</h3>
                    <p>
                      Ela envia mensagens reais pelas instâncias conectadas. A key de teste continua
                      valendo no modo Teste.
                    </p>
                    <div className="acts">
                      <button
                        type="button"
                        className="btn pri"
                        onClick={() => setDialog({ kind: 'create', mode: 'live' })}
                      >
                        <Icon name="plus" />
                        Criar key de produção
                      </button>
                    </div>
                  </div>
                </div>
              )
            ) : (
              <KeyList
                keys={keys}
                projects={projects}
                grouped={projectId === ALL_PROJECTS}
                mode={mode}
                now={now()}
                canRename={api.rename !== undefined}
                canRotate={api.rotate !== undefined}
                onAction={(kind, key) => setDialog({ kind, key })}
              />
            )}
          </>
        )}
      </div>

      {dialog?.kind === 'create' && (
        <CreateDialog
          api={api}
          projects={projects}
          initialProjectId={targetProjectId}
          initialMode={dialog.mode}
          onCancel={() => setDialog(null)}
          onCreated={(created) => added(created, false)}
        />
      )}
      {dialog?.kind === 'revoke' && (
        <RevokeDialog
          api={api}
          target={dialog.key}
          now={now()}
          onCancel={() => setDialog(null)}
          onRevoked={(key) => {
            put(key);
            setDialog(null);
          }}
        />
      )}
      {dialog?.kind === 'rename' && api.rename && (
        <RenameDialog
          rename={api.rename.bind(api)}
          target={dialog.key}
          onCancel={() => setDialog(null)}
          onRenamed={(key) => {
            put(key);
            setDialog(null);
          }}
        />
      )}
      {dialog?.kind === 'rotate' && api.rotate && (
        <RotateDialog
          rotate={api.rotate.bind(api)}
          target={dialog.key}
          now={now()}
          onCancel={() => setDialog(null)}
          onRevokeInstead={() => setDialog({ kind: 'revoke', key: dialog.key })}
          onRotated={(created) => {
            added(created, false);
            void refresh();
          }}
        />
      )}
      {revealed && !revealed.first && (
        <RevealDialog
          created={revealed.created}
          projectName={projectName(revealed.created.key.projectId)}
          onDone={() => setRevealed(null)}
        />
      )}
    </div>
  );
}

/* ── Lista ── */

type RowAction = 'rename' | 'rotate' | 'revoke';

interface KeyListProps {
  readonly keys: readonly ApiKeyItem[];
  readonly projects: readonly Project[];
  readonly grouped: boolean;
  readonly mode: KeyMode;
  readonly now: Date;
  readonly canRename: boolean;
  readonly canRotate: boolean;
  readonly onAction: (kind: RowAction, key: ApiKeyItem) => void;
}

function KeyList({ keys, projects, grouped, mode, now, ...row }: KeyListProps) {
  const groups: { id: string; name: string | null; keys: ApiKeyItem[] }[] = [];
  if (grouped) {
    for (const project of projects) {
      const own = keys.filter((key) => key.projectId === project.id);
      if (own.length > 0) groups.push({ id: project.id, name: project.name, keys: own });
    }
    const known = new Set(projects.map((project) => project.id));
    const others = keys.filter((key) => !known.has(key.projectId));
    if (others.length > 0) groups.push({ id: 'others', name: 'Outro projeto', keys: others });
  } else {
    groups.push({ id: 'only', name: null, keys: [...keys] });
  }

  return (
    <div className="card klist">
      {groups.map((group) => (
        <section key={group.id} aria-label={group.name ?? 'Keys'}>
          {group.name !== null && <h3 className="grp">{group.name}</h3>}
          <ul>
            {group.keys.map((key) => (
              <KeyRow key={key.id} item={key} now={now} {...row} />
            ))}
          </ul>
        </section>
      ))}
      <div className="foot2">
        {mode === 'live'
          ? 'Mostrando keys de produção · as de teste ficam no modo Teste'
          : 'Mostrando keys de teste · as de produção ficam no modo Produção'}
      </div>
    </div>
  );
}

function Warn({ children }: { readonly children: ReactNode }) {
  return (
    <span className="warn">
      <Icon name="alert" />
      {children}
    </span>
  );
}

interface KeyRowProps extends Omit<KeyListProps, 'keys' | 'projects' | 'grouped' | 'mode'> {
  readonly item: ApiKeyItem;
}

function KeyRow({ item, now, canRename, canRotate, onAction }: KeyRowProps) {
  const revoked = item.revokedAt !== null;
  const name = keyName(item);
  const expiresIn = !revoked && item.expiresAt ? remaining(item.expiresAt, now) : null;
  const blocked = !revoked && item.browserBlockedToday ? item.browserBlockedToday : 0;

  let sub = `Criada em ${dayMonth(item.createdAt, now)}`;
  let used: ReactNode;
  if (item.revokedAt !== null) {
    sub = `Revogada em ${dayMonth(item.revokedAt, now)}`;
    used = `Sai da lista em ${dayMonth(plusDays(item.revokedAt, REVOKED_VISIBLE_DAYS), now)}`;
  } else {
    const last = item.lastUsedAt;
    const recent = last ? ago(last, now) : null;
    const idleDays = daysSince(last ?? item.createdAt, now);
    const usage: ReactNode =
      last === null ? (
        'Nunca usada'
      ) : recent ? (
        <>
          Usada <b>{recent}</b>
          {item.lastUsedBy && <b> pelo {item.lastUsedBy}</b>}
          {item.lastUsedIps !== undefined && item.lastUsedIps > 1 && ` · ${item.lastUsedIps} IPs`}
        </>
      ) : (
        `Última vez em ${dayMonth(last, now)}`
      );
    used = expiresIn ? (
      <>
        <b>Para de valer em {expiresIn}</b>
        {recent ? ` · usada ${recent}` : ''}
      </>
    ) : (
      <>
        {usage}
        {blocked > 0 ? (
          <Warn>Bloqueada no navegador · {blocked} hoje</Warn>
        ) : (
          idleDays >= UNUSED_WARNING_DAYS && <Warn>Sem uso há {idleDays} dias</Warn>
        )}
      </>
    );
  }

  return (
    <li>
      <div className={revoked ? 'k off' : 'k'}>
        <div className="who">
          <div className="nm" title={name}>
            {name}
          </div>
          <div className="sub">{sub}</div>
        </div>
        <code>
          {item.prefix}…{revoked && <span className="vh"> (revogada)</span>}
        </code>
        <div className="used">{used}</div>
        {revoked ? (
          <span />
        ) : (
          <RowMenu name={name} canRename={canRename} canRotate={canRotate}>
            {(kind) => onAction(kind, item)}
          </RowMenu>
        )}
      </div>
      {blocked > 0 && (
        <div className="note-warn">
          <Icon name="alert" />
          <span>
            Recusamos {blocked} {blocked === 1 ? 'chamada' : 'chamadas'} desta key vindas de um
            navegador hoje, onde qualquer pessoa veria a key. Seu app recebeu o erro{' '}
            <code>browser_requests_blocked</code>. Mova a chamada para o servidor do seu app, como
            uma Edge Function.
          </span>
        </div>
      )}
    </li>
  );
}

interface RowMenuProps {
  readonly name: string;
  readonly canRename: boolean;
  readonly canRotate: boolean;
  readonly children: (kind: RowAction) => void;
}

function RowMenu({ name, canRename, canRotate, children: choose }: RowMenuProps) {
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLButtonElement | null>(null);
  const close = useCallback(() => setOpen(false), []);
  const { menuRef, onKeyDown } = useMenu(open, close, anchor);
  const menuId = useId();

  function pick(kind: RowAction): void {
    setOpen(false);
    choose(kind);
  }

  return (
    <div className="kmenu">
      <button
        ref={anchor}
        type="button"
        className="btn gho sm icon"
        aria-label={`Ações da key ${name}`}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        onClick={() => setOpen((value) => !value)}
      >
        <Icon name="more" />
      </button>
      {open && (
        <div ref={menuRef} id={menuId} className="menu" role="menu" onKeyDown={onKeyDown}>
          {canRename && (
            <button type="button" role="menuitem" className="mi" onClick={() => pick('rename')}>
              <Icon name="text" />
              Renomear
            </button>
          )}
          {canRotate && (
            <button type="button" role="menuitem" className="mi" onClick={() => pick('rotate')}>
              <Icon name="refresh" />
              Trocar key
            </button>
          )}
          <button type="button" role="menuitem" className="mi del" onClick={() => pick('revoke')}>
            <Icon name="x" />
            Revogar agora
          </button>
        </div>
      )}
    </div>
  );
}

function Skeleton() {
  return (
    <div className="card klist" aria-busy="true" role="status" aria-label="Carregando as keys">
      <div className="sk grp-sk" />
      {['a', 'b', 'c', 'd', 'e', 'f', 'g'].map((row) => (
        <div key={row} className="sk row-sk" />
      ))}
    </div>
  );
}

function ToolsEmpty() {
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
          Quando você autorizar uma ferramenta de IA, ela aparece aqui com o último uso. Dá para
          desconectar a qualquer hora.
        </p>
      </div>
    </div>
  );
}

/* ── A key inteira, uma única vez ── */

type CopyState = 'idle' | 'ok' | 'fail';

function useCopy(): [CopyState, (text: string) => Promise<void>] {
  const [state, setState] = useState<CopyState>('idle');
  useEffect(() => {
    if (state === 'idle') return;
    const timer = setTimeout(() => setState('idle'), COPIED_MS);
    return () => clearTimeout(timer);
  }, [state]);
  const copy = useCallback(async (text: string): Promise<void> => {
    try {
      await navigator.clipboard.writeText(text);
      setState('ok');
    } catch {
      setState('fail');
    }
  }, []);
  return [state, copy];
}

function KeyBox({ secret }: { readonly secret: string }) {
  const [state, copy] = useCopy();
  return (
    <div className="keybox">
      {/* biome-ignore lint/a11y/noNoninteractiveTabindex: se copiar falhar, a pessoa seleciona o texto pelo teclado. */}
      <code tabIndex={0}>{secret}</code>
      <button
        type="button"
        className={state === 'ok' ? 'copy ok' : 'copy'}
        data-autofocus
        onClick={() => void copy(secret)}
      >
        <Icon name={state === 'ok' ? 'check' : 'copy'} />
        <span aria-live="polite">
          {state === 'ok'
            ? 'Copiado'
            : state === 'fail'
              ? 'Não deu para copiar. Selecione o texto.'
              : 'Copiar'}
        </span>
      </button>
    </div>
  );
}

/** Quadro 02: a 1ª key de teste, na própria página, com os atalhos das ferramentas. */
function FirstReveal({ secret, onDone }: { readonly secret: string; readonly onDone: () => void }) {
  const [copied, setCopied] = useState<{ tool: string; ok: boolean } | null>(null);
  const titleId = useId();

  async function copyPrompt(toolName: string, prompt: string): Promise<void> {
    try {
      await navigator.clipboard.writeText(prompt);
      setCopied({ tool: toolName, ok: true });
    } catch {
      setCopied({ tool: toolName, ok: false });
    }
  }

  return (
    <section className="card kcenter" aria-labelledby={titleId}>
      <div className="first reveal">
        <div>
          <h3 id={titleId}>Sua key de teste</h3>
          <p>Guarde agora: depois desta tela só mostramos o começo dela.</p>
        </div>
        <KeyBox secret={secret} />
        <div className="note-info">
          <Icon name="lock" />
          <span>
            Cole como <b>secret</b> (variável de ambiente), nunca no código do navegador: lá,
            qualquer pessoa veria a key.
            {externalLinks.docs && (
              <>
                {' '}
                <a href={externalLinks.docs} target="_blank" rel="noreferrer">
                  Por quê?
                </a>
              </>
            )}
          </span>
        </div>
        <div>
          <p className="tools-t">Usar numa ferramenta</p>
          <div className="tools">
            {KEY_TOOLS.map((tool) => (
              <button
                key={tool.id}
                type="button"
                className="btn sec"
                onClick={() => void copyPrompt(tool.toolName, tool.prompt)}
              >
                {tool.label}
              </button>
            ))}
            {externalLinks.docs && (
              <a className="btn gho" href={externalLinks.docs} target="_blank" rel="noreferrer">
                Outras
              </a>
            )}
          </div>
          <p className="tools-s" aria-live="polite">
            {copied === null
              ? 'Cada botão copia um prompt pronto. A key não vai no prompt: você cola no campo de secret.'
              : copied.ok
                ? `Prompt copiado. Cole no ${copied.tool} e, quando ele pedir o secret, cole a key.`
                : 'Não deu para copiar o prompt. Tente de novo.'}
          </p>
        </div>
        <div className="first-foot">
          <button type="button" className="btn pri" onClick={onDone}>
            Já copiei
          </button>
        </div>
      </div>
    </section>
  );
}

/* ── Modais ── */

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex="0"]';

interface ModalProps {
  readonly title: string;
  /** Esc e clique fora fecham. Sem isso, só os botões de dentro fecham. */
  readonly onClose?: () => void;
  readonly wide?: boolean;
  readonly className?: string;
  readonly children: ReactNode;
}

function Modal({ title, onClose, wide, className, children }: ModalProps) {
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
        className={['modal', wide && 'wide', className].filter(Boolean).join(' ')}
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

function Busy({
  busy,
  kind,
  disabled,
  children,
}: {
  readonly busy: boolean;
  readonly kind: 'pri' | 'dan';
  readonly disabled?: boolean;
  readonly children: ReactNode;
}) {
  const cls = `btn ${kind}${busy ? ' l' : ''}${disabled ? ' d' : ''}`;
  return (
    <button type="submit" className={cls} aria-busy={busy || undefined} disabled={disabled}>
      {busy && <span className="sp" />}
      {children}
    </button>
  );
}

/** Estado comum dos formulários dos modais: enviando e o erro que a pessoa lê. */
function useSubmit(fallback: string) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  async function run(action: () => Promise<void>): Promise<void> {
    if (busy) return;
    setBusy(true);
    setProblem(null);
    try {
      await action();
    } catch (error) {
      setProblem(problemText(error, fallback));
      setBusy(false);
    }
  }
  return { busy, problem, setProblem, run };
}

interface CreateDialogProps {
  readonly api: KeysApi;
  readonly projects: readonly Project[];
  readonly initialProjectId: string;
  readonly initialMode: KeyMode;
  readonly onCancel: () => void;
  readonly onCreated: (created: CreatedKey) => void;
}

function CreateDialog(props: CreateDialogProps) {
  const { api, projects, onCancel, onCreated } = props;
  const [name, setName] = useState('');
  const [projectId, setProjectId] = useState(props.initialProjectId);
  const [mode, setMode] = useState<KeyMode>(props.initialMode);
  const { busy, problem, setProblem, run } = useSubmit(
    'Não conseguimos criar a key. Tente de novo.',
  );
  const nameId = useId();
  const projectFieldId = useId();
  const hintId = useId();
  const typeName = useId();

  function submit(event: FormEvent): void {
    event.preventDefault();
    const invalid = keyNameProblem(name, MAX_KEY_NAME_LENGTH);
    if (invalid) {
      setProblem(invalid);
      return;
    }
    void run(async () => onCreated(await api.create({ projectId, mode, name: name.trim() })));
  }

  return (
    <Modal title="Nova key" onClose={onCancel} wide>
      <form onSubmit={submit} noValidate>
        <div className="field">
          <label htmlFor={nameId}>Nome</label>
          <input
            id={nameId}
            className={problem ? 'inp e' : 'inp'}
            data-autofocus
            value={name}
            maxLength={MAX_KEY_NAME_LENGTH}
            autoComplete="off"
            placeholder="Produção · Railway"
            aria-invalid={problem !== null || undefined}
            aria-describedby={hintId}
            onChange={(event) => {
              setName(event.target.value);
              setProblem(null);
            }}
          />
          {problem ? (
            <span id={hintId} className="hint err" role="alert">
              {withCode(problem)}
            </span>
          ) : (
            <span id={hintId} className="hint">
              Para você saber onde ela está sendo usada.
            </span>
          )}
        </div>
        <div className="field">
          <label htmlFor={projectFieldId}>Projeto</label>
          <select
            id={projectFieldId}
            className="inp sel"
            value={projectId}
            onChange={(event) => setProjectId(event.target.value)}
          >
            {projects.map((project) => (
              <option key={project.id} value={project.id}>
                {project.name}
              </option>
            ))}
          </select>
        </div>
        <fieldset className="field">
          <legend>Tipo</legend>
          <div className="opts">
            <label className={mode === 'live' ? 'opt s' : 'opt'}>
              <input
                type="radio"
                name={typeName}
                checked={mode === 'live'}
                onChange={() => setMode('live')}
              />
              <div>
                <b>Produção</b>
                <span>Envia mensagens reais pelas instâncias conectadas</span>
              </div>
            </label>
            <label className={mode === 'test' ? 'opt s' : 'opt'}>
              <input
                type="radio"
                name={typeName}
                checked={mode === 'test'}
                onChange={() => setMode('test')}
              />
              <div>
                <b>Teste</b>
                <span>Só no sandbox, nada é enviado</span>
              </div>
            </label>
          </div>
        </fieldset>
        <div className="foot">
          <button type="button" className="btn sec" onClick={onCancel}>
            Cancelar
          </button>
          <Busy busy={busy} kind="pri">
            Criar key
          </Busy>
        </div>
      </form>
    </Modal>
  );
}

/** Quadro 03: revelação única. Esc e clique fora não fecham; só "Já copiei". */
function RevealDialog({
  created,
  projectName,
  onDone,
}: {
  readonly created: CreatedKey;
  readonly projectName: string;
  readonly onDone: () => void;
}) {
  const { key, secret } = created;
  return (
    <Modal title={`Key criada: ${keyName(key)}`} wide className="reveal">
      <p>
        Projeto {projectName} · {MODE_LABEL[key.mode]}. Copie agora: por segurança, depois só
        mostramos o começo.
      </p>
      <KeyBox secret={secret} />
      {key.mode === 'live' ? (
        <div className="note-warn">
          <Icon name="alert" />
          <span>Ela envia mensagens reais. Guarde como secret no servidor.</span>
        </div>
      ) : (
        <div className="note-info">
          <Icon name="lock" />
          <span>
            Ela não envia mensagens de verdade. Cole como <b>secret</b> (variável de ambiente),
            nunca no código do navegador.
          </span>
        </div>
      )}
      <div className="foot">
        <button type="button" className="btn pri" onClick={onDone}>
          Já copiei
        </button>
      </div>
    </Modal>
  );
}

function RevokeDialog({
  api,
  target,
  now,
  onCancel,
  onRevoked,
}: {
  readonly api: KeysApi;
  readonly target: ApiKeyItem;
  readonly now: Date;
  readonly onCancel: () => void;
  readonly onRevoked: (key: ApiKeyItem) => void;
}) {
  const name = keyName(target);
  const last = target.lastUsedAt;
  // Usada nas últimas 24 h: o app para na hora, então a confirmação pede o nome.
  const recent = last !== null && now.getTime() - new Date(last).getTime() < DAY;
  const [typed, setTyped] = useState('');
  const { busy, problem, run } = useSubmit('Não conseguimos revogar a key. Tente de novo.');
  const fieldId = useId();
  const matches = typed.trim() === name;

  function submit(event: FormEvent): void {
    event.preventDefault();
    if (recent && !matches) return;
    void run(async () => onRevoked(await api.revoke(target.id)));
  }

  return (
    <Modal title={`Revogar "${name}"?`} onClose={onCancel} wide>
      <form onSubmit={submit} noValidate>
        {recent && last !== null ? (
          <>
            <p>
              Ela foi usada{' '}
              <b>
                {ago(last, now)}
                {target.lastUsedIps !== undefined &&
                  target.lastUsedIps > 1 &&
                  ` por ${target.lastUsedIps} IPs`}
              </b>
              . Tudo que usa esta key para de funcionar agora e recebe erro 401.
            </p>
            <div className="field">
              <label htmlFor={fieldId}>Digite o nome da key para confirmar</label>
              <input
                id={fieldId}
                className="inp"
                data-autofocus
                value={typed}
                autoComplete="off"
                placeholder={name}
                onChange={(event) => setTyped(event.target.value)}
              />
            </div>
          </>
        ) : (
          <p>
            {last === null
              ? 'Ela nunca foi usada.'
              : `Ela não é usada desde ${dayMonth(last, now)}.`}{' '}
            Chamadas com ela passam a receber erro 401.
          </p>
        )}
        {problem && (
          <span className="hint err" role="alert">
            {withCode(problem)}
          </span>
        )}
        <div className="foot">
          <button type="button" className="btn sec" onClick={onCancel}>
            Cancelar
          </button>
          <Busy busy={busy} kind="dan" disabled={recent && !matches}>
            {recent ? 'Revogar agora' : 'Revogar'}
          </Busy>
        </div>
      </form>
    </Modal>
  );
}

function RenameDialog({
  rename,
  target,
  onCancel,
  onRenamed,
}: {
  readonly rename: (id: string, name: string) => Promise<ApiKeyItem>;
  readonly target: ApiKeyItem;
  readonly onCancel: () => void;
  readonly onRenamed: (key: ApiKeyItem) => void;
}) {
  const [name, setName] = useState(target.name ?? '');
  const { busy, problem, setProblem, run } = useSubmit(
    'Não conseguimos salvar o nome. Tente de novo.',
  );
  const fieldId = useId();
  const hintId = useId();

  function submit(event: FormEvent): void {
    event.preventDefault();
    const invalid = keyNameProblem(name, MAX_KEY_NAME_LENGTH);
    if (invalid) {
      setProblem(invalid);
      return;
    }
    void run(async () => onRenamed(await rename(target.id, name.trim())));
  }

  return (
    <Modal title="Renomear key" onClose={onCancel} wide>
      <form onSubmit={submit} noValidate>
        <div className="field">
          <label htmlFor={fieldId}>Nome</label>
          <input
            id={fieldId}
            className={problem ? 'inp e' : 'inp'}
            data-autofocus
            value={name}
            maxLength={MAX_KEY_NAME_LENGTH}
            autoComplete="off"
            aria-invalid={problem !== null || undefined}
            aria-describedby={hintId}
            onChange={(event) => {
              setName(event.target.value);
              setProblem(null);
            }}
          />
          {problem ? (
            <span id={hintId} className="hint err" role="alert">
              {withCode(problem)}
            </span>
          ) : (
            <span id={hintId} className="hint">
              A key continua a mesma; nada muda no seu app.
            </span>
          )}
        </div>
        <div className="foot">
          <button type="button" className="btn sec" onClick={onCancel}>
            Cancelar
          </button>
          <Busy busy={busy} kind="pri">
            Salvar
          </Busy>
        </div>
      </form>
    </Modal>
  );
}

function RotateDialog({
  rotate,
  target,
  now,
  onCancel,
  onRevokeInstead,
  onRotated,
}: {
  readonly rotate: (id: string) => Promise<CreatedKey>;
  readonly target: ApiKeyItem;
  readonly now: Date;
  readonly onCancel: () => void;
  readonly onRevokeInstead: () => void;
  readonly onRotated: (created: CreatedKey) => void;
}) {
  const { busy, problem, run } = useSubmit('Não conseguimos trocar a key. Tente de novo.');
  const until = new Date(now.getTime() + ROTATION_GRACE_HOURS * 60 * 60_000);

  function submit(event: FormEvent): void {
    event.preventDefault();
    void run(async () => onRotated(await rotate(target.id)));
  }

  return (
    <Modal title={`Trocar "${keyName(target)}"?`} onClose={onCancel} wide>
      <form onSubmit={submit} noValidate>
        <ul>
          <li>Criamos uma key nova agora e mostramos uma vez.</li>
          <li>
            A atual continua valendo por <b>{ROTATION_GRACE_HOURS} h</b>, até{' '}
            {dayMonth(until.toISOString(), now)} às {until.getHours()}h, para dar tempo de atualizar
            o secret e publicar.
          </li>
          <li>
            Vazou e precisa parar já? Use{' '}
            <button type="button" className="klink" onClick={onRevokeInstead}>
              Revogar agora
            </button>
            .
          </li>
        </ul>
        {problem && (
          <span className="hint err" role="alert">
            {withCode(problem)}
          </span>
        )}
        <div className="foot">
          <button type="button" className="btn sec" onClick={onCancel}>
            Cancelar
          </button>
          <Busy busy={busy} kind="pri">
            Criar key nova
          </Busy>
        </div>
      </form>
    </Modal>
  );
}
