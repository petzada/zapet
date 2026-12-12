// Instâncias de produção (F3-20, design/telas/instancias.html): quadros 01 (lista e a
// desconectada selecionada), 02 (primeira vez: com uma instância só, a conexão ocupa o painel),
// 04 (conta suspensa), 05 (carregando), 06 e 07 (configurações), 08 (excluídas recentemente) e as
// folhas S1 a S3. A franquia vem do servidor, e o preço do extra de `@zapet/pricing` (D-134); o
// extra só nasce depois do pagamento (D-86), que ainda não existe no painel: a tela mostra o valor
// e leva para Conta e faturas. Trocar de número (D-34) é desconectar e conectar outro na mesma
// instância, sem custo. A instância não muda de projeto (D-105).
import { DASHBOARD_QR_REFRESH_SECONDS } from '@zapet/contracts';
import { mascot } from '@zapet/ui';
import curioso from '@zapet/ui/mascote/curioso.webp';
import preocupado from '@zapet/ui/mascote/preocupado.webp';
import { type ReactNode, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router';
import { ALL_PROJECTS, ALL_PROJECTS_LABEL, Icon, type Project, paths, useShell } from '../shell';
import { useMenu } from '../shell/useMenu';
import {
  type ConnectLink,
  type DeletedInstance,
  hasProblem,
  type InstanciasApi,
  type PanelInstance,
  type PlanSummary,
} from './api';
import { Configuracoes } from './Configuracoes';
import { CopyButton } from './CopyButton';
import {
  CreateDialog,
  DisconnectDialog,
  LinkDialog,
  problemText,
  purgeDate,
  QuotaDialog,
  RemoveDialog,
  RenameDialog,
} from './dialogs';
import {
  allowance,
  countdown,
  day,
  freeSlots,
  hour,
  instancesCount,
  planLine,
  purgeIn,
  until,
  whenAt,
} from './format';

export interface ProducaoProps {
  readonly api: InstanciasApi;
  /** Quanto tempo o toast fica na tela. */
  readonly toastMs: number;
  /** Relógio da tela (testes). */
  readonly now?: () => Date;
  /** Segundos entre um QR e o próximo. Padrão: o do contrato. */
  readonly qrRefreshSeconds?: number;
}

type Tab = 'geral' | 'cfg';
type View = 'list' | 'deleted';

type DialogState =
  | { readonly kind: 'create' }
  | { readonly kind: 'quota' }
  | { readonly kind: 'rename'; readonly instance: PanelInstance }
  | { readonly kind: 'remove'; readonly instance: PanelInstance }
  | { readonly kind: 'disconnect'; readonly instance: PanelInstance }
  | { readonly kind: 'link'; readonly instance: PanelInstance };

interface Toast {
  readonly title: string;
  readonly text: string;
  readonly action?: { readonly label: string; readonly run: () => void };
}

interface Loaded {
  readonly summary: PlanSummary;
  readonly instances: readonly PanelInstance[];
  readonly deleted: readonly DeletedInstance[];
}

const byNewest = (a: { createdAt: string }, b: { createdAt: string }): number =>
  b.createdAt.localeCompare(a.createdAt);

const waiting = (instance: PanelInstance): boolean =>
  instance.status === 'created' || instance.status === 'connecting';

export function Producao({ api, toastMs, now: clock, qrRefreshSeconds }: ProducaoProps) {
  const now = useCallback(() => (clock ? clock() : new Date()), [clock]);
  const shell = useShell();
  const allProjects = shell.workspace.projects;
  const scope = useMemo<readonly Project[]>(
    () =>
      shell.projectId === ALL_PROJECTS
        ? allProjects
        : allProjects.filter((project) => project.id === shell.projectId),
    [allProjects, shell.projectId],
  );
  const scopeKey = scope.map((project) => project.id).join(',');

  const [data, setData] = useState<Loaded | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [view, setView] = useState<View>('list');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [deletedId, setDeletedId] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>('geral');
  const [projectFilter, setProjectFilter] = useState<string>(ALL_PROJECTS);
  const [onlyProblems, setOnlyProblems] = useState(false);
  const [dialog, setDialog] = useState<DialogState | null>(null);
  const [toast, setToast] = useState<Toast | null>(null);
  /** Instância que acabou de pedir "Reconectar": abre a conexão no painel dela. */
  const [reconnectId, setReconnectId] = useState<string | null>(null);

  // `attempt` entra para o "Tentar de novo" refazer a carga; `scopeKey` resume o `scope`.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `attempt` só dispara a nova tentativa.
  useEffect(() => {
    let current = true;
    setData(null);
    setFailed(null);
    setProjectFilter(ALL_PROJECTS);
    setView('list');
    const ids = new Set(scope.map((project) => project.id));
    Promise.all([
      api.summary(),
      Promise.all(scope.map((project) => api.list(project.id, 'live'))),
      api.deleted(),
    ]).then(
      ([summary, lists, deleted]) => {
        if (!current) return;
        setData({
          summary,
          instances: lists.flat().sort(byNewest),
          deleted: deleted.filter((item) => ids.has(item.projectId)),
        });
      },
      (error: unknown) => {
        if (current) {
          setFailed(
            problemText(error, 'Nada foi perdido: seus números continuam conectados como estavam.'),
          );
        }
      },
    );
    return () => {
      current = false;
    };
  }, [api, scopeKey, attempt]);

  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), toastMs);
    return () => clearTimeout(timer);
  }, [toast, toastMs]);

  const closeDialog = useCallback(() => setDialog(null), []);

  /** Troca a instância na lista (status novo, nome novo). */
  const replace = useCallback((instance: PanelInstance) => {
    setData(
      (loaded) =>
        loaded && {
          ...loaded,
          instances: loaded.instances.map((item) => (item.id === instance.id ? instance : item)),
        },
    );
  }, []);

  /** Releitura do plano depois de criar, excluir ou restaurar (a franquia mudou). */
  const refreshSummary = useCallback(() => {
    api.summary().then(
      (summary) => setData((loaded) => loaded && { ...loaded, summary }),
      () => undefined,
    );
  }, [api]);

  const summary = data?.summary ?? null;
  const suspended = summary?.tenantStatus === 'suspended';
  // Pausa do kill-switch (F6-05): o texto é de segurança, nunca de pagamento.
  const abuse = suspended && summary?.suspensionReason === 'abuse';
  const plan = summary?.plan ?? null;

  const projectName = (id: string): string =>
    allProjects.find((project) => project.id === id)?.name ?? 'Projeto';

  const single = data !== null && data.instances.length === 1 && view === 'list';

  const create = (
    <button
      type="button"
      className={single ? 'btn sec' : 'btn pri'}
      disabled={suspended}
      onClick={() => setDialog({ kind: summary?.next === 'included' ? 'create' : 'quota' })}
    >
      <Icon name="plus" />
      Nova instância
    </button>
  );

  const quota = summary && (
    <span className="quota">
      {plan ? (
        <>
          <i>
            <b
              style={{
                width: `${Math.min(100, Math.round((summary.liveInstances / Math.max(1, allowance(plan))) * 100))}%`,
              }}
            />
          </i>
          {`${summary.liveInstances} de ${allowance(plan)} · ${planLine(plan)}`}
        </>
      ) : (
        'Sem plano ainda'
      )}
    </span>
  );

  const selectedWaiting = data?.instances[0] && waiting(data.instances[0]);
  const head = (
    <div className="head">
      <div>
        <h2>Instâncias</h2>
        <p>
          {single && selectedWaiting && !suspended
            ? 'Falta só conectar o número. Depois disso, seu app já envia por esta instância.'
            : 'Cada instância é um número de WhatsApp ligado ao seu app.'}
        </p>
      </div>
      <div className="ha">
        {quota}
        {data !== null && create}
      </div>
    </div>
  );

  const banner =
    suspended &&
    (abuse ? (
      <div className="banner err" role="alert">
        <span className="bi">
          <Icon name="alert" />
        </span>
        <span className="bt">
          <b>Pausamos o envio por segurança.</b> Fale com o suporte. Mensagens, configurações e
          chaves estão guardadas.
        </span>
        <span className="ba">
          <Link className="btn dan sm" to={paths.ajuda}>
            Falar com o suporte
          </Link>
        </span>
      </div>
    ) : (
      <div className="banner err" role="alert">
        <span className="bi">
          <Icon name="alert" />
        </span>
        <span className="bt">
          <b>Seus números foram desligados por falta de pagamento.</b> Mensagens, configurações e
          chaves estão guardadas. Pague e escaneie o QR de novo para voltar.
        </span>
        <span className="ba">
          <Link className="btn dan sm" to={paths.conta}>
            Pagar a fatura
          </Link>
        </span>
      </div>
    ));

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

  if (!data || !summary) {
    return (
      <div className="instancias">
        {head}
        <Loading />
      </div>
    );
  }

  const { instances, deleted } = data;
  const visible = instances.filter(
    (instance) =>
      (projectFilter === ALL_PROJECTS || instance.projectId === projectFilter) &&
      (!onlyProblems || hasProblem(instance)),
  );
  const selected = visible.find((instance) => instance.id === selectedId) ?? visible[0] ?? null;

  function select(id: string): void {
    if (id !== selected?.id) setTab('geral');
    setSelectedId(id);
  }

  function created(instance: PanelInstance): void {
    setData((loaded) => loaded && { ...loaded, instances: [instance, ...loaded.instances] });
    setOnlyProblems(false);
    if (projectFilter !== ALL_PROJECTS) setProjectFilter(instance.projectId);
    setSelectedId(instance.id);
    setTab('geral');
    setDialog(null);
    setToast({ title: 'Instância criada', text: 'Agora conecte o número pelo QR.' });
    refreshSummary();
  }

  function renamed(instance: PanelInstance): void {
    replace(instance);
    setDialog(null);
  }

  function connected(instance: PanelInstance): void {
    replace(instance);
    setReconnectId(null);
    setToast({
      title: 'Número conectado',
      text: instance.phone
        ? `${instance.phone} já envia por esta instância.`
        : 'Seu app já envia por esta instância.',
    });
  }

  function disconnected(instance: PanelInstance): void {
    replace(instance);
    setDialog(null);
    setToast({
      title: 'Número desconectado',
      text: 'A vaga e as conversas continuam. Conecte este ou outro número quando quiser.',
    });
  }

  function restored(instance: PanelInstance): void {
    setData(
      (loaded) =>
        loaded && {
          ...loaded,
          instances: [instance, ...loaded.instances.filter((item) => item.id !== instance.id)].sort(
            byNewest,
          ),
          deleted: loaded.deleted.filter((item) => item.id !== instance.id),
        },
    );
    setView('list');
    setOnlyProblems(false);
    setProjectFilter(ALL_PROJECTS);
    setSelectedId(instance.id);
    setTab('geral');
    setToast({
      title: 'Instância restaurada',
      text: 'Conversas e configurações de volta. Falta reconectar o número.',
      action: {
        label: 'Reconectar',
        run: () => {
          setToast(null);
          setSelectedId(instance.id);
          setReconnectId(instance.id);
        },
      },
    });
    refreshSummary();
  }

  function removed(instance: PanelInstance): void {
    const at = now();
    const item: DeletedInstance = {
      id: instance.id,
      projectId: instance.projectId,
      name: instance.name,
      phone: instance.phone,
      deletedBy: null,
      deletedAt: at.toISOString(),
      purgeAt: purgeDate(at).toISOString(),
      conversations: 0,
    };
    setData(
      (loaded) =>
        loaded && {
          ...loaded,
          instances: loaded.instances.filter((other) => other.id !== instance.id),
          deleted: [item, ...loaded.deleted],
        },
    );
    setSelectedId(null);
    setTab('geral');
    setDialog(null);
    setToast({
      title: `"${instance.name}" excluída`,
      text: `Fica em Excluídas recentemente até ${day(item.purgeAt)}.`,
      action: {
        label: 'Desfazer',
        run: () => {
          setToast(null);
          api.restore(instance.id).then(restored, (error: unknown) =>
            setToast({
              title: 'Não conseguimos desfazer',
              text: problemText(error, 'A instância continua em Excluídas recentemente.'),
            }),
          );
        },
      },
    });
    refreshSummary();
  }

  const detail = (instance: PanelInstance) => (
    <Detail
      key={instance.id}
      api={api}
      instance={instance}
      projectName={projectName(instance.projectId)}
      suspended={suspended}
      abuse={abuse}
      tab={tab}
      onTab={setTab}
      now={now}
      qrRefreshSeconds={qrRefreshSeconds ?? DASHBOARD_QR_REFRESH_SECONDS}
      reconnect={reconnectId === instance.id}
      onReconnect={() => setReconnectId(instance.id)}
      onUpdate={replace}
      onConnected={connected}
      onRename={() => setDialog({ kind: 'rename', instance })}
      onRemove={() => setDialog({ kind: 'remove', instance })}
      onDisconnect={() => setDialog({ kind: 'disconnect', instance })}
      onLink={() => setDialog({ kind: 'link', instance })}
    />
  );

  let body: ReactNode;
  if (view === 'deleted') {
    body = (
      <Deleted
        api={api}
        items={deleted}
        selectedId={deletedId}
        summary={summary}
        projectName={projectName}
        now={now}
        onSelect={setDeletedId}
        onBack={() => setView('list')}
        onRestored={restored}
      />
    );
  } else if (instances.length === 0) {
    body = (
      <div className="empty fill">
        <img
          className="sm"
          src={curioso}
          alt=""
          width={mascot.curioso.width}
          height={mascot.curioso.height}
        />
        <h3>Nenhuma instância por aqui</h3>
        <p>
          {plan
            ? `Seu plano ${plan.name} tem ${freeSlots(Math.max(0, allowance(plan) - summary.liveInstances))}. Crie uma instância e conecte um número.`
            : 'Escolha um plano para conectar números de verdade. No modo teste, as instâncias seguem grátis.'}
        </p>
        <div className="acts">
          {plan ? (
            create
          ) : (
            <Link className="btn pri" to={paths.conta}>
              Ver o plano
            </Link>
          )}
        </div>
        {deleted.length > 0 && (
          <DeletedLink count={deleted.length} onOpen={() => setView('deleted')} />
        )}
      </div>
    );
  } else if (single) {
    // Quadro 02: com uma instância só, não há lista; a instância ocupa o painel.
    body = (
      <div className="card solo">
        <div className="solo-in">{detail(instances[0] as PanelInstance)}</div>
        {deleted.length > 0 && (
          <DeletedLink count={deleted.length} onOpen={() => setView('deleted')} />
        )}
      </div>
    );
  } else {
    body = (
      <div className="split">
        <section className="card listcard" aria-label="Instâncias de produção">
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
                  <p>Nenhuma desconectada ou aguardando QR.</p>
                </>
              ) : (
                <>
                  <h3>Nenhuma instância neste projeto</h3>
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
                        <RowSub
                          instance={instance}
                          suspended={suspended}
                          abuse={abuse}
                          now={now()}
                        />
                      </span>
                    </span>
                    <Status instance={instance} suspended={suspended} />
                  </button>
                </li>
              ))}
            </ul>
          )}
          <div className="more">
            {instancesCount(instances.length)}
            {' · '}
            <button type="button" className="lnk" onClick={() => setView('deleted')}>
              {`Excluídas recentemente (${deleted.length})`}
            </button>
          </div>
        </section>
        {selected && detail(selected)}
      </div>
    );
  }

  return (
    <div className="instancias">
      {banner}
      {head}
      {body}
      {dialog?.kind === 'create' && (
        <CreateDialog
          api={api}
          mode="live"
          projects={scope}
          defaultProjectId={
            projectFilter !== ALL_PROJECTS ? projectFilter : (scope[0]?.id ?? shell.projectId)
          }
          counts={{}}
          onCreated={created}
          onClose={closeDialog}
        />
      )}
      {dialog?.kind === 'quota' && <QuotaDialog summary={summary} onClose={closeDialog} />}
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
      {dialog?.kind === 'disconnect' && (
        <DisconnectDialog
          api={api}
          instance={dialog.instance}
          onDisconnected={disconnected}
          onClose={closeDialog}
        />
      )}
      {dialog?.kind === 'link' && (
        <LinkDialog
          api={api}
          instance={dialog.instance}
          onCreated={() => setReconnectId(null)}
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
              {toast.action && (
                <button type="button" className="btn sec sm" onClick={toast.action.run}>
                  {toast.action.label}
                </button>
              )}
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

function DeletedLink({ count, onOpen }: { readonly count: number; readonly onOpen: () => void }) {
  return (
    <div className="more">
      <button type="button" className="lnk" onClick={onOpen}>
        {`Excluídas recentemente (${count})`}
      </button>
    </div>
  );
}

interface StatusProps {
  readonly instance: PanelInstance;
  readonly suspended: boolean;
}

/** Estado da conexão de produção (quadro 01); na conta suspensa, todas "Desligada" (quadro 04). */
function Status({ instance, suspended }: StatusProps) {
  const [tone, text] = suspended
    ? ['s-idle', 'Desligada']
    : instance.status === 'connected'
      ? ['s-ok', 'Conectada']
      : instance.status === 'disconnected'
        ? ['s-off', 'Desconectada']
        : ['s-wait', 'Aguardando QR'];
  return (
    <span className={`status ${tone}`}>
      <span className="dot" />
      {text}
    </span>
  );
}

function RowSub({
  instance,
  suspended,
  abuse,
  now,
}: {
  readonly instance: PanelInstance;
  readonly suspended: boolean;
  readonly abuse: boolean;
  readonly now: Date;
}) {
  if (suspended)
    return <>{abuse ? 'Envio pausado por segurança' : 'Desligada por falta de pagamento'}</>;
  if (instance.status === 'connected' && instance.phone) {
    return <span className="mono">{instance.phone}</span>;
  }
  if (instance.status === 'disconnected') {
    return (
      <>{instance.downSince ? `Caiu ${whenAt(instance.downSince, now)}` : 'Sem número conectado'}</>
    );
  }
  return <>Aguardando conexão</>;
}

interface DetailProps {
  readonly api: InstanciasApi;
  readonly instance: PanelInstance;
  readonly projectName: string;
  readonly suspended: boolean;
  /** Suspensa pelo kill-switch (pausa de segurança), não por pagamento. */
  readonly abuse: boolean;
  readonly tab: Tab;
  readonly onTab: (tab: Tab) => void;
  readonly now: () => Date;
  readonly qrRefreshSeconds: number;
  /** A pessoa pediu "Reconectar": abre a conexão mesmo com a instância desconectada. */
  readonly reconnect: boolean;
  readonly onReconnect: () => void;
  readonly onUpdate: (instance: PanelInstance) => void;
  readonly onConnected: (instance: PanelInstance) => void;
  readonly onRename: () => void;
  readonly onRemove: () => void;
  readonly onDisconnect: () => void;
  readonly onLink: () => void;
}

function Detail(props: DetailProps) {
  const { instance, suspended, tab, onTab } = props;
  const tabsId = useId();
  const connecting = !suspended && (waiting(instance) || props.reconnect);
  const tabs: readonly { readonly id: Tab; readonly label: string }[] = [
    { id: 'geral', label: 'Visão geral' },
    { id: 'cfg', label: 'Configurações' },
  ];
  const showTabs = !connecting && !suspended;
  const sub = `Projeto ${props.projectName}`;

  return (
    <section className="card detail" aria-label={`Instância ${instance.name}`}>
      <div className="dt-h">
        <div>
          <h3>{instance.name}</h3>
          <p>
            {sub}
            {instance.phone && (
              <>
                {' · '}
                <span className="mono">{instance.phone}</span>
              </>
            )}
          </p>
        </div>
        <Status instance={instance} suspended={suspended} />
      </div>
      {showTabs && (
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
      )}
      <div
        id={`${tabsId}-panel`}
        {...(showTabs && { role: 'tabpanel', 'aria-labelledby': `${tabsId}-${tab}` })}
      >
        {showTabs && tab === 'cfg' ? (
          <Configuracoes
            api={props.api}
            instance={instance}
            onRename={props.onRename}
            onRemove={props.onRemove}
            onDisconnect={props.onDisconnect}
          />
        ) : (
          <>
            {suspended ? (
              <div className="notice">
                {props.abuse ? (
                  <span>
                    <b>Pausamos o envio por segurança.</b> Fale com o suporte. As conversas e os
                    contatos continuam aqui.
                  </span>
                ) : (
                  <span>
                    <b>Desligada por falta de pagamento.</b> Depois de pagar, esta instância volta a
                    mostrar o QR. As conversas e os contatos continuam aqui.
                  </span>
                )}
              </div>
            ) : connecting ? (
              <Connect
                api={props.api}
                instance={instance}
                now={props.now}
                refreshSeconds={props.qrRefreshSeconds}
                onUpdate={props.onUpdate}
                onConnected={props.onConnected}
                onLink={props.onLink}
              />
            ) : (
              instance.status === 'disconnected' && (
                <div className="notice off" role="alert">
                  <span>
                    <b>
                      {instance.downSince
                        ? `O WhatsApp encerrou a sessão deste número ${whenAt(instance.downSince, props.now())}.`
                        : 'Este número está desconectado.'}
                    </b>{' '}
                    Você pode reconectar este número ou conectar outro na mesma instância, sem
                    custo. Enquanto isso, envios para esta instância voltam com erro 409.
                  </span>
                  <div className="acts">
                    <button type="button" className="btn pri sm" onClick={props.onReconnect}>
                      Reconectar este número
                    </button>
                    <button type="button" className="btn sec sm" onClick={props.onReconnect}>
                      Conectar outro número
                    </button>
                  </div>
                </div>
              )
            )}
            <div className="idrow">
              ID para o código <code>{instance.id}</code>
              <CopyButton text={instance.id} />
              <span className="note">Renomear não muda o ID.</span>
            </div>
            {!suspended && <Actions {...props} connecting={connecting} />}
          </>
        )}
      </div>
    </section>
  );
}

function Actions(props: DetailProps & { readonly connecting: boolean }) {
  const { instance } = props;
  const [menuOpen, setMenuOpen] = useState(false);
  const moreRef = useRef<HTMLButtonElement | null>(null);
  const closeMenu = useCallback(() => setMenuOpen(false), []);
  const menu = useMenu(menuOpen, closeMenu, moreRef);
  const menuId = useId();
  const item = (label: string, icon: 'send' | 'x' | 'trash', run: () => void, danger = false) => (
    <button
      type="button"
      className={danger ? 'mi del' : 'mi'}
      role="menuitem"
      onClick={() => {
        setMenuOpen(false);
        run();
      }}
    >
      <Icon name={icon} />
      {label}
    </button>
  );

  return (
    <div className="dacts">
      <button type="button" className="btn sec sm" onClick={props.onRename}>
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
            {instance.status !== 'connected' &&
              item('Mandar link de conexão', 'send', props.onLink)}
            {instance.status !== 'created' && item('Desconectar número', 'x', props.onDisconnect)}
            {item('Excluir instância', 'trash', props.onRemove, true)}
          </div>
        )}
      </div>
    </div>
  );
}

interface ConnectProps {
  readonly api: InstanciasApi;
  readonly instance: PanelInstance;
  readonly now: () => Date;
  readonly refreshSeconds: number;
  readonly onUpdate: (instance: PanelInstance) => void;
  readonly onConnected: (instance: PanelInstance) => void;
  readonly onLink: () => void;
}

type QrState =
  | { readonly kind: 'loading' }
  | { readonly kind: 'qr'; readonly image: string | null }
  | { readonly kind: 'error'; readonly text: string };

/**
 * A conexão no painel (quadro 02 e folha S1): QR renovado sozinho, o passo a passo e o atalho do
 * link de conexão. Com um link ainda valendo, a instância espera o cliente; o QR fica atrás de
 * "Mostrar QR aqui".
 */
function Connect({
  api,
  instance,
  now,
  refreshSeconds,
  onUpdate,
  onConnected,
  onLink,
}: ConnectProps) {
  const [link, setLink] = useState<ConnectLink | null | undefined>(undefined);
  const [showQr, setShowQr] = useState(false);
  const [qr, setQr] = useState<QrState>({ kind: 'loading' });
  const [left, setLeft] = useState(refreshSeconds);
  const [attempt, setAttempt] = useState(0);
  const instanceId = instance.id;
  const onUpdateRef = useRef(onUpdate);
  const onConnectedRef = useRef(onConnected);
  onUpdateRef.current = onUpdate;
  onConnectedRef.current = onConnected;

  // O link mais recente decide se a instância espera o cliente ou mostra o QR aqui.
  useEffect(() => {
    let current = true;
    api.latestLink(instanceId).then(
      (latest) => {
        if (!current) return;
        const pending =
          latest && latest.status === 'pending' && new Date(latest.expiresAt) > now()
            ? latest
            : null;
        setLink(pending);
        setShowQr(pending === null);
      },
      () => {
        if (!current) return;
        setLink(null);
        setShowQr(true);
      },
    );
    return () => {
      current = false;
    };
  }, [api, instanceId, now]);

  // QR: abre a conexão, depois pede um novo a cada `refreshSeconds`. Cada leitura traz o estado:
  // conectou, a tela avisa e volta para a visão geral.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `attempt` só dispara a nova tentativa.
  useEffect(() => {
    if (link === undefined) return;
    let current = true;
    let first = true;
    let remaining = refreshSeconds;
    let tick: ReturnType<typeof setInterval> | undefined;
    const read = async (): Promise<void> => {
      try {
        const view = showQr && first ? await api.connect(instanceId) : await api.qr(instanceId);
        first = false;
        if (!current) return;
        if (view.instance.status === 'connected') {
          onConnectedRef.current(view.instance);
          return;
        }
        onUpdateRef.current(view.instance);
        if (showQr) setQr({ kind: 'qr', image: view.qrCode });
        remaining = refreshSeconds;
        setLeft(refreshSeconds);
      } catch (error) {
        if (current) {
          setQr({
            kind: 'error',
            text: problemText(error, 'Tente de novo em alguns segundos.'),
          });
          if (tick) clearInterval(tick);
        }
      }
    };
    setQr({ kind: 'loading' });
    void read();
    tick = setInterval(() => {
      remaining -= 1;
      if (remaining <= 0) {
        remaining = refreshSeconds;
        void read();
      }
      setLeft(remaining);
    }, 1000);
    return () => {
      current = false;
      if (tick) clearInterval(tick);
    };
  }, [api, instanceId, link, showQr, refreshSeconds, attempt]);

  if (link === undefined) {
    return (
      <div className="conn" aria-busy="true">
        <div className="qrbox skel">
          <div className="shimmer" />
        </div>
      </div>
    );
  }

  if (link && !showQr) {
    return (
      <div className="waitlink">
        <p>{`Link enviado ${whenAt(link.createdAt, now())} · vale até ${until(link.expiresAt, now())}`}</p>
        <div className="acts">
          <span className="status s-idle">
            <span className="dot" />
            {link.openedAt
              ? `Link aberto ${whenAt(link.openedAt, now())}`
              : 'Link ainda não aberto'}
          </span>
          <button type="button" className="btn sec sm" onClick={onLink}>
            Gerar outro link
          </button>
          <button type="button" className="btn gho sm" onClick={() => setShowQr(true)}>
            Mostrar QR aqui
          </button>
        </div>
      </div>
    );
  }

  const pct = Math.round((left / refreshSeconds) * 100);
  return (
    <div className="conn">
      <div className="qrcard">
        {qr.kind === 'error' ? (
          <div className="qrbox exp" role="alert">
            <div className="over">
              <b>Não conseguimos mostrar o QR</b>
              <span>{qr.text}</span>
              <button
                type="button"
                className="btn sec sm"
                onClick={() => setAttempt((count) => count + 1)}
              >
                Tentar de novo
              </button>
            </div>
          </div>
        ) : qr.kind === 'loading' || qr.image === null ? (
          <div className="qrbox skel" role="status" aria-busy="true" aria-label="Gerando o QR">
            <div className="shimmer" />
          </div>
        ) : (
          <div className="qrbox">
            <img src={qr.image} alt="QR para conectar o WhatsApp" />
          </div>
        )}
        {qr.kind === 'qr' && (
          <span className="timer">
            <i>
              <b style={{ width: `${pct}%` }} />
            </i>
            {`novo código em ${countdown(left)}`}
          </span>
        )}
      </div>
      <div>
        <ol className="howto">
          <li>
            <span>
              Abra o <b>WhatsApp</b> no celular do número
            </span>
          </li>
          <li>
            <span>
              Toque em <b>⋮ › Aparelhos conectados › Conectar aparelho</b>
            </span>
          </li>
          <li>
            <span>Aponte a câmera para o código ao lado</span>
          </li>
        </ol>
        <p className="alt">
          O celular é de outra pessoa?{' '}
          <button type="button" className="lnk" onClick={onLink}>
            Mande um link de conexão
          </button>
          .
        </p>
      </div>
    </div>
  );
}

interface DeletedProps {
  readonly api: InstanciasApi;
  readonly items: readonly DeletedInstance[];
  readonly selectedId: string | null;
  readonly summary: PlanSummary;
  readonly projectName: (id: string) => string;
  readonly now: () => Date;
  readonly onSelect: (id: string) => void;
  readonly onBack: () => void;
  readonly onRestored: (instance: PanelInstance) => void;
}

/** Quadro 08: excluídas recentemente, com o prazo de cada uma e o que volta ao restaurar. */
function Deleted(props: DeletedProps) {
  const { items, summary, now } = props;
  const selected = items.find((item) => item.id === props.selectedId) ?? items[0] ?? null;
  const back = (
    <button type="button" className="back" onClick={props.onBack}>
      <Icon name="arrow" />
      Instâncias
    </button>
  );

  if (items.length === 0) {
    return (
      <div className="card deleted-empty">
        {back}
        <div className="empty flat">
          <h3>Nada excluído nos últimos 7 dias</h3>
          <p>Instâncias excluídas ficam aqui por 7 dias antes de sumir de vez.</p>
          <div className="acts">
            <button type="button" className="btn sec sm" onClick={props.onBack}>
              Voltar para Instâncias
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="split">
      <section className="card listcard" aria-label="Excluídas recentemente">
        {back}
        <div className="card-h">
          <h3>Excluídas recentemente</h3>
          <small>{items.length}</small>
        </div>
        <ul className="rows">
          {items.map((item) => {
            const left = purgeIn(item.purgeAt, now());
            return (
              <li key={item.id}>
                <button
                  type="button"
                  className={item.id === selected?.id ? 'drow s' : 'drow'}
                  aria-current={item.id === selected?.id ? 'true' : undefined}
                  onClick={() => props.onSelect(item.id)}
                >
                  <span className="who-inst">
                    <span className="nm" title={item.name}>
                      {item.name}
                    </span>
                    <span className="sub">
                      {[
                        item.phone,
                        props.projectName(item.projectId),
                        `excluída${item.deletedBy ? ` por ${item.deletedBy}` : ''} em ${day(item.deletedAt)}`,
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </span>
                  </span>
                  <span className={left.last ? 'left last' : 'left'}>{left.text}</span>
                </button>
              </li>
            );
          })}
        </ul>
        <div className="more">
          Ficam aqui por 7 dias. Depois, conversas e configurações são apagadas de vez.
        </div>
      </section>
      {selected && (
        <DeletedDetail
          key={selected.id}
          api={props.api}
          item={selected}
          summary={summary}
          projectName={props.projectName(selected.projectId)}
          onRestored={props.onRestored}
        />
      )}
    </div>
  );
}

interface DeletedDetailProps {
  readonly api: InstanciasApi;
  readonly item: DeletedInstance;
  readonly summary: PlanSummary;
  readonly projectName: string;
  readonly onRestored: (instance: PanelInstance) => void;
}

function DeletedDetail({ api, item, summary, projectName, onRestored }: DeletedDetailProps) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const plan = summary.plan;
  const free = plan ? Math.max(0, allowance(plan) - summary.liveInstances) : 0;
  const suspended = summary.tenantStatus === 'suspended';
  const canRestore = !suspended && summary.next === 'included';

  async function restore(): Promise<void> {
    if (busy || !canRestore) return;
    setBusy(true);
    setProblem(null);
    try {
      onRestored(await api.restore(item.id));
    } catch (error) {
      setProblem(problemText(error, 'Não conseguimos restaurar. A instância continua aqui.'));
      setBusy(false);
    }
  }

  const note = suspended
    ? summary.suspensionReason === 'abuse'
      ? 'Restaurar volta quando o suporte liberar a conta.'
      : 'Restaurar volta depois que o pagamento cair.'
    : canRestore
      ? `Usa 1 das suas ${freeSlots(free)}.`
      : 'Sem vaga livre: vira extra, pago antes de restaurar. Veja o plano em Conta e faturas.';

  return (
    <section className="card detail" aria-label={`Instância excluída ${item.name}`}>
      <div className="dt-h">
        <div>
          <h3>{item.name}</h3>
          <p>
            {projectName}
            {item.phone && (
              <>
                {' · '}
                <span className="mono">{item.phone}</span>
              </>
            )}
            {` · excluída em ${day(item.deletedAt)}`}
          </p>
        </div>
        <span className="status s-idle">
          <span className="dot" />
          Excluída
        </span>
      </div>
      <div className="facts">
        <div>
          <span>Apaga de vez</span>
          <b>{`${day(item.purgeAt)}, ${hour(item.purgeAt)}`}</b>
        </div>
        <div>
          <span>Conversas guardadas</span>
          <b>{item.conversations.toLocaleString('pt-BR')}</b>
        </div>
        <div>
          <span>ID</span>
          <b className="mono">{item.id}</b>
        </div>
      </div>
      <div className="cfg">
        <div className="g">
          <h4>Ao restaurar</h4>
          <ul className="checks">
            <li>
              <Icon name="check" />
              Volta com o mesmo ID, as conversas e as configurações
            </li>
            <li>
              <Icon name="check" />
              {canRestore
                ? 'Usa 1 vaga do plano'
                : `Usa 1 vaga do plano (você tem ${free} ${free === 1 ? 'livre' : 'livres'})`}
            </li>
            <li className="muted">
              <Icon name="alert" />O número volta desconectado: é só reconectar pelo QR
            </li>
          </ul>
        </div>
      </div>
      {problem && (
        <p className="limit" role="alert">
          {problem}
        </p>
      )}
      <div className="dacts">
        <span className="note">{note}</span>
        {canRestore ? (
          <button
            type="button"
            className={`btn pri sm${busy ? ' l' : ''}`}
            aria-busy={busy || undefined}
            onClick={() => void restore()}
          >
            {busy && <span className="sp" />}
            Restaurar
          </button>
        ) : suspended ? (
          <button type="button" className="btn pri sm d" disabled>
            Restaurar
          </button>
        ) : (
          <Link className="btn pri sm" to={paths.conta}>
            Ver o plano
          </Link>
        )}
      </div>
    </section>
  );
}

/** Quadro 05: esqueletos no formato final. */
function Loading() {
  const rows = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'];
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
