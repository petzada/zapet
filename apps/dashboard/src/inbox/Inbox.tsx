// Inbox (design/telas/inbox.html, com os quadros da F8-00). Consulta, não atendimento: conversas à
// esquerda (filtro de instância, busca de texto, "Só individuais"), a conversa no centro e o
// contato à direita (chat_id, números, LGPD). Para responder, a API ou o Playground.
//
// - 01: padrão, todas as instâncias; 02: "Ver na API"; 03: Inbox desligada; 04: nenhuma conversa;
//   05: carregando; 06: busca com o termo marcado, quem respondeu (agente ou celular) e a pausa
//   do agente; S1 a S3: variações, ações de dados e o histórico da conta (D-140).
// - Conteúdo de mensagem é dado de terceiro: só texto, nada de HTML nem link automático.
import { mascot } from '@zapet/ui';
import dormindo from '@zapet/ui/mascote/dormindo.webp';
import esperando from '@zapet/ui/mascote/esperando.webp';
import preocupado from '@zapet/ui/mascote/preocupado.webp';
import { type ReactNode, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router';
import { ALL_PROJECTS, Icon, type Project, paths, useShell } from '../shell';
import {
  type ChatDetail,
  type ChatPage,
  type InboxApi,
  type InboxInstance,
  type PanelChat,
  type PanelMessage,
  SEARCH_MAX,
  SEARCH_MIN,
} from './api';
import { DeleteDialog, EnableDialog, ExportDialog, problemText } from './dialogs';
import {
  chatLabel,
  chatsCount,
  dayKey,
  dayLabel,
  hitsCount,
  initials,
  lastDays,
  listTime,
  previewText,
  shortDay,
  thousands,
} from './format';
import { ApiView, Bubble, Highlight, Skeleton } from './parts';

export const TOAST_MS = 6000;
/** Espera depois da última tecla antes de buscar. */
export const SEARCH_DEBOUNCE_MS = 350;
const ALL = 'all';
/**
 * "Todas as instâncias" pede a página de cada instância (a API é por instância). Para conta com
 * muitos números não disparar dezenas de pedidos de uma vez, no máximo estes ao mesmo tempo.
 */
export const INSTANCE_FANOUT = 4;

/** `Promise.all` com no máximo `limit` promessas em andamento; a ordem do resultado é a da entrada. */
async function mapLimit<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i] as T);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

export interface InboxProps {
  readonly api: InboxApi;
  readonly now?: () => Date;
  readonly toastMs?: number;
  readonly debounceMs?: number;
}

interface Selected {
  readonly instanceId: string;
  readonly chatId: string;
}

interface Conversation {
  readonly key: string;
  readonly messages: readonly PanelMessage[];
  readonly hasMore: boolean;
  readonly loadingMore: boolean;
}

interface Toast {
  readonly title: string;
  readonly text: string;
  readonly ok?: boolean;
}

interface Hit {
  readonly message: PanelMessage;
  readonly chat: PanelChat | null;
}

interface SearchState {
  readonly q: string;
  readonly hits: readonly Hit[] | null;
  /** Conversas cujo nome ou telefone tem o trecho (das já carregadas). */
  readonly named: readonly PanelChat[];
  readonly more: boolean;
  readonly failed: string | null;
}

type DialogState =
  | { readonly kind: 'export'; readonly chat: PanelChat }
  | { readonly kind: 'delete'; readonly chat: PanelChat }
  | { readonly kind: 'enable'; readonly instance: InboxInstance };

const keyOf = (s: Selected): string => `${s.instanceId}/${s.chatId}`;
const byLast = (a: PanelChat, b: PanelChat): number =>
  b.lastMessageAt.localeCompare(a.lastMessageAt);

