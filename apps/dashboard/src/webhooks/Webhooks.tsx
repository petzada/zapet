// Webhooks (design/telas/webhooks.html, quadros 01 a 05 e folhas S1 a S3): o endpoint do
// projeto no modo escolhido (D-24), o log de entregas com o detalhe da selecionada, reenviar,
// evento de teste, o backlog do endpoint pausado (D-93.9) e o inspetor ao vivo (D-27).
//
// O segredo do webhook aparece uma vez, ao criar e ao trocar: vive só no estado desta tela até
// "Já copiei". Nunca vai para storage nem para log.

import type { WebhookEventType } from '@zapet/contracts';
import { mascot } from '@zapet/ui';
import curioso from '@zapet/ui/mascote/curioso.webp';
import preocupado from '@zapet/ui/mascote/preocupado.webp';
import { type FormEvent, useCallback, useEffect, useId, useRef, useState } from 'react';
import { Link } from 'react-router';
import { ALL_PROJECTS, Icon, paths, useShell } from '../shell';
import { useMenu } from '../shell/useMenu';
import type {
  Backlog,
  BacklogAction,
  Delivery,
  DeliveryDetail,
  Endpoint,
  LiveEvent,
  WebhooksApi,
} from './api';
import { DeliveryDetailCard, type DetailTab } from './DeliveryDetail';
import { DeliveryList } from './DeliveryList';
import {
  EditUrlDialog,
  PauseDialog,
  ReactivateDialog,
  RemoveDialog,
  RotateSecretDialog,
  TestEventDialog,
} from './dialogs';
import {
  ago,
  dayAndHour,
  isFailure,
  isLovableUrl,
  LOVABLE_PROBLEM,
  LOVABLE_PROMPT,
  percent,
  urlProblem,
} from './format';
import { Inspector } from './Inspector';
import { copyLabel, problemText, SecretReveal, useCopy, withCode } from './parts';

/** De quanto em quanto tempo a lista confere se chegaram entregas novas. */
export const REFRESH_MS = 10_000;
/**
 * Releituras depois de um evento ao vivo: o evento chega antes de a fila entregar no app, e é
 * a resposta do app que vira linha no log.
 */
export const LIVE_FOLLOW_UPS_MS = [1000, 4000] as const;
/** Quanto tempo o aviso de uma ação fica na tela. */
export const NOTICE_MS = 8000;
/** Teto de eventos que o inspetor guarda na aba. */
export const LIVE_EVENTS_MAX = 200;

const CLOCK_TICK_MS = 30_000;
const LISTEN_COMMAND = 'npx zapet listen --forward localhost:3000/api/webhook';
const URL_PLACEHOLDER = 'https://<seu-projeto>.supabase.co/functions/v1/zapet-webhook';

export interface WebhooksProps {
  readonly api: WebhooksApi;
  /** Relógio injetável, para os testes. */
  readonly now?: () => Date;
  /** Intervalo da conferência de entregas novas; `0` desliga. */
  readonly refreshMs?: number;
  readonly liveFollowUpsMs?: readonly number[];
}

type Dialog = 'test' | 'edit' | 'rotate' | 'pause' | 'remove' | 'reactivate';

interface Notice {
  readonly tone: 'ok' | 'err';
  readonly text: string;
}

interface Secret {
  readonly value: string;
  readonly rotated: boolean;
}

/** A entrega que abre no detalhe ao carregar: a falha mais recente ou, sem falha, a 1ª linha. */
function pickDefault(rows: readonly Delivery[]): string | null {
  return (rows.find(isFailure) ?? rows[0])?.id ?? null;
}

const defaultTab = (delivery: Delivery): DetailTab => (isFailure(delivery) ? 'resp' : 'payload');

const plural = (count: number, one: string, many: string): string =>
  count === 1 ? `1 ${one}` : `${count} ${many}`;

