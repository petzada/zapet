// Playground do painel (F2-23, design/telas/playground.html): a 3ª porta da D-03. À esquerda,
// o formulário e o mesmo envio em código; à direita, a conversa e a resposta da API.
//
// - Destinatário padrão é o WhatsApp do cadastro; no modo teste, só ele recebe de verdade.
// - Produção não tem modal: o botão vira "Enviar de verdade" e diz de qual número sai.
// - Erro de envio fica no formulário (campo marcado, aviso de duplicata); problema da conta
//   vai na faixa (402). O prompt da IA vira o "prompt de erro" depois de uma resposta de erro.
// - Conteúdo de mensagem só vive na memória da tela: nada vai para log nem para o navegador.

import { mascot } from '@zapet/ui';
import comemorando from '@zapet/ui/mascote/comemorando.webp';
import { type ChangeEvent, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router';
import { useOnline } from '../erros';
import { CodeBlock } from '../inicio';
import { ALL_PROJECTS, externalLinks, Icon, paths, useShell } from '../shell';
import type {
  ApiExchange,
  Conversation,
  PlaygroundApi,
  PlaygroundInstance,
  PlaygroundSetup,
  SendBody,
  SimulatedInbound,
} from './api';
import {
  type ComposerType,
  codeSnippets,
  compose,
  DEFAULT_TEXT,
  type Draft,
  type ErrorContext,
  emptyDraft,
  FIRST_MESSAGE_TEXT,
  LOCKED_TYPES,
  MAIN_TYPES,
  MAX_CAPTION_LENGTH,
  MAX_TEXT_LENGTH,
  MORE_TYPES,
  sentBubbleText,
  typeLabel,
} from './compose';
import { elapsed, formatPhone, hour, samePhone, thousands } from './format';
import { PlaygroundRequestError } from './http';
import { Chat, ResponseCard, WebhookCard } from './parts';

/** Releitura da conversa enquanto há mensagem na fila ou recém-enviada (status ao vivo). */
export const PLAYGROUND_POLL_MS = 2000;
/** Depois disso, o envio é "lento" e o texto ao lado do botão tranquiliza (folha S2). */
export const SLOW_SEND_MS = 2000;
/** Quanto tempo o cabeçalho caramelo da 1ª mensagem fica (o mesmo do Início). */
export const PLAYGROUND_CELEBRATION_MS = 8000;

const DOCS_FALLBACK = 'https://docs.zapet.dev';

export interface PlaygroundProps {
  readonly api: PlaygroundApi;
  /** Origem da API pública, para o código equivalente. */
  readonly apiOrigin: string;
  readonly now?: () => Date;
  readonly pollMs?: number;
  readonly slowMs?: number;
  readonly celebrationMs?: number;
}

interface Duplicate {
  readonly seconds: number | null;
}

function problemOf(body: unknown): {
  code: string | null;
  detail: string | null;
  hint: string | null;
} {
  const bag = typeof body === 'object' && body !== null ? (body as Record<string, unknown>) : {};
  const text = (value: unknown): string | null => (typeof value === 'string' ? value : null);
  return { code: text(bag.code), detail: text(bag.detail), hint: text(bag.hint) };
}

function messageIdOf(body: unknown): string | null {
  const id = (body as { id?: unknown } | null)?.id;
  return typeof id === 'string' ? id : null;
}

function firstUsable(instances: readonly PlaygroundInstance[]): string | null {
  return (instances.find((item) => item.connected) ?? instances[0])?.id ?? null;
}

export function Playground({
  api,
  apiOrigin,
  now = () => new Date(),
  pollMs = PLAYGROUND_POLL_MS,
  slowMs = SLOW_SEND_MS,
  celebrationMs = PLAYGROUND_CELEBRATION_MS,
}: PlaygroundProps) {
  const shell = useShell();
  const online = useOnline();
  const mode = shell.mode;
  const projectId =
    shell.projectId === ALL_PROJECTS
      ? (shell.workspace.projects[0]?.id ?? shell.projectId)
      : shell.projectId;
  const accountSuspended = shell.me.account?.tenant_status === 'suspended';

  const [setup, setSetup] = useState<PlaygroundSetup | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [instanceId, setInstanceId] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft>(() => emptyDraft());
  const [chatTo, setChatTo] = useState<string | null>(null);
  const [conversation, setConversation] = useState<Conversation | null>(null);
  const [exchange, setExchange] = useState<ApiExchange | null>(null);
  const [errorContext, setErrorContext] = useState<ErrorContext | null>(null);
  const [toError, setToError] = useState<string | null>(null);
  const [duplicate, setDuplicate] = useState<Duplicate | null>(null);
  const [sending, setSending] = useState(false);
  const [slow, setSlow] = useState(false);
  const [panelError, setPanelError] = useState<string | null>(null);
  const [suspendedByApi, setSuspendedByApi] = useState(false);
  const [party, setParty] = useState<string | null>(null);
  const [inbound, setInbound] = useState<SimulatedInbound | null>(null);
  const [simulating, setSimulating] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const sentBodies = useRef(new Map<string, SendBody>());
  const moreRef = useRef<HTMLDivElement | null>(null);
  const ids = {
    instance: useId(),
    to: useId(),
    toHint: useId(),
    text: useId(),
    url: useId(),
    caption: useId(),
    filename: useId(),
    lat: useId(),
    lng: useId(),
    place: useId(),
    address: useId(),
    cname: useId(),
    cphone: useId(),
    reaction: useId(),
    emoji: useId(),
    menu: useId(),
  };

  // Carga: instâncias do modo, destinatário padrão e se a 1ª mensagem já saiu.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `attempt` só dispara a nova tentativa.
  useEffect(() => {
    let current = true;
    setSetup(null);
    setLoadFailed(false);
    setExchange(null);
    setErrorContext(null);
    setInbound(null);
    setConversation(null);
    api.load(projectId, mode).then(
      (loaded) => {
        if (!current) return;
        setSetup(loaded);
        setInstanceId(firstUsable(loaded.instances));
        const to = loaded.ownPhone ? formatPhone(loaded.ownPhone) : '';
        setDraft(emptyDraft(to, loaded.firstMessageAt ? DEFAULT_TEXT : FIRST_MESSAGE_TEXT));
        setChatTo(loaded.ownPhone);
      },
      () => {
        if (current) setLoadFailed(true);
      },
    );
    return () => {
      current = false;
    };
  }, [api, projectId, mode, attempt]);

  // A conversa com o último destinatário; relê sozinha enquanto há status para avançar.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `refresh` só dispara a releitura.
  useEffect(() => {
    if (!instanceId || !chatTo) {
      setConversation(null);
      return;
    }
    let current = true;
    api.conversation(projectId, instanceId, chatTo).then(
      (loaded) => {
        if (!current) return;
        // A enviada desta sessão mostra o texto que a tela mandou (o sandbox só guarda o tipo).
        const messages = loaded.messages.map((message) => {
          const sent = sentBodies.current.get(message.id);
          const text = sent ? sentBubbleText(sent) : null;
          return text === null ? message : { ...message, text };
        });
        setConversation({ ...loaded, messages });
      },
      () => undefined,
    );
    return () => {
      current = false;
    };
  }, [api, projectId, instanceId, chatTo, refresh]);

  const pending = conversation?.messages.some(
    (message) => message.status === 'queued' || message.status === 'sent',
  );
  // biome-ignore lint/correctness/useExhaustiveDependencies: cada conversa nova arma a próxima releitura.
  useEffect(() => {
    if (!pending) return;
    const timer = setTimeout(() => setRefresh((value) => value + 1), pollMs);
    return () => clearTimeout(timer);
  }, [pending, pollMs, conversation]);

  useEffect(() => {
    if (!party) return;
    const timer = setTimeout(() => setParty(null), celebrationMs);
    return () => clearTimeout(timer);
  }, [party, celebrationMs]);

  useEffect(() => {
    if (!sending) {
      setSlow(false);
      return;
    }
    const timer = setTimeout(() => setSlow(true), slowMs);
    return () => clearTimeout(timer);
  }, [sending, slowMs]);

  // "Mais tipos" fecha com Esc e com clique fora.
  useEffect(() => {
    if (!moreOpen) return;
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setMoreOpen(false);
    };
    const onClick = (event: MouseEvent): void => {
      if (!moreRef.current?.contains(event.target as Node)) setMoreOpen(false);
    };
    document.addEventListener('keydown', onKey);
    document.addEventListener('mousedown', onClick);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('mousedown', onClick);
    };
  }, [moreOpen]);

  const instance = setup?.instances.find((item) => item.id === instanceId) ?? null;
  const composed = useMemo(() => compose(draft), [draft]);
  const snippets = useMemo(
    () =>
      codeSnippets(
        composed.body,
        {
          apiOrigin,
          docsUrl: externalLinks.docs ?? DOCS_FALLBACK,
          instanceId: instanceId ?? 'inst_...',
        },
        errorContext,
      ),
    [composed.body, apiOrigin, instanceId, errorContext],
  );

  const update = useCallback(<K extends keyof Draft>(key: K, value: Draft[K]): void => {
    setDraft((previous) => ({ ...previous, [key]: value }));
    if (key === 'to') setToError(null);
    setDuplicate(null);
  }, []);
  const onText =
    (key: keyof Draft) =>
    (event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>): void =>
      update(key, event.target.value as never);

  function chooseType(type: ComposerType): void {
    update('type', type);
    setMoreOpen(false);
  }

  async function send(body: SendBody): Promise<void> {
    if (!instanceId || !setup) return;
    setSending(true);
    setPanelError(null);
    setDuplicate(null);
    setToError(null);
    try {
      const result = await api.send(projectId, instanceId, body);
      setExchange(result);
      const problem = problemOf(result.body);
      if (result.status >= 400) {
        setErrorContext({ body, status: result.status, response: result.body });
        if (problem.code === 'invalid_phone') setToError(problem.hint ?? problem.detail);
        if (problem.code === 'account_suspended') setSuspendedByApi(true);
        if (problem.code === 'instance_disconnected') {
          const at = now().toISOString();
          setSetup(
            (previous) =>
              previous && {
                ...previous,
                instances: previous.instances.map((item) =>
                  item.id === instanceId ? { ...item, connected: false, disconnectedAt: at } : item,
                ),
              },
          );
        }
        return;
      }
      setErrorContext(null);
      const id = messageIdOf(result.body);
      if (result.duplicateOf) {
        const original = conversation?.messages.find((item) => item.id === result.duplicateOf);
        const seconds = original
          ? Math.max(0, Math.round((now().getTime() - new Date(original.at).getTime()) / 1000))
          : null;
        setDuplicate({ seconds });
        return;
      }
      if (id) sentBodies.current.set(id, body);
      if (setup.firstMessageAt === null) {
        const at = now().toISOString();
        setParty(elapsed(setup.startedAt, at) ?? '');
        setSetup({ ...setup, firstMessageAt: at });
      }
      setChatTo(body.to);
      setRefresh((value) => value + 1);
    } catch (error) {
      setPanelError(
        error instanceof PlaygroundRequestError && error.status === 401
          ? 'Sua sessão expirou. Entre de novo para enviar.'
          : 'Não conseguimos falar com o Zapet. Confira a internet e tente de novo.',
      );
    } finally {
      setSending(false);
    }
  }

  async function simulate(): Promise<void> {
    if (!instanceId || !chatTo) return;
    setSimulating(true);
    setPanelError(null);
    try {
      const result = await api.simulateInbound(projectId, instanceId, chatTo);
      setInbound(result);
      setRefresh((value) => value + 1);
    } catch {
      setPanelError('Não conseguimos simular a mensagem. Tente de novo.');
    } finally {
      setSimulating(false);
    }
  }

  const suspended = (accountSuspended && mode === 'live') || suspendedByApi;
  const firstTime = setup?.firstMessageAt === null;
  const subtitle =
    mode === 'live'
      ? 'Mensagens enviadas daqui são reais e chegam no WhatsApp do destinatário.'
      : firstTime
        ? 'Mande sua primeira mensagem. Depois copie o código para o seu app.'
        : 'Monte uma mensagem, envie e veja o código que faz a mesma coisa.';

  const head =
    party !== null ? (
      <div className="head party" role="status">
        <img
          src={comemorando}
          alt=""
          width={mascot.comemorando.width}
          height={mascot.comemorando.height}
        />
        <div>
          <h2>{party ? `Primeira mensagem enviada em ${party}!` : 'Primeira mensagem enviada!'}</h2>
          <p>Copie o código ao lado para fazer o mesmo no seu app.</p>
        </div>
      </div>
    ) : (
      <div className="head">
        <div>
          <h2>Playground</h2>
          <p>{subtitle}</p>
        </div>
        <div className="ha">
          {externalLinks.docs ? (
            <a className="btn gho" href={externalLinks.docs} target="_blank" rel="noreferrer">
              <Icon name="book" />
              Ver na documentação
            </a>
          ) : null}
        </div>
      </div>
    );

  const banner = suspended ? (
    <div className="banner err" role="alert">
      <span className="bt">
        <b>API pausada por falta de pagamento.</b> O playground volta a enviar assim que o pagamento
        cair.
      </span>
      <span className="ba">
        <Link className="btn dan sm" to={paths.conta}>
          Pagar fatura
        </Link>
      </span>
    </div>
  ) : null;

  if (loadFailed) {
    return (
      <div className="playground">
        {head}
        <div className="card pg-panel-err" role="alert">
          <h3>Não conseguimos abrir o Playground.</h3>
          <p>Confira a internet e tente de novo. Nada foi enviado.</p>
          <button
            type="button"
            className="btn sec sm"
            onClick={() => setAttempt((value) => value + 1)}
          >
            Tentar de novo
          </button>
        </div>
      </div>
    );
  }

  if (!setup) {
    return (
      <div className="playground">
        {head}
        <div className="pg" role="status" aria-label="Carregando o Playground">
          <div className="stack">
            <div className="card" aria-busy="true">
              <div className="sk pg-sk-title" />
              {[0, 1, 2].map((index) => (
                <div key={index}>
                  <div className="sk pg-sk-label" />
                  <div className="sk pg-sk-input" />
                </div>
              ))}
              <div className="sk pg-sk-area" />
              <div className="sk pg-sk-btn" />
            </div>
          </div>
          <div className="stack">
            <div className="card" aria-busy="true">
              <div className="sk pg-sk-head" />
              <div className="pg-sk-chat">
                <div className="sk pg-sk-bub" />
                <div className="sk pg-sk-bub out" />
                <div className="sk pg-sk-bub short" />
                <div className="sk pg-sk-bub out tall" />
              </div>
            </div>
          </div>
        </div>
      </div>
    );
  }

  if (setup.instances.length === 0) {
    return (
      <div className="playground">
        {head}
        {banner}
        <div className="card pg-panel-err">
          <h3>
            {mode === 'live'
              ? 'Você ainda não tem instância de produção.'
              : 'Crie uma instância de teste para usar o Playground.'}
          </h3>
          <p>
            {mode === 'live'
              ? 'Conecte um número em Instâncias e volte aqui para enviar de verdade.'
              : 'Ela nasce conectada, com um número simulado, e leva um clique.'}
          </p>
          <Link className="btn pri sm" to={paths.instancias}>
            Ir para Instâncias
          </Link>
        </div>
      </div>
    );
  }

  const disconnected = instance !== null && !instance.connected;
  const locked = LOCKED_TYPES.includes(draft.type);
  const blocked = !online || suspended || disconnected || composed.missing !== null || !instance;
  const isMore = MORE_TYPES.some((option) => option.id === draft.type);
  const own = samePhone(draft.to, setup.ownPhone);
  const sendLabel =
    mode === 'live' ? 'Enviar de verdade' : firstTime ? 'Enviar minha 1ª mensagem' : 'Enviar';
  const note = !online
    ? 'Sem conexão. Seu rascunho está salvo.'
    : suspended
      ? 'Pausado até o pagamento'
      : sending && slow
        ? 'Ainda enviando… o WhatsApp está demorando para responder.'
        : composed.missing && !locked && !disconnected
          ? composed.missing
          : mode === 'live' && instance?.phone
            ? `Sai do número ${formatPhone(instance.phone)}`
            : null;
  const toHint =
    toError ??
    (setup.ownPhone && own
      ? mode === 'live'
        ? 'Seu WhatsApp do cadastro. A mensagem chega no seu celular.'
        : 'Seu WhatsApp do cadastro. No modo teste, só ele recebe de verdade.'
      : mode === 'test'
        ? 'No modo teste, só o seu WhatsApp do cadastro recebe de verdade; outros números ficam simulados.'
        : 'DDD + número, ex.: 11 99999-9999, ou +DDI para outros países.');
  const contact = conversation?.contact ?? null;
  const contactIsOwn = contact !== null && contact.phone === setup.ownPhone;
  const textLength = [...draft.text].length;
  const reactable = (conversation?.messages ?? []).filter((message) => message.status !== 'failed');

  return (
    <div className="playground">
      {head}
      {banner}
      {panelError && (
        <div className="banner err" role="alert">
          <span className="bt">{panelError}</span>
        </div>
      )}
      <div className="pg">
        <div className="stack">
          <section className="card" aria-labelledby={`${ids.instance}-h`}>
            <div className="card-h">
              <h3 id={`${ids.instance}-h`}>Mensagem</h3>
            </div>
            <form
              className="pg-form"
              onSubmit={(event) => {
                event.preventDefault();
                if (!blocked && !sending && composed.body) void send(composed.body);
              }}
            >
              <div className="field">
                <label htmlFor={ids.instance}>Instância</label>
                <div className="pg-select">
                  <span className={instance?.connected ? 'dot on' : 'dot off'} />
                  <select
                    id={ids.instance}
                    className="inp sel"
                    value={instanceId ?? ''}
                    onChange={(event) => {
                      setInstanceId(event.target.value);
                      setExchange(null);
                      setErrorContext(null);
                      setInbound(null);
                    }}
                  >
                    {setup.instances.map((item) => (
                      <option key={item.id} value={item.id}>
                        {item.name}
                        {item.connected ? '' : ' (desconectada)'}
                      </option>
                    ))}
                  </select>
                  <span className="chev">
                    <Icon name="chev" />
                  </span>
                </div>
                {disconnected && (
                  <div className="inline-err" role="alert">
                    <Icon name="alert" />
                    {instance?.disconnectedAt
                      ? `Desconectou às ${hour(instance.disconnectedAt)}.`
                      : 'Instância desconectada.'}
                    <Link to={paths.instancias}>Reconectar</Link>
                  </div>
                )}
              </div>

              <div className="field">
                <label htmlFor={ids.to}>Para</label>
                <div className="pg-with-end">
                  <input
                    id={ids.to}
                    className={toError ? 'inp mono e' : 'inp mono'}
                    value={draft.to}
                    inputMode="tel"
                    autoComplete="off"
                    placeholder="11 99999-9999"
                    aria-invalid={toError ? true : undefined}
                    aria-describedby={ids.toHint}
                    onChange={onText('to')}
                  />
                  {own && !toError && <span className="end">você</span>}
                </div>
                <div id={ids.toHint} className={toError ? 'hint err' : 'hint'}>
                  {toHint}
                </div>
              </div>

              <fieldset className="field pg-fieldset">
                <legend className="pg-label">Tipo</legend>
                <div className="chips">
                  {MAIN_TYPES.map((option) => (
                    <button
                      key={option.id}
                      type="button"
                      className={draft.type === option.id ? 'chip s' : 'chip'}
                      aria-pressed={draft.type === option.id}
                      onClick={() => chooseType(option.id)}
                    >
                      <Icon name={option.icon} />
                      {option.label}
                    </button>
                  ))}
                  <div className="pg-more" ref={moreRef}>
                    <button
                      type="button"
                      className={isMore ? 'chip s' : 'chip'}
                      aria-haspopup="menu"
                      aria-expanded={moreOpen}
                      aria-controls={moreOpen ? ids.menu : undefined}
                      onClick={() => setMoreOpen((open) => !open)}
                    >
                      {isMore ? typeLabel(draft.type) : 'Mais tipos'}
                      <Icon name="chev" />
                    </button>
                    {moreOpen && (
                      <div className="menu" id={ids.menu} role="menu">
                        {MORE_TYPES.map((option) => (
                          <button
                            key={option.id}
                            type="button"
                            role="menuitem"
                            className="mi"
                            onClick={() => chooseType(option.id)}
                          >
                            <Icon name={option.icon} />
                            {option.label}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              </fieldset>

              {draft.type === 'text' && (
                <div className="field">
                  <label htmlFor={ids.text}>Mensagem</label>
                  <textarea
                    id={ids.text}
                    className="inp ta"
                    value={draft.text}
                    maxLength={MAX_TEXT_LENGTH}
                    rows={4}
                    onChange={onText('text')}
                  />
                  <span className={textLength >= MAX_TEXT_LENGTH ? 'count max' : 'count'}>
                    {thousands(textLength)} / {thousands(MAX_TEXT_LENGTH)}
                  </span>
                </div>
              )}

              {(['image', 'video', 'audio', 'document', 'sticker'] as ComposerType[]).includes(
                draft.type,
              ) && (
                <div className="field">
                  <label
                    htmlFor={ids.url}
                  >{`Link ${draft.type === 'image' ? 'da imagem' : 'do arquivo'}`}</label>
                  <input
                    id={ids.url}
                    className="inp mono"
                    value={draft.url}
                    inputMode="url"
                    placeholder="https://"
                    onChange={onText('url')}
                  />
                  <div className="hint">
                    URL https pública, até 16 MB. Envio de arquivo do computador chega depois.
                  </div>
                </div>
              )}
              {draft.type === 'document' && (
                <div className="field">
                  <label htmlFor={ids.filename}>Nome do arquivo</label>
                  <input
                    id={ids.filename}
                    className="inp"
                    value={draft.filename}
                    placeholder="orcamento.pdf"
                    onChange={onText('filename')}
                  />
                </div>
              )}
              {(['image', 'video', 'document'] as ComposerType[]).includes(draft.type) && (
                <div className="field">
                  <label htmlFor={ids.caption}>
                    Legenda <span className="pg-opt">· opcional</span>
                  </label>
                  <input
                    id={ids.caption}
                    className="inp"
                    value={draft.caption}
                    maxLength={MAX_CAPTION_LENGTH}
                    onChange={onText('caption')}
                  />
                </div>
              )}
              {draft.type === 'audio' && (
                <label className="pg-check">
                  <input
                    type="checkbox"
                    checked={draft.voice}
                    onChange={(event) => update('voice', event.target.checked)}
                  />
                  Mandar como mensagem de voz (gravada na hora)
                </label>
              )}
              {draft.type === 'location' && (
                <>
                  <div className="pg-two">
                    <div className="field">
                      <label htmlFor={ids.lat}>Latitude</label>
                      <input
                        id={ids.lat}
                        className="inp mono"
                        value={draft.latitude}
                        inputMode="decimal"
                        placeholder="-23.5614"
                        onChange={onText('latitude')}
                      />
                    </div>
                    <div className="field">
                      <label htmlFor={ids.lng}>Longitude</label>
                      <input
                        id={ids.lng}
                        className="inp mono"
                        value={draft.longitude}
                        inputMode="decimal"
                        placeholder="-46.6559"
                        onChange={onText('longitude')}
                      />
                    </div>
                  </div>
                  <div className="field">
                    <label htmlFor={ids.place}>
                      Nome do lugar <span className="pg-opt">· opcional</span>
                    </label>
                    <input
                      id={ids.place}
                      className="inp"
                      value={draft.placeName}
                      onChange={onText('placeName')}
                    />
                  </div>
                  <div className="field">
                    <label htmlFor={ids.address}>
                      Endereço <span className="pg-opt">· opcional</span>
                    </label>
                    <input
                      id={ids.address}
                      className="inp"
                      value={draft.address}
                      onChange={onText('address')}
                    />
                  </div>
                </>
              )}
              {draft.type === 'contact' && (
                <div className="pg-two">
                  <div className="field">
                    <label htmlFor={ids.cname}>Nome do contato</label>
                    <input
                      id={ids.cname}
                      className="inp"
                      value={draft.contactName}
                      onChange={onText('contactName')}
                    />
                  </div>
                  <div className="field">
                    <label htmlFor={ids.cphone}>Telefone do contato</label>
                    <input
                      id={ids.cphone}
                      className="inp mono"
                      value={draft.contactPhone}
                      inputMode="tel"
                      onChange={onText('contactPhone')}
                    />
                  </div>
                </div>
              )}
              {draft.type === 'reaction' && (
                <div className="pg-two">
                  <div className="field">
                    <label htmlFor={ids.reaction}>Mensagem</label>
                    <div className="pg-select">
                      <select
                        id={ids.reaction}
                        className="inp sel"
                        value={draft.messageId}
                        onChange={(event) => update('messageId', event.target.value)}
                      >
                        <option value="">
                          {reactable.length ? 'Escolha uma mensagem' : 'Nenhuma mensagem ainda'}
                        </option>
                        {reactable.map((message) => (
                          <option key={message.id} value={message.id}>
                            {message.text.length > 40
                              ? `${message.text.slice(0, 40)}…`
                              : message.text}
                          </option>
                        ))}
                      </select>
                      <span className="chev">
                        <Icon name="chev" />
                      </span>
                    </div>
                  </div>
                  <div className="field">
                    <label htmlFor={ids.emoji}>Emoji</label>
                    <input
                      id={ids.emoji}
                      className="inp"
                      value={draft.emoji}
                      onChange={onText('emoji')}
                    />
                  </div>
                </div>
              )}
              {locked && (
                <div className="inline-warn">
                  <Icon name="lock" />
                  <span>
                    <b>{typeLabel(draft.type)} ainda não está liberado.</b> Abre depois da
                    confirmação no WhatsApp real. Por enquanto, use texto, mídia, localização,
                    contato ou reação.
                  </span>
                </div>
              )}

              <div className="acts">
                <button
                  type="submit"
                  className={`btn pri${sending ? ' l' : ''}${blocked ? ' d' : ''}`}
                  disabled={blocked}
                  aria-busy={sending || undefined}
                >
                  <Icon name="send" />
                  {sendLabel}
                  {sending && <span className="sp" />}
                </button>
                {note && <span className="note">{note}</span>}
              </div>
              {duplicate && (
                <div className="inline-warn" role="status">
                  <Icon name="alert" />
                  <span>
                    <b>
                      {duplicate.seconds === null
                        ? 'Mensagem igual enviada agora há pouco, não reenviamos.'
                        : `Mensagem igual enviada há ${duplicate.seconds} s, não reenviamos.`}
                    </b>{' '}
                    Isso evita mensagens em dobro quando o app repete a chamada. Mude o texto ou
                    espere 10 s.
                  </span>
                </div>
              )}
            </form>
          </section>

          <section className="card" aria-label="O mesmo, em código">
            <div className="card-h">
              <h3>O mesmo, em código</h3>
              <small>atualiza enquanto você digita</small>
            </div>
            <CodeBlock label="O mesmo envio, em código" snippets={snippets} />
          </section>
        </div>

        <div className="stack">
          <section className="card" aria-label="Conversa">
            <div className="convo-h">
              <span className="pic">
                <Icon name="user" />
              </span>
              <div className="pg-who">
                <b>{contact ? (contact.name ?? formatPhone(contact.phone)) : 'Conversa'}</b>
                <span>
                  {contact
                    ? contact.name
                      ? `${contactIsOwn ? 'Você · ' : ''}${formatPhone(contact.phone)}`
                      : 'sem nome no WhatsApp'
                    : 'Envie para ver a conversa aqui'}
                </span>
              </div>
              {mode === 'test' && (
                <button
                  type="button"
                  className={`btn sec sm${simulating ? ' l' : ''}`}
                  disabled={!contact || disconnected || !online || simulating}
                  onClick={() => void simulate()}
                >
                  Simular mensagem recebida
                  {simulating && <span className="sp" />}
                </button>
              )}
            </div>
            <div className="chat pg-chat" aria-live="polite">
              <Chat
                messages={conversation?.messages ?? []}
                now={now()}
                canRetry={(id) => sentBodies.current.has(id)}
                onRetry={(id) => {
                  const body = sentBodies.current.get(id);
                  if (body && !blocked && !sending) void send(body);
                }}
              />
            </div>
          </section>
          {inbound && <WebhookCard inbound={inbound} />}
          <ResponseCard exchange={exchange} />
        </div>
      </div>
    </div>
  );
}