export function Inbox({ api, now = () => new Date(), toastMs = TOAST_MS, debounceMs }: InboxProps) {
  const shell = useShell();
  const mode = shell.mode;
  const simulated = mode === 'test';
  const allProjects = shell.workspace.projects;
  const scope = useMemo<readonly Project[]>(
    () =>
      shell.projectId === ALL_PROJECTS
        ? allProjects
        : allProjects.filter((project) => project.id === shell.projectId),
    [allProjects, shell.projectId],
  );
  const scopeKey = scope.map((project) => project.id).join(',');

  const [instances, setInstances] = useState<readonly InboxInstance[] | null>(null);
  const [pages, setPages] = useState<Readonly<Record<string, ChatPage>>>({});
  const [failed, setFailed] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [filter, setFilter] = useState<string>(ALL);
  const [onlyIndividuals, setOnlyIndividuals] = useState(true);
  const [typed, setTyped] = useState('');
  const [search, setSearch] = useState<SearchState | null>(null);
  const [selected, setSelected] = useState<Selected | null>(null);
  const [conversation, setConversation] = useState<Conversation | null>(null);
  const [detail, setDetail] = useState<ChatDetail | null>(null);
  const [view, setView] = useState<'chat' | 'api'>('chat');
  const [dialog, setDialog] = useState<DialogState | null>(null);
  const [toast, setToast] = useState<Toast | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [resuming, setResuming] = useState(false);
  const convoRef = useRef<HTMLDivElement | null>(null);
  const searchId = useId();
  const filterId = useId();

  // `attempt` entra para o "Tentar de novo" refazer a carga; `scopeKey` resume o `scope`.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `attempt` só dispara a nova tentativa.
  useEffect(() => {
    let current = true;
    setInstances(null);
    setPages({});
    setFailed(null);
    setFilter(ALL);
    setSelected(null);
    (async () => {
      const lists = await Promise.all(scope.map((project) => api.instances(project.id, mode)));
      const found = lists.flat();
      const loaded = await mapLimit(found, INSTANCE_FANOUT, (instance) => api.chats(instance.id));
      if (!current) return;
      setPages(
        Object.fromEntries(found.map((instance, i) => [instance.id, loaded[i] as ChatPage])),
      );
      setInstances(found);
    })().catch((error: unknown) => {
      if (current) {
        setFailed(problemText(error, 'Nada foi perdido: as conversas continuam guardadas.'));
      }
    });
    return () => {
      current = false;
    };
  }, [api, scopeKey, mode, attempt]);

  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), toastMs);
    return () => clearTimeout(timer);
  }, [toast, toastMs]);

  const instanceById = useMemo(
    () => new Map((instances ?? []).map((instance) => [instance.id, instance])),
    [instances],
  );
  const inFilter = useMemo(
    () => (instances ?? []).filter((instance) => filter === ALL || instance.id === filter),
    [instances, filter],
  );
  const filterKey = inFilter.map((instance) => instance.id).join(',');
  /** O prazo mostrado: o das instâncias em vista (D-140, o mesmo para a conta toda). */
  const retentionDays = Math.max(
    7,
    ...inFilter.map((instance) => pages[instance.id]?.retentionDays ?? 7),
  );
  const keep = (chat: PanelChat): boolean => !onlyIndividuals || chat.type === 'user';
  const chats = inFilter
    .flatMap((instance) => pages[instance.id]?.chats ?? [])
    .filter(keep)
    .sort(byLast);
  const anyMore = inFilter.some((instance) => pages[instance.id]?.hasMore);
  // Como no quadro 01: a conversa mais recente já vem aberta.
  const first = chats[0];
  const firstKey = first ? `${first.instanceId}/${first.id}` : null;
  // biome-ignore lint/correctness/useExhaustiveDependencies: `firstKey` resume `first`.
  useEffect(() => {
    if (selected === null && first) setSelected({ instanceId: first.instanceId, chatId: first.id });
  }, [selected, firstKey]);

  // Busca (F8-02): o trecho vai para a API depois de uma pausa na digitação.
  const q = typed.trim();
  const searching = [...q].length >= SEARCH_MIN;
  // biome-ignore lint/correctness/useExhaustiveDependencies: `filterKey` resume `inFilter`.
  useEffect(() => {
    if (!searching) {
      setSearch(null);
      return;
    }
    let current = true;
    const needle = q.toLowerCase();
    const qDigits = q.replace(/\D/g, '');
    const named = inFilter
      .flatMap((instance) => pages[instance.id]?.chats ?? [])
      .filter(
        (chat) =>
          (chat.name ?? '').toLowerCase().includes(needle) ||
          (qDigits.length >= SEARCH_MIN &&
            chat.phone !== null &&
            chat.phone.replace(/\D/g, '').includes(qDigits)),
      );
    setSearch((previous) => ({
      q,
      hits: previous?.q === q ? previous.hits : null,
      named,
      more: false,
      failed: null,
    }));
    const timer = setTimeout(() => {
      mapLimit(inFilter, INSTANCE_FANOUT, (instance) => api.messages(instance.id, { q }))
        .then((results) => {
          if (!current) return;
          const hits: Hit[] = results.flatMap((page) =>
            page.messages.map((message) => ({
              message,
              chat: page.chats.find((chat) => chat.id === message.chatId) ?? null,
            })),
          );
          hits.sort((a, b) => b.message.createdAt.localeCompare(a.message.createdAt));
          setSearch({ q, hits, named, more: results.some((page) => page.hasMore), failed: null });
        })
        .catch((error: unknown) => {
          if (current) {
            setSearch({
              q,
              hits: [],
              named,
              more: false,
              failed: problemText(error, 'Não conseguimos buscar agora. Tente de novo.'),
            });
          }
        });
    }, debounceMs ?? SEARCH_DEBOUNCE_MS);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [api, q, searching, filterKey, debounceMs, pages]);

  // A conversa aberta: mensagens e contato.
  const selectedKey = selected ? keyOf(selected) : null;
  // biome-ignore lint/correctness/useExhaustiveDependencies: `selectedKey` resume `selected`.
  useEffect(() => {
    if (!selected) {
      setConversation(null);
      setDetail(null);
      return;
    }
    let current = true;
    setConversation(null);
    setDetail(null);
    setView('chat');
    Promise.all([
      api.messages(selected.instanceId, { chatId: selected.chatId }),
      api.chat(selected.instanceId, selected.chatId),
    ]).then(
      ([page, info]) => {
        if (!current) return;
        setConversation({
          key: keyOf(selected),
          messages: [...page.messages].reverse(),
          hasMore: page.hasMore,
          loadingMore: false,
        });
        setDetail(info);
      },
      (error: unknown) => {
        if (current) {
          setToast({
            title: 'Não conseguimos abrir a conversa',
            text: problemText(error, 'Tente de novo em instantes.'),
          });
          setSelected(null);
        }
      },
    );
    return () => {
      current = false;
    };
  }, [api, selectedKey]);

  // A conversa abre no fim, na mensagem mais nova (como no WhatsApp).
  const openedKey = conversation?.key ?? null;
  useEffect(() => {
    if (openedKey === null) return;
    const box = convoRef.current;
    if (box) box.scrollTop = box.scrollHeight;
  }, [openedKey]);

  async function olderMessages(): Promise<void> {
    if (!selected || !conversation || conversation.loadingMore) return;
    const oldest = conversation.messages[0];
    if (!oldest) return;
    setConversation({ ...conversation, loadingMore: true });
    try {
      const page = await api.messages(selected.instanceId, {
        chatId: selected.chatId,
        startingAfter: oldest.id,
      });
      setConversation((now) =>
        now && now.key === keyOf(selected)
          ? {
              ...now,
              messages: [...[...page.messages].reverse(), ...now.messages],
              hasMore: page.hasMore,
              loadingMore: false,
            }
          : now,
      );
    } catch (error) {
      setConversation((now) => (now ? { ...now, loadingMore: false } : now));
      setToast({
        title: 'Não conseguimos carregar as mensagens anteriores',
        text: problemText(error, 'Tente de novo em instantes.'),
      });
    }
  }

  async function moreChats(): Promise<void> {
    if (loadingMore) return;
    setLoadingMore(true);
    try {
      const next = await mapLimit(
        inFilter.filter((instance) => pages[instance.id]?.hasMore),
        INSTANCE_FANOUT,
        async (instance) => {
          const page = pages[instance.id] as ChatPage;
          const last = page.chats[page.chats.length - 1];
          const more = await api.chats(instance.id, last?.id);
          return [instance.id, { ...more, chats: [...page.chats, ...more.chats] }] as const;
        },
      );
      setPages((now) => ({ ...now, ...Object.fromEntries(next) }));
    } catch (error) {
      setToast({
        title: 'Não conseguimos carregar mais conversas',
        text: problemText(error, 'Tente de novo em instantes.'),
      });
    } finally {
      setLoadingMore(false);
    }
  }

  async function resumeAgent(): Promise<void> {
    if (!selected || resuming) return;
    setResuming(true);
    try {
      setDetail(await api.resumeAgent(selected.instanceId, selected.chatId));
    } catch (error) {
      setToast({
        title: 'Não conseguimos devolver a conversa ao agente',
        text: problemText(error, 'Tente de novo em instantes.'),
      });
    } finally {
      setResuming(false);
    }
  }

  const closeDialog = useCallback(() => setDialog(null), []);

  function removed(chat: PanelChat, deletedMessages: number): void {
    setDialog(null);
    setPages((now) => {
      const page = now[chat.instanceId];
      if (!page) return now;
      return {
        ...now,
        [chat.instanceId]: { ...page, chats: page.chats.filter((c) => c.id !== chat.id) },
      };
    });
    setSelected(null);
    setToast({
      title: 'Dados do contato apagados',
      ok: true,
      text:
        deletedMessages === 1
          ? '1 mensagem saiu do Zapet.'
          : `${thousands(deletedMessages)} mensagens saíram do Zapet.`,
    });
  }

  function enabled(instance: InboxInstance): void {
    setDialog(null);
    setPages((now) => {
      const page = now[instance.id];
      return page ? { ...now, [instance.id]: { ...page, inboxEnabled: true } } : now;
    });
    setToast({
      title: 'Inbox ligada',
      ok: true,
      text: `As mensagens de ${instance.name} começam a ficar guardadas a partir de agora.`,
    });
  }

  const head = (
    <div className="head">
      <div>
        <h2>Inbox</h2>
        <p>
          {`O que suas instâncias receberam e enviaram ${lastDays(retentionDays)}. Para responder, use sua API ou o Playground.`}
        </p>
      </div>
    </div>
  );

  if (failed !== null) {
    return (
      <div className="inbox">
        {head}
        <div className="empty istate">
          <img
            className="sm"
            src={preocupado}
            alt=""
            width={mascot.preocupado.width}
            height={mascot.preocupado.height}
          />
          <h3>Não conseguimos carregar a Inbox</h3>
          <p>{failed}</p>
          <div className="acts">
            <button type="button" className="btn pri" onClick={() => setAttempt((n) => n + 1)}>
              Tentar de novo
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (instances === null) {
    return (
      <div className="inbox">
        {head}
        <Skeleton />
      </div>
    );
  }

  const single = filter === ALL ? null : (instanceById.get(filter) ?? null);
  const disabledHere = single !== null && pages[single.id]?.inboxEnabled === false;
  const openChat = selected
    ? (pages[selected.instanceId]?.chats.find((chat) => chat.id === selected.chatId) ??
      detail?.chat ??
      search?.hits?.find((hit) => hit.chat?.id === selected.chatId)?.chat ??
      null)
    : null;
  const openInstance = selected ? (instanceById.get(selected.instanceId) ?? null) : null;
  const marked = search?.q ?? null;
  const offerMore = retentionDays < 90;

  const listHead = (
    <div className="lh">
      <label className="sr" htmlFor={filterId}>
        Instância
      </label>
      <select
        id={filterId}
        className="inp sel"
        value={filter}
        onChange={(event) => {
          setFilter(event.target.value);
          setSelected(null);
        }}
      >
        <option value={ALL}>Todas as instâncias</option>
        {instances.map((instance) => (
          <option key={instance.id} value={instance.id}>
            {instance.name}
          </option>
        ))}
      </select>
      <label className="sr" htmlFor={searchId}>
        Buscar conversas e mensagens
      </label>
      <input
        id={searchId}
        type="search"
        className={`inp${searching ? ' on' : ''}`}
        placeholder="Buscar conversas e mensagens"
        maxLength={SEARCH_MAX}
        autoComplete="off"
        value={typed}
        disabled={disabledHere}
        onChange={(event) => setTyped(event.target.value)}
      />
      {!disabledHere && (
        <div className="row">
          <span aria-live="polite">
            {searching
              ? search?.hits
                ? `${hitsCount(search.hits.length, new Set([...search.hits.map((h) => h.message.chatId), ...search.named.map((c) => c.id)]).size)}${search.more ? ' ou mais' : ''} · ${retentionDays} dias`
                : 'Buscando…'
              : q.length > 0
                ? `Digite pelo menos ${SEARCH_MIN} letras`
                : `${chatsCount(chats.length)}${anyMore ? ' ou mais' : ''}`}
          </span>
          <button
            type="button"
            role="switch"
            aria-checked={onlyIndividuals}
            className={`sw${onlyIndividuals ? ' on' : ''}`}
            onClick={() => setOnlyIndividuals((on) => !on)}
          >
            Só individuais
            <i />
          </button>
        </div>
      )}
    </div>
  );

  const rowButton = (chat: PanelChat, body: ReactNode, time: string) => {
    const instance = instanceById.get(chat.instanceId);
    const isOpen = selected?.chatId === chat.id && selected.instanceId === chat.instanceId;
    const label = chatLabel(chat);
    return (
      <button
        type="button"
        className={`ch${isOpen ? ' s' : ''}`}
        aria-current={isOpen || undefined}
        onClick={() => setSelected({ instanceId: chat.instanceId, chatId: chat.id })}
      >
        <span className="av" aria-hidden="true">
          {initials(label)}
        </span>
        <span className="cb">
          <span className="nm">{label}</span>
          <span className="pv">
            {instance && <span className="itag">{instance.name}</span>}
            {body}
          </span>
        </span>
        <span className="rt">
          <span>{time}</span>
        </span>
      </button>
    );
  };

  let listBody: ReactNode;
  if (disabledHere) {
    listBody = null;
  } else if (searching && search) {
    const hits = (search.hits ?? []).filter((hit) => !hit.chat || keep(hit.chat));
    const hitChats = new Set(hits.map((hit) => `${hit.message.instanceId}/${hit.message.chatId}`));
    const named = search.named.filter(
      (chat) => keep(chat) && !hitChats.has(`${chat.instanceId}/${chat.id}`),
    );
    if (search.hits !== null && hits.length === 0 && named.length === 0) {
      listBody = (
        <div className="empty inl">
          <h3>{`Nada com "${search.q}" ${lastDays(retentionDays)}`}</h3>
          <p>
            {search.failed ??
              (retentionDays === 7
                ? 'Seu histórico guarda 7 dias. Com 30 ou 90, a busca vai mais longe a partir de agora.'
                : 'A busca olha texto e nome do contato em todas as instâncias filtradas.')}
          </p>
          <div className="acts">
            {retentionDays === 7 ? (
              <Link className="btn sec sm" to={paths.conta}>
                Guardar por mais tempo
              </Link>
            ) : (
              <button type="button" className="btn sec sm" onClick={() => setTyped('')}>
                Limpar busca
              </button>
            )}
          </div>
        </div>
      );
    } else {
      listBody = (
        <>
          <ul className="chats" aria-label="Resultados da busca">
            {named.map((chat) => (
              <li key={`${chat.instanceId}/${chat.id}`}>
                {rowButton(chat, previewText(chat.preview), listTime(chat.lastMessageAt, now()))}
              </li>
            ))}
            {hits.map((hit) => {
              const chat: PanelChat = hit.chat ?? {
                id: hit.message.chatId,
                instanceId: hit.message.instanceId,
                type: 'user',
                phone: null,
                name: null,
                lastMessageAt: hit.message.createdAt,
                createdAt: hit.message.createdAt,
                preview: null,
              };
              const who = hit.message.fromMe ? (hit.message.agentName ? 'Agente: ' : 'Você: ') : '';
              return (
                <li key={hit.message.id} className="hit">
                  {rowButton(
                    chat,
                    <span className="two">
                      {who}
                      <Highlight text={hit.message.text ?? ''} q={search.q} />
                    </span>,
                    listTime(hit.message.createdAt, now()),
                  )}
                </li>
              );
            })}
          </ul>
          {search.hits === null && <p className="busy">Buscando…</p>}
          <div className="note-info">
            <Icon name="clock" />
            <span>
              {`A busca olha ${lastDays(retentionDays).replace('nos ', 'os ')}, o histórico da sua conta.`}
              {offerMore && (
                <>
                  {' '}
                  <Link to={paths.conta}>Guardar por 90 dias</Link>
                </>
              )}
            </span>
          </div>
        </>
      );
    }
  } else {
    listBody =
      chats.length === 0 ? null : (
        <>
          <ul className="chats" aria-label="Conversas">
            {chats.map((chat) => (
              <li key={`${chat.instanceId}/${chat.id}`}>
                {rowButton(chat, previewText(chat.preview), listTime(chat.lastMessageAt, now()))}
              </li>
            ))}
          </ul>
          {anyMore && (
            <button
              type="button"
              className={`btn gho sm more${loadingMore ? ' l' : ''}`}
              aria-busy={loadingMore || undefined}
              onClick={() => void moreChats()}
            >
              {loadingMore && <span className="sp" />}
              Carregar mais conversas
            </button>
          )}
        </>
      );
  }

  const listCol = (
    <div className="col">
      {listHead}
      <div className="lb">{listBody}</div>
    </div>
  );

  // Quadro 03: a instância filtrada não guarda nada.
  if (disabledHere && single) {
    return (
      <div className="inbox">
        {head}
        <div className="ibx two">
          {listCol}
          <div className="col center">
            <div className="empty flat">
              <img
                className="sm"
                src={dormindo}
                alt=""
                width={mascot.dormindo.width}
                height={mascot.dormindo.height}
              />
              <h3>A Inbox está desligada nesta instância</h3>
              <p>
                As mensagens passam direto para o seu webhook e nada fica guardado no Zapet. É o
                modo para saúde, jurídico e dados sensíveis.
              </p>
              <div className="acts">
                <button
                  type="button"
                  className="btn sec"
                  onClick={() => setDialog({ kind: 'enable', instance: single })}
                >
                  Ligar a Inbox
                </button>
              </div>
            </div>
          </div>
        </div>
        {dialog?.kind === 'enable' && (
          <EnableDialog
            api={api}
            instance={dialog.instance}
            onClose={closeDialog}
            onEnabled={() => enabled(dialog.instance)}
          />
        )}
        {toastView(toast, () => setToast(null))}
      </div>
    );
  }

  // Quadro 04: nenhuma conversa ainda (sem busca em andamento).
  if (!searching && chats.length === 0 && !anyMore) {
    return (
      <div className="inbox">
        {head}
        <div className="ibx two">
          {listCol}
          <div className="col center">
            <div className="empty flat">
              <img
                className="sm"
                src={esperando}
                alt=""
                width={mascot.esperando.width}
                height={mascot.esperando.height}
              />
              <h3>Nenhuma conversa ainda</h3>
              <p>
                {instances.length === 0
                  ? 'Crie uma instância e mande uma mensagem pelo Playground. Ela aparece aqui na hora.'
                  : 'Mande uma mensagem pelo Playground ou peça para alguém escrever para o seu número. Ela aparece aqui na hora.'}
              </p>
              <div className="acts">
                <Link className="btn pri" to={paths.playground}>
                  <Icon name="play" />
                  Abrir o Playground
                </Link>
              </div>
            </div>
          </div>
        </div>
        {toastView(toast, () => setToast(null))}
      </div>
    );
  }

  const ready = conversation !== null && selected !== null && conversation.key === keyOf(selected);
  const label = openChat ? chatLabel(openChat) : '';
  const disconnected = openInstance !== null && openInstance.status !== 'connected';
  const paused = detail?.agentPausedUntil ? detail.agentPauseReason : null;

  const convoCol = (
    <div className="col">
      {openChat && openInstance ? (
        <>
          <div className="ct">
            <span className="av" aria-hidden="true">
              {initials(label)}
            </span>
            <div className="grow">
              <b>{label}</b>
              <span className="m">
                {[openChat.phone, openInstance.name].filter(Boolean).join(' · ')}
              </span>
            </div>
          </div>
          {disconnected && (
            <div className="strip err">
              <Icon name="alert" />
              <span className="grow">
                <b>{`${openInstance.name} está desconectada.`}</b> Mensagens novas não chegam até
                reconectar.
              </span>
              <Link className="btn sec sm" to={paths.instancias}>
                Reconectar
              </Link>
            </div>
          )}
          {paused && (
            <div className="strip warn">
              <Icon name="pause" />
              <span className="grow">
                <b>Agente pausado nesta conversa.</b>{' '}
                {paused === 'phone'
                  ? 'Você respondeu pelo celular. Ele volta a responder aqui só quando você mandar.'
                  : 'O agente passou a conversa para uma pessoa. Ele volta só quando você mandar.'}
              </span>
              <button
                type="button"
                className={`btn sec sm${resuming ? ' l' : ''}`}
                aria-busy={resuming || undefined}
                onClick={() => void resumeAgent()}
              >
                {resuming && <span className="sp" />}
                Devolver ao agente
              </button>
            </div>
          )}
          {!ready ? (
            <div className="convo" aria-busy="true">
              <p className="busy">Carregando a conversa…</p>
            </div>
          ) : view === 'api' ? (
            <ApiView
              instanceId={openInstance.id}
              chatId={openChat.id}
              messages={[...conversation.messages].reverse()}
              hasMore={conversation.hasMore}
            />
          ) : (
            <div className="convo" ref={convoRef}>
              <div className="chat">
                {conversation.hasMore ? (
                  <button
                    type="button"
                    className={`btn gho sm older${conversation.loadingMore ? ' l' : ''}`}
                    onClick={() => void olderMessages()}
                  >
                    Carregar mensagens anteriores
                  </button>
                ) : (
                  <span className="day start">
                    {`Guardamos ${retentionDays} dias · o que é mais antigo já foi para o seu webhook`}
                    {offerMore && (
                      <>
                        {' · '}
                        <Link to={paths.conta}>
                          {retentionDays === 7 ? 'Guardar por mais tempo' : 'Guardar por 90 dias'}
                        </Link>
                      </>
                    )}
                  </span>
                )}
                {conversation.messages.map((message, index) => {
                  const previous = conversation.messages[index - 1];
                  const newDay =
                    !previous || dayKey(previous.createdAt) !== dayKey(message.createdAt);
                  return (
                    <div className="msg" key={message.id}>
                      {newDay && <span className="day">{dayLabel(message.createdAt, now())}</span>}
                      <Bubble message={message} q={marked} simulated={simulated} />
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </>
      ) : (
        <div className="center pick">
          <p>Escolha uma conversa para ler.</p>
        </div>
      )}
    </div>
  );

  const contactCol = (
    <div className="col">
      {openChat && openInstance ? (
        <div className="side2">
          <div className="who">
            <span className="av" aria-hidden="true">
              {initials(label)}
            </span>
            <b>{label}</b>
            {openChat.phone && <span className="mono">{openChat.phone}</span>}
          </div>
          <dl className="facts2">
            <div>
              <dt>chat_id</dt>
              <dd>
                <code>{openChat.id}</code>
              </dd>
            </div>
            <div>
              <dt>Instância</dt>
              <dd>
                <b>{openInstance.name}</b>
              </dd>
            </div>
            <div>
              <dt>Mensagens</dt>
              <dd>
                <b>
                  {detail
                    ? `${thousands(detail.messages)} · ${thousands(detail.received)} ${detail.received === 1 ? 'recebida' : 'recebidas'}`
                    : '…'}
                </b>
              </dd>
            </div>
            <div>
              <dt>Primeira conversa</dt>
              <dd>
                <b>{shortDay(openChat.createdAt)}</b>
              </dd>
            </div>
            <div>
              <dt>Guardado até</dt>
              <dd>
                <b>{`${retentionDays} dias · texto e mídia`}</b>
              </dd>
            </div>
          </dl>
          <CopyChatId id={openChat.id} />
          <h4>Ver</h4>
          <div className="acts3">
            <button
              type="button"
              className={`btn ${view === 'api' ? 'pri' : 'sec'} sm`}
              disabled={!ready}
              onClick={() => setView((v) => (v === 'api' ? 'chat' : 'api'))}
            >
              {view === 'api' ? 'Voltar para a conversa' : 'Ver na API'}
            </button>
            <Link className="btn sec sm" to={paths.playground}>
              <Icon name="play" />
              Abrir no Playground
            </Link>
          </div>
          <h4>Dados do contato (LGPD)</h4>
          <div className="acts3">
            <button
              type="button"
              className="btn sec sm"
              onClick={() => setDialog({ kind: 'export', chat: openChat })}
            >
              <Icon name="file" />
              Exportar dados do contato
            </button>
            <button
              type="button"
              className="btn gho sm danger"
              onClick={() => setDialog({ kind: 'delete', chat: openChat })}
            >
              <Icon name="x" />
              Apagar dados do contato
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );

  return (
    <div className="inbox">
      {head}
      <div className="ibx">
        {listCol}
        {convoCol}
        {contactCol}
      </div>
      {dialog?.kind === 'export' && (
        <ExportDialog
          api={api}
          chat={dialog.chat}
          instance={instanceById.get(dialog.chat.instanceId) ?? null}
          onClose={closeDialog}
        />
      )}
      {dialog?.kind === 'delete' && (
        <DeleteDialog
          api={api}
          chat={dialog.chat}
          instance={instanceById.get(dialog.chat.instanceId) ?? null}
          messages={detail?.chat.id === dialog.chat.id ? detail.messages : null}
          onClose={closeDialog}
          onDeleted={(n) => removed(dialog.chat, n)}
        />
      )}
      {toastView(toast, () => setToast(null))}
    </div>
  );
}

function CopyChatId({ id }: { readonly id: string }) {
  const [state, setState] = useState<'idle' | 'ok' | 'fail'>('idle');
  useEffect(() => {
    if (state === 'idle') return;
    const timer = setTimeout(() => setState('idle'), 2000);
    return () => clearTimeout(timer);
  }, [state]);
  return (
    <button
      type="button"
      className="btn gho sm copyid"
      onClick={() => {
        navigator.clipboard?.writeText(id).then(
          () => setState('ok'),
          () => setState('fail'),
        ) ?? setState('fail');
      }}
    >
      <Icon name={state === 'ok' ? 'check' : 'copy'} />
      <span aria-live="polite">
        {state === 'ok' ? 'Copiado' : state === 'fail' ? 'Selecione o chat_id' : 'Copiar chat_id'}
      </span>
    </button>
  );
}

function toastView(toast: Toast | null, close: () => void) {
  if (!toast) return null;
  return (
    <div className="toasts">
      <div className="toast" role="status">
        <span className={toast.ok ? 'tic ok' : 'tic err'}>
          <Icon name={toast.ok ? 'check' : 'alert'} />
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
            onClick={close}
          >
            <Icon name="x" />
          </button>
        </div>
      </div>
    </div>
  );
}