export function Webhooks({
  api,
  now = () => new Date(),
  refreshMs = REFRESH_MS,
  liveFollowUpsMs = LIVE_FOLLOW_UPS_MS,
}: WebhooksProps) {
  const shell = useShell();
  const mode = shell.mode;
  const projectId =
    shell.projectId === ALL_PROJECTS
      ? (shell.workspace.projects[0]?.id ?? shell.projectId)
      : shell.projectId;
  const projectName = shell.workspace.projects.find((project) => project.id === projectId)?.name;
  const suspended = shell.me.account?.tenant_status === 'suspended';

  // `undefined`: carregando. `null`: o projeto ainda não tem endpoint neste modo.
  const [endpoint, setEndpoint] = useState<Endpoint | null | undefined>(undefined);
  const [loadFailed, setLoadFailed] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [rows, setRows] = useState<readonly Delivery[]>([]);
  const [held, setHeld] = useState<readonly Delivery[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [failuresOnly, setFailuresOnly] = useState(false);
  const [listBusy, setListBusy] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<DeliveryDetail | null>(null);
  const [detailFailed, setDetailFailed] = useState(false);
  const [detailAttempt, setDetailAttempt] = useState(0);
  const [tab, setTab] = useState<DetailTab>('resp');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [backlog, setBacklog] = useState<Backlog | null>(null);
  const [secret, setSecret] = useState<Secret | null>(null);
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [inspecting, setInspecting] = useState(false);
  const [liveEvents, setLiveEvents] = useState<readonly LiveEvent[]>([]);
  const [liveSelected, setLiveSelected] = useState<string | null>(null);
  const [simulating, setSimulating] = useState(false);
  const [firstUrl, setFirstUrl] = useState('');
  const [firstError, setFirstError] = useState<string | null>(null);
  const [firstBusy, setFirstBusy] = useState(false);
  const [, setTick] = useState(0);

  const scrollRef = useRef<HTMLDivElement | null>(null);
  const firstInput = useRef<HTMLInputElement | null>(null);
  const menuAnchor = useRef<HTMLButtonElement | null>(null);
  const menuId = useId();
  const firstId = useId();
  const firstHintId = useId();
  const mounted = useRef(true);
  const turn = useRef(0);
  const command = useCopy();
  const prompt = useCopy();

  // O que as releituras em segundo plano precisam ler sem recriar os temporizadores.
  const latest = useRef({ endpoint, rows, held, failuresOnly, selectedId, detail });
  latest.current = { endpoint, rows, held, failuresOnly, selectedId, detail };

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  // "em 4 min" e "há 3 min" andam sozinhos.
  useEffect(() => {
    const timer = setInterval(() => setTick((count) => count + 1), CLOCK_TICK_MS);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(null), NOTICE_MS);
    return () => clearTimeout(timer);
  }, [notice]);

  // ── Carga: o endpoint do projeto neste modo, a 1ª página do log e o backlog, se pausado ──
  // biome-ignore lint/correctness/useExhaustiveDependencies: `attempt` refaz a carga no "Tentar de novo".
  useEffect(() => {
    let current = true;
    turn.current += 1;
    setEndpoint(undefined);
    setLoadFailed(null);
    setRows([]);
    setHeld([]);
    setHasMore(false);
    setFailuresOnly(false);
    setSelectedId(null);
    setDetail(null);
    setBacklog(null);
    // O segredo é do endpoint que estava na tela: não acompanha a troca de projeto ou de modo.
    setSecret(null);
    setDialog(null);
    setMenuOpen(false);
    setInspecting(false);
    setLiveEvents([]);
    void (async () => {
      try {
        const found = await api.find(projectId, mode);
        const page = found ? await api.deliveries(found.id) : { data: [], hasMore: false };
        const pending =
          found?.status === 'paused' ? await api.backlog(found.id).catch(() => null) : null;
        if (!current) return;
        const first = pickDefault(page.data);
        const firstRow = page.data.find((row) => row.id === first);
        setEndpoint(found);
        setRows(page.data);
        setHasMore(page.hasMore);
        setBacklog(pending);
        setSelectedId(first);
        if (firstRow) setTab(defaultTab(firstRow));
      } catch (error) {
        if (current) {
          setLoadFailed(
            problemText(error, 'Confira sua conexão e tente de novo. Suas entregas continuam.'),
          );
        }
      }
    })();
    return () => {
      current = false;
    };
  }, [api, projectId, mode, attempt]);

  // ── Detalhe da entrega selecionada ──
  const endpointId = endpoint?.id ?? null;
  // biome-ignore lint/correctness/useExhaustiveDependencies: `detailAttempt` refaz a busca no "Tentar de novo".
  useEffect(() => {
    if (!endpointId || !selectedId) return;
    // Reenvio e evento de teste já voltam com o detalhe pronto.
    if (latest.current.detail?.id === selectedId) return;
    let current = true;
    setDetail(null);
    setDetailFailed(false);
    api.delivery(endpointId, selectedId).then(
      (found) => {
        if (current) setDetail(found);
      },
      () => {
        if (current) setDetailFailed(true);
      },
    );
    return () => {
      current = false;
    };
  }, [api, endpointId, selectedId, detailAttempt]);

  // ── Entregas novas: relê a 1ª página sem tirar a lista do lugar ──
  const refresh = useCallback(async (): Promise<void> => {
    const before = latest.current;
    if (!before.endpoint) return;
    const mine = turn.current;
    try {
      const [found, page] = await Promise.all([
        api.find(projectId, mode),
        api.deliveries(before.endpoint.id, { failuresOnly: before.failuresOnly }),
      ]);
      if (!mounted.current || mine !== turn.current) return;
      const state = latest.current;
      if (state.failuresOnly !== before.failuresOnly || !state.endpoint) return;
      if (!found) {
        // O endpoint foi removido por outra aba ou pela API.
        setEndpoint(null);
        return;
      }
      setEndpoint(found);
      if (found.status === 'paused') {
        api.backlog(found.id).then(
          (pending) => {
            if (mounted.current && mine === turn.current) setBacklog(pending);
          },
          () => {},
        );
      }
      const fresh = new Map(page.data.map((row) => [row.id, row]));
      const known = new Set([...state.rows, ...state.held].map((row) => row.id));
      const arrived = page.data.filter((row) => !known.has(row.id));
      const updated = state.rows.map((row) => fresh.get(row.id) ?? row);
      // Folha S2: com a lista rolada, as novas esperam atrás do aviso em vez de empurrar tudo.
      const scrolled = (scrollRef.current?.scrollTop ?? 0) > 0;
      if (scrolled) {
        setRows(updated);
        if (arrived.length > 0) setHeld([...arrived, ...state.held]);
      } else {
        setRows([...arrived, ...updated]);
        if (state.selectedId === null) setSelectedId(pickDefault(arrived));
      }
      // A entrega aberta andou (nova tentativa): o detalhe acompanha, sem piscar.
      const open = state.detail;
      const moved = open ? fresh.get(open.id) : undefined;
      if (open && moved && (moved.attempts !== open.attempts || moved.status !== open.status)) {
        api.delivery(found.id, open.id).then(
          (next) => {
            if (mounted.current && latest.current.selectedId === next.id) setDetail(next);
          },
          () => {},
        );
      }
    } catch {
      // Falha passageira: a próxima conferência tenta de novo.
    }
  }, [api, projectId, mode]);

  useEffect(() => {
    if (!endpointId || refreshMs <= 0) return;
    const timer = setInterval(() => {
      const hidden = typeof document !== 'undefined' && document.visibilityState === 'hidden';
      if (!hidden) void refresh();
    }, refreshMs);
    return () => clearInterval(timer);
  }, [endpointId, refreshMs, refresh]);

  // ── Ao vivo: com endpoint, cada evento faz conferir o log; no inspetor, vira linha ──
  useEffect(() => {
    if (!endpointId && !inspecting) return;
    let timers: ReturnType<typeof setTimeout>[] = [];
    const stop = api.listen(projectId, (event) => {
      if (inspecting) {
        setLiveEvents((events) =>
          events.some((known) => known.id === event.id)
            ? events
            : [event, ...events].slice(0, LIVE_EVENTS_MAX),
        );
        return;
      }
      for (const timer of timers) clearTimeout(timer);
      timers = liveFollowUpsMs.map((ms) => setTimeout(() => void refresh(), ms));
    });
    return () => {
      stop();
      for (const timer of timers) clearTimeout(timer);
    };
  }, [api, projectId, endpointId, inspecting, liveFollowUpsMs, refresh]);

  // ── Lista ──
  function select(id: string): void {
    if (id === selectedId) return;
    const row = rows.find((item) => item.id === id);
    setSelectedId(id);
    if (row) setTab(defaultTab(row));
  }

  async function loadList(next: boolean): Promise<void> {
    if (!endpoint) return;
    setListBusy(true);
    try {
      const page = await api.deliveries(endpoint.id, { failuresOnly: next });
      if (!mounted.current) return;
      setFailuresOnly(next);
      setRows(page.data);
      setHeld([]);
      setHasMore(page.hasMore);
      if (!page.data.some((row) => row.id === selectedId)) {
        const first = pickDefault(page.data);
        const firstRow = page.data.find((row) => row.id === first);
        setSelectedId(first);
        if (!first) setDetail(null);
        if (firstRow) setTab(defaultTab(firstRow));
      }
    } catch (error) {
      if (mounted.current) {
        setNotice({
          tone: 'err',
          text: problemText(error, 'Não deu para carregar as entregas. Tente de novo.'),
        });
      }
    } finally {
      if (mounted.current) setListBusy(false);
    }
  }

  async function loadMore(): Promise<void> {
    const last = rows[rows.length - 1];
    if (!endpoint || !last) return;
    setListBusy(true);
    try {
      const page = await api.deliveries(endpoint.id, { failuresOnly, startingAfter: last.id });
      if (!mounted.current) return;
      setRows((before) => {
        const known = new Set(before.map((row) => row.id));
        return [...before, ...page.data.filter((row) => !known.has(row.id))];
      });
      setHasMore(page.hasMore);
    } catch (error) {
      if (mounted.current) {
        setNotice({
          tone: 'err',
          text: problemText(error, 'Não deu para carregar as entregas mais antigas.'),
        });
      }
    } finally {
      if (mounted.current) setListBusy(false);
    }
  }

  function showHeld(): void {
    setRows([...held, ...rows]);
    setHeld([]);
    if (scrollRef.current) scrollRef.current.scrollTop = 0;
  }

  /** O resultado de um reenvio ou de um evento de teste entra no topo e abre no detalhe. */
  function adopt(result: DeliveryDetail): void {
    setRows((before) => [result, ...held, ...before.filter((row) => row.id !== result.id)]);
    setHeld([]);
    setDetail(result);
    setDetailFailed(false);
    setSelectedId(result.id);
    // A linha de saúde do endpoint acompanha, sem esperar a próxima conferência.
    if (result.status === 'succeeded' && result.lastAttemptAt) {
      const at = result.lastAttemptAt;
      setEndpoint((current) => (current ? { ...current, lastSuccessAt: at } : current));
    }
    // O que a pessoa quer ver agora é o que o app respondeu.
    setTab('resp');
    if (scrollRef.current) scrollRef.current.scrollTop = 0;
  }

  function announce(result: DeliveryDetail, what: string): void {
    setNotice(
      result.status === 'succeeded'
        ? {
            tone: 'ok',
            text: `${what} entregue: seu app respondeu ${result.lastStatusCode ?? 200}.`,
          }
        : { tone: 'err', text: `${what} não chegou no seu app. Veja o motivo no detalhe.` },
    );
  }

  async function redeliver(): Promise<void> {
    if (!endpoint || !detail || busyId) return;
    setBusyId(detail.id);
    try {
      const result = await api.redeliver(endpoint.id, detail.id);
      if (!mounted.current) return;
      adopt(result);
      announce(result, 'Reenvio');
    } catch (error) {
      if (mounted.current) {
        setNotice({
          tone: 'err',
          text: problemText(error, 'Não deu para reenviar agora. Tente de novo.'),
        });
      }
    } finally {
      if (mounted.current) setBusyId(null);
    }
  }

  /** "Testar a URL" no detalhe do endpoint pausado: um evento de teste, sem abrir o modal. */
  async function testNow(): Promise<void> {
    if (!endpoint || !detail || busyId) return;
    setBusyId(detail.id);
    try {
      const result = await api.sendTest(endpoint.id, 'message.received');
      if (!mounted.current) return;
      adopt(result);
      announce(result, 'Evento de teste');
    } catch (error) {
      if (mounted.current) {
        setNotice({
          tone: 'err',
          text: problemText(error, 'Não deu para testar a URL agora. Tente de novo.'),
        });
      }
    } finally {
      if (mounted.current) setBusyId(null);
    }
  }

  // ── Ações dos modais (o erro de cada uma aparece dentro do modal) ──
  async function sendTest(type: WebhookEventType): Promise<void> {
    if (!endpoint) return;
    const result = await api.sendTest(endpoint.id, type);
    if (!mounted.current) return;
    adopt(result);
    announce(result, 'Evento de teste');
    setDialog(null);
  }

  async function saveUrl(url: string): Promise<void> {
    if (!endpoint) return;
    const saved = await api.updateUrl(endpoint.id, url);
    if (!mounted.current) return;
    setEndpoint(saved);
    setDialog(null);
    setNotice({ tone: 'ok', text: 'URL salva. Os próximos eventos já vão para ela.' });
  }

  async function rotate(): Promise<void> {
    if (!endpoint) return;
    const rotated = await api.rotateSecret(endpoint.id);
    if (!mounted.current) return;
    setEndpoint(rotated.endpoint);
    setSecret({ value: rotated.secret, rotated: true });
    setDialog(null);
  }

  async function pause(): Promise<void> {
    if (!endpoint) return;
    const paused = await api.setStatus(endpoint.id, 'paused');
    if (!mounted.current) return;
    setEndpoint(paused);
    setBacklog({ count: 0, expiresAt: null });
    setDialog(null);
  }

  async function remove(): Promise<void> {
    if (!endpoint) return;
    await api.remove(endpoint.id);
    if (!mounted.current) return;
    turn.current += 1;
    setEndpoint(null);
    setRows([]);
    setHeld([]);
    setHasMore(false);
    setSelectedId(null);
    setDetail(null);
    setBacklog(null);
    setSecret(null);
    setFailuresOnly(false);
    setFirstUrl('');
    setDialog(null);
    setNotice({ tone: 'ok', text: 'Webhook removido.' });
  }

  async function reactivate(action: BacklogAction | null, limit?: number): Promise<void> {
    if (!endpoint) return;
    // A API só reenvia o que ficou guardado com o endpoint já ativo.
    const active = await api.setStatus(endpoint.id, 'active');
    if (mounted.current) setEndpoint(active);
    let text = 'Webhook reativado. Seu app volta a receber os eventos.';
    if (action) {
      const result = await api.resolveBacklog(endpoint.id, action, limit);
      const parts: string[] = [];
      if (result.redelivered > 0) {
        parts.push(
          `${plural(result.redelivered, 'evento voltou', 'eventos voltaram')} para a fila de entrega`,
        );
      }
      if (result.discarded > 0) {
        parts.push(plural(result.discarded, 'descartado', 'descartados'));
      }
      if (result.expired > 0) {
        parts.push(`${plural(result.expired, 'expirou', 'expiraram')} antes (mais de 72 h)`);
      }
      if (parts.length > 0) text = `Webhook reativado: ${parts.join(', ')}.`;
    }
    if (!mounted.current) return;
    setBacklog(null);
    setDialog(null);
    setNotice({ tone: 'ok', text });
    void refresh();
  }

  // ── Primeira vez: salvar a URL e mandar o 1º evento de teste ──
  async function saveFirst(event: FormEvent): Promise<void> {
    event.preventDefault();
    if (firstBusy) return;
    const problem = urlProblem(firstUrl) ?? (isLovableUrl(firstUrl) ? LOVABLE_PROBLEM : null);
    if (problem) {
      setFirstError(problem);
      firstInput.current?.focus();
      return;
    }
    setFirstBusy(true);
    setFirstError(null);
    let created: Endpoint;
    try {
      const result = await api.create(projectId, mode, firstUrl.trim());
      if (!mounted.current) return;
      created = result.endpoint;
      setEndpoint(created);
      setSecret({ value: result.secret, rotated: false });
      setFirstBusy(false);
    } catch (error) {
      if (mounted.current) {
        setFirstError(problemText(error, 'Não deu para salvar a URL. Tente de novo.'));
        setFirstBusy(false);
        firstInput.current?.focus();
      }
      return;
    }
    try {
      const result = await api.sendTest(created.id, 'message.received');
      if (!mounted.current) return;
      adopt(result);
      announce(result, 'Evento de teste');
    } catch {
      if (mounted.current) {
        setNotice({
          tone: 'err',
          text: 'Salvamos a URL, mas não deu para mandar o evento de teste. Tente pelo botão "Enviar evento de teste".',
        });
      }
    }
  }

  // ── Inspetor ao vivo ──
  function stopInspector(focusUrl: boolean): void {
    setInspecting(false);
    setLiveEvents([]);
    setLiveSelected(null);
    if (focusUrl) setTimeout(() => firstInput.current?.focus(), 0);
  }

  async function simulate(): Promise<void> {
    if (simulating) return;
    setSimulating(true);
    try {
      await api.simulateInbound(projectId);
    } catch (error) {
      if (mounted.current) {
        setNotice({
          tone: 'err',
          text: problemText(
            error,
            'Não deu para simular a mensagem. Crie uma instância de teste no Início e tente de novo.',
          ),
        });
      }
    } finally {
      if (mounted.current) setSimulating(false);
    }
  }

  const closeMenu = useCallback(() => setMenuOpen(false), []);
  const menu = useMenu(menuOpen, closeMenu, menuAnchor);
  const openDialog = (next: Dialog): void => {
    setMenuOpen(false);
    setDialog(next);
  };

  const clock = now();
  const paused = endpoint?.status === 'paused';
  const noticeBar = notice && (
    <div
      className={notice.tone === 'ok' ? 'banner info' : 'banner err'}
      role="status"
      aria-label="Aviso"
    >
      <span className="bi">
        <Icon name={notice.tone === 'ok' ? 'check' : 'alert'} />
      </span>
      <span className="bt">{withCode(notice.text)}</span>
      <button type="button" className="x" aria-label="Fechar aviso" onClick={() => setNotice(null)}>
        <Icon name="x" />
      </button>
    </div>
  );
  const suspendedBar = suspended && (
    <div className="banner err" role="alert">
      <span className="bt">
        <b>Webhooks pausados por falta de pagamento.</b> Os eventos estão guardados e serão
        entregues assim que o pagamento cair.
      </span>
      <span className="ba">
        <Link className="btn dan sm" to={paths.conta}>
          Ver fatura
        </Link>
      </span>
    </div>
  );

  // ── Falha ao carregar ──
  if (loadFailed) {
    return (
      <div className="webhooks">
        <div className="head">
          <div>
            <h2>Webhooks</h2>
            <p>Seu app recebe aqui cada mensagem e mudança de status, em tempo real.</p>
          </div>
        </div>
        <div className="card panel-err" role="alert">
          <img
            src={preocupado}
            alt=""
            width={mascot.preocupado.width}
            height={mascot.preocupado.height}
          />
          <h3>Não conseguimos carregar seus webhooks</h3>
          <p>{withCode(loadFailed)}</p>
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

  // ── Carregando (quadro 05): esqueletos no formato final ──
  if (endpoint === undefined) {
    return (
      <div className="webhooks">
        <div className="head">
          <div>
            <h2>Webhooks</h2>
            <p>Seu app recebe aqui cada mensagem e mudança de status, em tempo real.</p>
          </div>
        </div>
        <section className="card" aria-busy="true" aria-label="Carregando o webhook">
          <div className="sk sk-title" />
          <div className="sk sk-line" />
        </section>
        <div className="wh">
          <section className="card" aria-busy="true" aria-label="Carregando as entregas">
            <div className="sk sk-head" />
            {Array.from({ length: 8 }, (_, index) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: linhas de esqueleto, todas iguais.
              <div key={index} className="sk sk-row" />
            ))}
          </section>
          <section className="card" aria-busy="true" aria-label="Carregando o detalhe">
            <div className="sk sk-title" />
            <div className="sk sk-why" />
            <div className="sk sk-body" />
          </section>
        </div>
      </div>
    );
  }

  // ── Inspetor ao vivo (quadro 03) ──
  if (endpoint === null && inspecting) {
    return (
      <div className="webhooks">
        {noticeBar}
        <div className="head">
          <div>
            <h2>Webhooks</h2>
            <p>Inspetor ao vivo: os eventos aparecem aqui sem precisar de servidor.</p>
          </div>
          <div className="ha">
            {mode === 'test' && (
              <button
                type="button"
                className={simulating ? 'btn sec l' : 'btn sec'}
                aria-busy={simulating}
                disabled={simulating}
                onClick={() => void simulate()}
              >
                {simulating && <span className="sp" aria-hidden="true" />}
                <Icon name="send" />
                Simular mensagem recebida
              </button>
            )}
            <button type="button" className="btn gho" onClick={() => stopInspector(false)}>
              Parar
            </button>
          </div>
        </div>
        <Inspector
          events={liveEvents}
          selectedId={liveSelected}
          onSelect={setLiveSelected}
          onPasteUrl={() => stopInspector(true)}
        />
      </div>
    );
  }

  // ── Primeira vez (quadro 02): sem endpoint, dois caminhos ──
  if (endpoint === null) {
    return (
      <div className="webhooks">
        {suspendedBar}
        {noticeBar}
        <div className="head">
          <div>
            <h2>Webhooks</h2>
            <p>Webhook é o endereço do seu app que recebe as mensagens. Escolha como começar.</p>
          </div>
        </div>
        <div className="doors2">
          <form className="card door2" onSubmit={(event) => void saveFirst(event)} noValidate>
            <h3>Já tenho um app</h3>
            <p>
              Cole a URL que vai receber os eventos. A gente manda um evento de teste na hora para
              conferir.
            </p>
            <div className="field">
              <label htmlFor={firstId}>URL do webhook</label>
              <input
                ref={firstInput}
                id={firstId}
                className={firstError ? 'inp mono e' : 'inp mono'}
                type="url"
                inputMode="url"
                autoComplete="off"
                spellCheck={false}
                placeholder={URL_PLACEHOLDER}
                value={firstUrl}
                disabled={firstBusy}
                aria-invalid={firstError !== null}
                aria-describedby={firstError ? firstHintId : undefined}
                onChange={(event) => {
                  setFirstUrl(event.target.value);
                  setFirstError(null);
                }}
              />
              {firstError && (
                <div id={firstHintId} className="hint err" role="alert">
                  {withCode(firstError)}
                  {firstError === LOVABLE_PROBLEM && (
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
            </div>
            <button
              type="submit"
              className={firstBusy ? 'btn pri l' : 'btn pri'}
              aria-busy={firstBusy}
              disabled={firstBusy}
            >
              {firstBusy && <span className="sp" aria-hidden="true" />}
              Salvar e testar
            </button>
          </form>
          <div className="card door2">
            <h3>Ainda não tenho servidor</h3>
            <p>
              Veja os eventos chegando aqui mesmo, em tempo real. Ou leve para o seu computador com
              o comando:
            </p>
            <div className="code">
              <div className="bar">
                <span className="tab s">Terminal</span>
                <button
                  type="button"
                  className={command.state === 'ok' ? 'copy ok' : 'copy'}
                  onClick={() => void command.copy(LISTEN_COMMAND)}
                >
                  <Icon name={command.state === 'ok' ? 'check' : 'copy'} />
                  <span aria-live="polite">{copyLabel(command.state)}</span>
                </button>
              </div>
              {/* biome-ignore lint/a11y/noNoninteractiveTabindex: o trecho rola de lado e precisa de foco pelo teclado. */}
              <pre tabIndex={0}>{LISTEN_COMMAND}</pre>
            </div>
            <button type="button" className="btn sec" onClick={() => setInspecting(true)}>
              Abrir o inspetor ao vivo
            </button>
          </div>
        </div>
        <div className="card">
          <div className="empty wh-empty">
            <img
              className="sm"
              src={curioso}
              alt=""
              width={mascot.curioso.width}
              height={mascot.curioso.height}
            />
            <h3>Nenhum evento ainda</h3>
            <p>
              Quando você escolher um dos caminhos acima, cada mensagem que chegar no WhatsApp
              aparece aqui.
            </p>
          </div>
        </div>
      </div>
    );
  }

  // ── Endpoint salvo (quadros 01 e 04) ──
  const kept = backlog?.count ?? 0;
  const health =
    endpoint.deliveryRate24h !== undefined
      ? `${percent(endpoint.deliveryRate24h)} entregues nas últimas 24 h`
      : endpoint.lastSuccessAt
        ? `última entrega com sucesso ${ago(endpoint.lastSuccessAt, clock)}`
        : 'nenhuma entrega com sucesso ainda';
  const pausedNote =
    paused && endpoint.pausedAt ? ` · pausado ${dayAndHour(endpoint.pausedAt, clock)}` : '';
  const selectedRow = rows.find((row) => row.id === selectedId) ?? null;

  return (
    <div className="webhooks">
      {suspendedBar}
      {paused && endpoint.pauseReason !== 'manual' && (
        <div className="banner err" role="alert">
          <span className="bi">
            <Icon name="alert" />
          </span>
          <span className="bt">
            <b>Pausamos seu webhook:</b> ele falhou em todas as entregas das últimas 24 h.{' '}
            {kept > 0
              ? `${plural(kept, 'evento fica guardado', 'eventos ficam guardados')} por até 72 h: ao reativar, você escolhe reenviar todos, só os mais recentes ou descartar.`
              : 'Confira a URL do seu app e reative para voltar a receber.'}
          </span>
          <span className="ba">
            <button type="button" className="btn pri sm" onClick={() => openDialog('reactivate')}>
              Reativar
            </button>
          </span>
        </div>
      )}
      {paused && endpoint.pauseReason === 'manual' && (
        <div className="banner warn" role="status">
          <span className="bi">
            <Icon name="clock" />
          </span>
          <span className="bt">
            <b>Você pausou as entregas.</b>{' '}
            {kept > 0
              ? `${plural(kept, 'evento fica guardado', 'eventos ficam guardados')} por até 72 h: ao reativar, você escolhe reenviar todos, só os mais recentes ou descartar.`
              : 'Os eventos que chegarem ficam guardados por até 72 h.'}
          </span>
          <span className="ba">
            <button type="button" className="btn pri sm" onClick={() => openDialog('reactivate')}>
              Reativar
            </button>
          </span>
        </div>
      )}
      {noticeBar}
      <div className="head">
        <div>
          <h2>Webhooks</h2>
          <p>
            {projectName ? `Webhook do projeto ${projectName}: ` : ''}
            {projectName ? 'seu' : 'Seu'} app recebe aqui cada mensagem e mudança de status, em
            tempo real.
          </p>
        </div>
        <div className="ha">
          <button type="button" className="btn sec" onClick={() => openDialog('test')}>
            <Icon name="send" />
            Enviar evento de teste
          </button>
        </div>
      </div>
      {secret && (
        <SecretReveal
          secret={secret.value}
          rotated={secret.rotated}
          onDone={() => setSecret(null)}
        />
      )}
      <section className="card" aria-label="Endpoint">
        <div className="ep">
          <div className="ep-main">
            {paused ? (
              <span className="status s-off">
                <span className="dot" />
                Pausado
              </span>
            ) : (
              <span className="status s-ok">
                <span className="dot" />
                Ativo
              </span>
            )}
            <span className="url" title={endpoint.url}>
              {endpoint.url}
            </span>
          </div>
          <div className="acts">
            <button type="button" className="btn gho sm" onClick={() => openDialog('edit')}>
              Editar URL
            </button>
            <div className="wh-menu">
              <button
                ref={menuAnchor}
                type="button"
                className="btn gho sm icon"
                aria-label="Mais opções"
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
                  aria-label="Mais opções do webhook"
                  onKeyDown={menu.onKeyDown}
                >
                  <button
                    type="button"
                    role="menuitem"
                    className="mi"
                    onClick={() => openDialog('rotate')}
                  >
                    <Icon name="key" />
                    Gerar novo segredo
                  </button>
                  {paused ? (
                    <button
                      type="button"
                      role="menuitem"
                      className="mi"
                      onClick={() => openDialog('reactivate')}
                    >
                      <Icon name="play" />
                      Reativar entregas
                    </button>
                  ) : (
                    <button
                      type="button"
                      role="menuitem"
                      className="mi"
                      onClick={() => openDialog('pause')}
                    >
                      <Icon name="clock" />
                      Pausar entregas
                    </button>
                  )}
                  <button
                    type="button"
                    role="menuitem"
                    className="mi del"
                    onClick={() => openDialog('remove')}
                  >
                    <Icon name="x" />
                    Remover webhook
                  </button>
                </div>
              )}
            </div>
          </div>
          <div className="meta">
            <span>
              {health}
              {pausedNote}
            </span>
            {endpoint.secretPrefix && (
              <span>
                Segredo <code>{endpoint.secretPrefix}…</code>
              </span>
            )}
            <span>Todos os eventos</span>
          </div>
        </div>
      </section>
      <div className="wh">
        <DeliveryList
          rows={rows}
          selectedId={selectedId}
          onSelect={select}
          now={clock}
          failuresOnly={failuresOnly}
          onToggleFailures={() => void loadList(!failuresOnly)}
          busy={listBusy}
          redeliveringId={busyId}
          heldCount={held.length}
          onShowHeld={showHeld}
          hasMore={hasMore}
          onMore={() => void loadMore()}
          onSendTest={() => openDialog('test')}
          scrollRef={scrollRef}
        />
        {detail && detail.id === selectedId ? (
          <DeliveryDetailCard
            detail={detail}
            paused={paused}
            now={clock}
            tab={tab}
            onTab={setTab}
            busy={busyId !== null}
            onRedeliver={() => void redeliver()}
            onTestUrl={() => void testNow()}
          />
        ) : detailFailed && selectedRow ? (
          <section className="card wh-detail panel-err" role="alert">
            <h3>Não deu para abrir esta entrega</h3>
            <p>Confira sua conexão e tente de novo.</p>
            <button
              type="button"
              className="btn sec sm"
              onClick={() => setDetailAttempt((count) => count + 1)}
            >
              Tentar de novo
            </button>
          </section>
        ) : selectedId ? (
          <section className="card wh-detail" aria-busy="true" aria-label="Carregando o detalhe">
            <div className="sk sk-title" />
            <div className="sk sk-why" />
            <div className="sk sk-body" />
          </section>
        ) : (
          <section className="card wh-detail" aria-label="Detalhe da entrega">
            <p className="wh-quiet">
              Escolha uma entrega na lista para ver o que mandamos e o que seu app respondeu.
            </p>
          </section>
        )}
      </div>
      {dialog === 'test' && <TestEventDialog onClose={() => setDialog(null)} onSend={sendTest} />}
      {dialog === 'edit' && (
        <EditUrlDialog
          url={endpoint.url}
          onClose={() => setDialog(null)}
          onTest={(url) => api.testUrl(projectId, mode, url)}
          onSave={saveUrl}
        />
      )}
      {dialog === 'rotate' && (
        <RotateSecretDialog onClose={() => setDialog(null)} onConfirm={rotate} />
      )}
      {dialog === 'pause' && <PauseDialog onClose={() => setDialog(null)} onConfirm={pause} />}
      {dialog === 'remove' && <RemoveDialog onClose={() => setDialog(null)} onConfirm={remove} />}
      {dialog === 'reactivate' && (
        <ReactivateDialog count={kept} onClose={() => setDialog(null)} onConfirm={reactivate} />
      )}
    </div>
  );
}
