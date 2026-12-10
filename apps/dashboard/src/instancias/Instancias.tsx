// Instâncias (design/telas/instancias.html), no modo teste (F2-24): quadro 03 (lista e
// instância selecionada), 05 (carregando), 06 (configurações) e as folhas S1 a S3 no que vale
// para a instância de teste: criar, renomear, configurações e excluir. A instância não muda de
// projeto (D-105). As de produção (QR, franquia, excluídas recentemente) chegam na fase F3.
import { mascot } from '@zapet/ui';
import curioso from '@zapet/ui/mascote/curioso.webp';
import preocupado from '@zapet/ui/mascote/preocupado.webp';
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router';
import { ALL_PROJECTS, ALL_PROJECTS_LABEL, Icon, type Project, paths, useShell } from '../shell';
import { useMenu } from '../shell/useMenu';
import { hasProblem, type InstanciasApi, TEST_INSTANCE_LIMIT, type TestInstance } from './api';
import { Configuracoes } from './Configuracoes';
import { CopyButton } from './CopyButton';
import { CreateDialog, problemText, RemoveDialog, RenameDialog } from './dialogs';

/** Quanto tempo o toast fica na tela. */
export const TOAST_MS = 6000;

export interface InstanciasProps {
  readonly api: InstanciasApi;
  readonly toastMs?: number;
}

type Tab = 'geral' | 'cfg';

type DialogState =
  | { readonly kind: 'create' }
  | { readonly kind: 'rename'; readonly instance: TestInstance }
  | { readonly kind: 'remove'; readonly instance: TestInstance };

interface Toast {
  readonly title: string;
  readonly text: string;
}

const byNewest = (a: TestInstance, b: TestInstance): number =>
  b.createdAt.localeCompare(a.createdAt);

export function Instancias({ api, toastMs }: InstanciasProps) {
  const shell = useShell();
  const allProjects = shell.workspace.projects;
  /** Projetos em vista: o escolhido na casca, ou todos. */
  const scope = useMemo<readonly Project[]>(
    () =>
      shell.projectId === ALL_PROJECTS
        ? allProjects
        : allProjects.filter((project) => project.id === shell.projectId),
    [allProjects, shell.projectId],
  );
  const scopeKey = scope.map((project) => project.id).join(',');

  const [instances, setInstances] = useState<readonly TestInstance[] | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>('geral');
  const [projectFilter, setProjectFilter] = useState<string>(ALL_PROJECTS);
  const [onlyProblems, setOnlyProblems] = useState(false);
  const [dialog, setDialog] = useState<DialogState | null>(null);
  const [toast, setToast] = useState<Toast | null>(null);
  const isTest = shell.mode === 'test';

  // `attempt` entra para o "Tentar de novo" refazer a carga; `scopeKey` resume o `scope`.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `attempt` só dispara a nova tentativa.
  useEffect(() => {
    if (!isTest) return;
    let current = true;
    setInstances(null);
    setFailed(null);
    setProjectFilter(ALL_PROJECTS);
    Promise.all(scope.map((project) => api.list(project.id))).then(
      (lists) => {
        if (current) setInstances(lists.flat().sort(byNewest));
      },
      (error: unknown) => {
        if (current) {
          setFailed(
            problemText(
              error,
              'Nada foi perdido: suas instâncias de teste continuam como estavam.',
            ),
          );
        }
      },
    );
    return () => {
      current = false;
    };
  }, [api, isTest, scopeKey, attempt]);

  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), toastMs ?? TOAST_MS);
    return () => clearTimeout(timer);
  }, [toast, toastMs]);

  const closeDialog = useCallback(() => setDialog(null), []);

  if (!isTest) {
    return (
      <div className="instancias">
        <div className="head">
          <div>
            <h2>Instâncias</h2>
            <p>Cada instância é um número de WhatsApp ligado ao seu app.</p>
          </div>
        </div>
        <div className="empty fill">
          <h3>As instâncias de produção ainda não aparecem aqui</h3>
          <p>
            Por enquanto esta tela mostra as instâncias de teste. Troque para Teste na barra lateral
            para ver as suas.
          </p>
        </div>
      </div>
    );
  }

  const projectName = (id: string): string =>
    allProjects.find((project) => project.id === id)?.name ?? 'Projeto';
  const create = (
    <button type="button" className="btn pri" onClick={() => setDialog({ kind: 'create' })}>
      <Icon name="plus" />
      Criar instância de teste
    </button>
  );
  const head = (
    <div className="head">
      <div>
        <h2>Instâncias</h2>
        <p>Instâncias de teste conectam na hora e não usam número de verdade.</p>
      </div>
      <div className="ha">
        <span className="quota">{`Grátis no modo teste · até ${TEST_INSTANCE_LIMIT} por projeto`}</span>
        {instances !== null && create}
      </div>
    </div>
  );

  if (failed !== null) {
    return (
      <div className="instancias">
        {head}
        <div className="card panel-err" role="alert">
          <img
            src={preocupado}
            alt=""
            width={mascot.preocupado.width}
            height={mascot.preocupado.height}
          />
          <h3>Não conseguimos carregar suas instâncias</h3>
          <p>{failed}</p>
          <button
            type="button"
            className="btn sec sm"
            onClick={() => setAttempt((count) => count + 1)}
          >
            Tentar de novo
          </button>
        </div>
      </div>
    );
  }

  if (!instances) {
    return (
      <div className="instancias">
        {head}
        <Loading />
      </div>
    );
  }

  const visible = instances.filter(
    (instance) =>
      (projectFilter === ALL_PROJECTS || instance.projectId === projectFilter) &&
      (!onlyProblems || hasProblem(instance)),
  );
  const selected = visible.find((instance) => instance.id === selectedId) ?? visible[0] ?? null;
  const counts: Record<string, number> = {};
  for (const instance of instances) {
    counts[instance.projectId] = (counts[instance.projectId] ?? 0) + 1;
  }

  function select(id: string): void {
    if (id !== selected?.id) setTab('geral');
    setSelectedId(id);
  }

  function created(instance: TestInstance): void {
    setInstances((list) => [instance, ...(list ?? [])]);
    setOnlyProblems(false);
    if (projectFilter !== ALL_PROJECTS) setProjectFilter(instance.projectId);
    setSelectedId(instance.id);
    setTab('geral');
    setDialog(null);
    setToast({
      title: 'Instância de teste criada',
      text: 'Ela já nasce conectada. Use o ID dela no seu código.',
    });
  }

  function renamed(instance: TestInstance): void {
    setInstances((list) => (list ?? []).map((item) => (item.id === instance.id ? instance : item)));
    setDialog(null);
  }

  function removed(instance: TestInstance): void {
    setInstances((list) => (list ?? []).filter((item) => item.id !== instance.id));
    setSelectedId(null);
    setTab('geral');
    setDialog(null);
    setToast({
      title: `"${instance.name}" excluída`,
      text: 'Instância de teste: sumiu na hora.',
    });
  }

  return (
    <div className="instancias">
      {head}
      {instances.length === 0 ? (
        <div className="empty fill">
          <img
            className="sm"
            src={curioso}
            alt=""
            width={mascot.curioso.width}
            height={mascot.curioso.height}
          />
          <h3>Nenhuma instância de teste por aqui</h3>
          <p>
            Crie uma para testar seu app: ela conecta na hora, é grátis e não precisa de celular.
          </p>
          <div className="acts">{create}</div>
        </div>
      ) : (
        <div className="split">
          <section className="card listcard" aria-label="Instâncias de teste">
            <div className="filters">
              {scope.length > 1 && (
                <select
                  className="inp sel"
                  aria-label="Filtrar por projeto"
                  value={projectFilter}
                  onChange={(event) => setProjectFilter(event.target.value)}
                >
                  <option value={ALL_PROJECTS}>{ALL_PROJECTS_LABEL}</option>
                  {scope.map((project) => (
                    <option key={project.id} value={project.id}>
                      {project.name}
                    </option>
                  ))}
                </select>
              )}
              <button
                type="button"
                role="switch"
                aria-checked={onlyProblems}
                className={onlyProblems ? 'sw on' : 'sw'}
                onClick={() => setOnlyProblems((on) => !on)}
              >
                Só com problema
                <i />
              </button>
            </div>
            {visible.length === 0 ? (
              <div className="empty flat">
                {onlyProblems ? (
                  <>
                    <h3>Todas as instâncias estão no ar</h3>
                    <p>Nenhuma instância de teste desconectada.</p>
                  </>
                ) : (
                  <>
                    <h3>Nenhuma instância de teste neste projeto</h3>
                    <p>As instâncias dos outros projetos continuam na lista.</p>
                  </>
                )}
                <div className="acts">
                  <button
                    type="button"
                    className="btn sec sm"
                    onClick={() => {
                      setOnlyProblems(false);
                      setProjectFilter(ALL_PROJECTS);
                    }}
                  >
                    Mostrar todas
                  </button>
                </div>
              </div>
            ) : (
              <ul className="rows">
                {visible.map((instance) => (
                  <li key={instance.id}>
                    <button
                      type="button"
                      className={instance.id === selected?.id ? 'inst s' : 'inst'}
                      aria-current={instance.id === selected?.id ? 'true' : undefined}
                      onClick={() => select(instance.id)}
                    >
                      <span className="who-inst">
                        <span className="nm" title={instance.name}>
                          {instance.name}
                        </span>
                        <span className="sub">
                          <span className="ptag">{projectName(instance.projectId)}</span>
                          {instance.phone ? (
                            <span className="mono">{instance.phone}</span>
                          ) : (
                            'Sem número conectado'
                          )}
                        </span>
                      </span>
                      <Status instance={instance} />
                    </button>
                  </li>
                ))}
              </ul>
            )}
            <div className="more">
              {instances.length === 1
                ? '1 instância de teste'
                : `${instances.length} instâncias de teste`}
            </div>
          </section>
          {selected && (
            <Detail
              key={selected.id}
              api={api}
              instance={selected}
              projectName={projectName(selected.projectId)}
              tab={tab}
              onTab={setTab}
              onRename={() => setDialog({ kind: 'rename', instance: selected })}
              onRemove={() => setDialog({ kind: 'remove', instance: selected })}
            />
          )}
        </div>
      )}
      {dialog?.kind === 'create' && (
        <CreateDialog
          api={api}
          projects={scope}
          defaultProjectId={
            projectFilter !== ALL_PROJECTS ? projectFilter : (scope[0]?.id ?? shell.projectId)
          }
          counts={counts}
          onCreated={created}
          onClose={closeDialog}
        />
      )}
      {dialog?.kind === 'rename' && (
        <RenameDialog
          api={api}
          instance={dialog.instance}
          onRenamed={renamed}
          onClose={closeDialog}
        />
      )}
      {dialog?.kind === 'remove' && (
        <RemoveDialog
          api={api}
          instance={dialog.instance}
          onRemoved={removed}
          onClose={closeDialog}
        />
      )}
      {toast && (
        <div className="toasts">
          <div className="toast" role="status">
            <span className="tic ok">
              <Icon name="check" />
            </span>
            <div className="tb">
              <b>{toast.title}</b>
              <span>{toast.text}</span>
            </div>
            <div className="ta">
              <button
                type="button"
                className="btn gho sm icon"
                aria-label="Fechar aviso"
                onClick={() => setToast(null)}
              >
                <Icon name="x" />
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

/** A de teste conectada é "Simulada" (quadro 03); fora disso, diz o estado da conexão. */
function Status({ instance }: { readonly instance: TestInstance }) {
  if (instance.status === 'connected') {
    return (
      <span className="status s-test">
        <span className="dot" />
        Simulada
      </span>
    );
  }
  if (instance.status === 'disconnected') {
    return (
      <span className="status s-off">
        <span className="dot" />
        Desconectada
      </span>
    );
  }
  return (
    <span className="status s-wait">
      <span className="dot" />
      Conectando
    </span>
  );
}

interface DetailProps {
  readonly api: InstanciasApi;
  readonly instance: TestInstance;
  readonly projectName: string;
  readonly tab: Tab;
  readonly onTab: (tab: Tab) => void;
  readonly onRename: () => void;
  readonly onRemove: () => void;
}

function Detail({ api, instance, projectName, tab, onTab, onRename, onRemove }: DetailProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const moreRef = useRef<HTMLButtonElement | null>(null);
  const closeMenu = useCallback(() => setMenuOpen(false), []);
  const menu = useMenu(menuOpen, closeMenu, moreRef);
  const menuId = useId();
  const tabsId = useId();
  const tabs: readonly { readonly id: Tab; readonly label: string }[] = [
    { id: 'geral', label: 'Visão geral' },
    { id: 'cfg', label: 'Configurações' },
  ];

  return (
    <section className="card detail" aria-label={`Instância ${instance.name}`}>
      <div className="dt-h">
        <div>
          <h3>{instance.name}</h3>
          <p>{`Projeto ${projectName} · número simulado`}</p>
        </div>
        <Status instance={instance} />
      </div>
      <div className="tabs" role="tablist" aria-label="Seções da instância">
        {tabs.map((item) => (
          <button
            key={item.id}
            type="button"
            role="tab"
            id={`${tabsId}-${item.id}`}
            aria-selected={tab === item.id}
            aria-controls={`${tabsId}-panel`}
            className={tab === item.id ? 's' : undefined}
            onClick={() => onTab(item.id)}
          >
            {item.label}
          </button>
        ))}
      </div>
      <div role="tabpanel" id={`${tabsId}-panel`} aria-labelledby={`${tabsId}-${tab}`}>
        {tab === 'cfg' ? (
          <Configuracoes api={api} instance={instance} onRename={onRename} onRemove={onRemove} />
        ) : (
          <>
            <div className="quick">
              <Link className="btn sec sm" to={paths.playground}>
                <Icon name="play" />
                Abrir no playground
              </Link>
            </div>
            <div className="idrow">
              ID para o código <code>{instance.id}</code>
              <CopyButton text={instance.id} />
              <span className="note">Renomear não muda o ID.</span>
            </div>
            <div className="dacts">
              <button type="button" className="btn sec sm" onClick={onRename}>
                Renomear
              </button>
              <div className="morebox">
                <button
                  ref={moreRef}
                  type="button"
                  className="btn gho sm icon"
                  aria-label="Mais ações"
                  aria-haspopup="menu"
                  aria-expanded={menuOpen}
                  aria-controls={menuOpen ? menuId : undefined}
                  onClick={() => setMenuOpen((open) => !open)}
                >
                  <Icon name="more" />
                </button>
                {menuOpen && (
                  <div
                    ref={menu.menuRef}
                    id={menuId}
                    className="menu"
                    role="menu"
                    aria-label="Mais ações"
                    onKeyDown={menu.onKeyDown}
                  >
                    <button
                      type="button"
                      className="mi del"
                      role="menuitem"
                      onClick={() => {
                        setMenuOpen(false);
                        onRemove();
                      }}
                    >
                      <Icon name="trash" />
                      Excluir instância
                    </button>
                  </div>
                )}
              </div>
            </div>
          </>
        )}
      </div>
    </section>
  );
}

/** Quadro 05: esqueletos no formato final. */
function Loading() {
  const rows = ['a', 'b', 'c', 'd', 'e'];
  return (
    <div className="split">
      <section className="card" aria-busy="true" aria-label="Carregando as instâncias">
        <div className="sk filter" />
        {rows.map((row) => (
          <div key={row} className="sk row" />
        ))}
      </section>
      <div className="card" aria-busy="true">
        <div className="sk title" />
        <div className="sk sub" />
        <div className="sk block" />
        <div className="sk foot" />
      </div>
    </div>
  );
}
