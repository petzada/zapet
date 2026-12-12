// Início (design/telas/inicio.html, quadros 01 a 04 e folha S2): o checklist de 5 passos,
// personalizado pela ferramenta do 1º acesso (D-32), com as três portas da D-03.
// Os passos avançam com os eventos do sandbox que chegam por `api.subscribe`. O passo 5 (F3-22,
// D-81) cria a key de produção, entrega o prompt de troca e copia o webhook; ele só conclui com a
// 1ª chamada real com `zp_live_`, que também chega por `api.subscribe`.
import { mascot } from '@zapet/ui';
import comemorando from '@zapet/ui/mascote/comemorando.webp';
import espiando from '@zapet/ui/mascote/espiando.webp';
import preocupado from '@zapet/ui/mascote/preocupado.webp';
import {
  type FormEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
} from 'react';
import { Link } from 'react-router';
import { getAnswers } from '../auth';
import { ALL_PROJECTS, externalLinks, Icon, paths, useShell } from '../shell';
import {
  doneCount,
  type InicioApi,
  type InicioSnapshot,
  STEP_IDS,
  type StepDone,
  type StepId,
  type TestInstance,
} from './api';
import { CodeBlock } from './CodeBlock';
import {
  DEFAULT_TOOL,
  INSTANCE_PLACEHOLDER,
  instanceNameProblem,
  MAX_INSTANCE_NAME_LENGTH,
  type ToolContent,
  toolContent,
  webhookUrlProblem,
} from './content';
import { elapsed, firstName, hour, when } from './format';
import { InicioRequestError } from './http';

/** Quanto tempo o cabeçalho fica em celebração antes de voltar ao normal (DESIGN.md). */
export const CELEBRATION_MS = 8000;
/** Quanto tempo o toast do agente fica na tela. */
export const TOAST_MS = 8000;
/** O guia pulado fica guardado neste navegador até a pessoa retomar. */
export const SKIPPED_STORAGE_KEY = 'zapet-inicio-guide-skipped';
/** O card "Tudo pronto" (5 de 5) aparece uma vez: fechado, fica guardado neste navegador. */
export const COMPLETE_STORAGE_KEY = 'zapet-inicio-complete-seen';

const TOTAL = STEP_IDS.length;
const CLOCK_TICK_MS = 30_000;

const TITLES: Record<StepId, string> = {
  instance: 'Criar instância de teste',
  first_message: 'Enviar a 1ª mensagem',
  first_webhook: 'Receber o 1º webhook',
  real_number: 'Conectar seu número real',
  production: 'Levar seu app para produção',
};

export interface InicioProps {
  readonly api: InicioApi;
  /** Origem pública da API, como aparece nos trechos de código (vem da `VITE_API_URL`). */
  readonly apiOrigin: string;
  /** Relógio injetável, para os testes. */
  readonly now?: () => Date;
  readonly celebrationMs?: number;
  readonly toastMs?: number;
}

function readFlag(key: string): boolean {
  try {
    return globalThis.localStorage?.getItem(key) === '1';
  } catch {
    return false;
  }
}

function writeFlag(key: string, on: boolean): void {
  try {
    if (on) globalThis.localStorage?.setItem(key, '1');
    else globalThis.localStorage?.removeItem(key);
  } catch {
    // Storage bloqueado: vale só para esta página.
  }
}

/**
 * O que dizer quando uma chamada falha: o próximo passo que a API mandou (`hint` do
 * problem+json), ou o que aconteceu (`detail`). Sem resposta da API, o texto da tela.
 */
function problemText(error: unknown, fallback: string): string {
  if (error instanceof InicioRequestError) return error.hint ?? error.detail ?? fallback;
  return fallback;
}

/** Os textos da API marcam código com crases: na tela viram `<code>`. */
function withCode(text: string): ReactNode {
  let offset = 0;
  return text.split('`').map((part, index) => {
    const start = offset;
    offset += part.length + 1;
    return index % 2 === 1 ? <code key={start}>{part}</code> : part;
  });
}

/** O passo aberto: o primeiro que falta, na ordem sugerida. */
function currentStep(snapshot: InicioSnapshot): StepId | null {
  return STEP_IDS.find((id) => !snapshot.steps[id]) ?? null;
}

interface AgentToast {
  readonly agent: string | null;
  readonly at: string;
}

export function Inicio({
  api,
  apiOrigin,
  now = () => new Date(),
  celebrationMs,
  toastMs,
}: InicioProps) {
  const shell = useShell();
  const projectId =
    shell.projectId === ALL_PROJECTS
      ? (shell.workspace.projects[0]?.id ?? shell.projectId)
      : shell.projectId;

  const [snapshot, setSnapshot] = useState<InicioSnapshot | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  // O segredo do webhook só vem na resposta que cria o endpoint: fica aqui até "Já copiei".
  const [secret, setSecret] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [party, setParty] = useState<StepDone | null>(null);
  const [toast, setToast] = useState<AgentToast | null>(null);
  const [skipped, setSkipped] = useState(() => readFlag(SKIPPED_STORAGE_KEY));
  const [completeSeen, setCompleteSeen] = useState(() => readFlag(COMPLETE_STORAGE_KEY));
  const [, setTick] = useState(0);
  const previous = useRef<InicioSnapshot | null>(null);
  const [content] = useState<ToolContent>(() =>
    toolContent(getAnswers()?.tool ?? DEFAULT_TOOL, apiOrigin),
  );

  /** Guarda o retrato novo e, se a 1ª mensagem acabou de sair, comemora. */
  const apply = useCallback((next: InicioSnapshot): void => {
    const before = previous.current;
    const sent = next.steps.first_message;
    if (before && !before.steps.first_message && sent) {
      setParty(sent);
      if (sent.via === 'mcp') setToast({ agent: sent.agent ?? null, at: sent.at });
    }
    previous.current = next;
    setSnapshot(next);
  }, []);

  // `attempt` entra para o "Tentar de novo" refazer a carga.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `attempt` só dispara a nova tentativa.
  useEffect(() => {
    let current = true;
    previous.current = null;
    setSnapshot(null);
    setFailed(null);
    setSecret(null);
    api.load(projectId).then(
      (loaded) => {
        if (current) apply(loaded);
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
    const unsubscribe = api.subscribe(projectId, (next) => {
      // Evento antes da 1ª carga: a carga já traz o estado inteiro.
      if (current && previous.current) apply(next);
    });
    return () => {
      current = false;
      unsubscribe();
    };
  }, [api, projectId, apply, attempt]);

  useEffect(() => {
    if (!party) return;
    const timer = setTimeout(() => setParty(null), celebrationMs ?? CELEBRATION_MS);
    return () => clearTimeout(timer);
  }, [party, celebrationMs]);

  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), toastMs ?? TOAST_MS);
    return () => clearTimeout(timer);
  }, [toast, toastMs]);

  // "há 3 min" anda sozinho enquanto a tela fica aberta.
  useEffect(() => {
    const timer = setInterval(() => setTick((tick) => tick + 1), CLOCK_TICK_MS);
    return () => clearInterval(timer);
  }, []);

  function skip(next: boolean): void {
    writeFlag(SKIPPED_STORAGE_KEY, next);
    setSkipped(next);
  }

  function closeComplete(): void {
    writeFlag(COMPLETE_STORAGE_KEY, true);
    setCompleteSeen(true);
  }

  if (failed !== null) {
    return (
      <div className="inicio">
        <div className="head">
          <div>
            <h2>Vamos colocar seu WhatsApp no ar</h2>
          </div>
        </div>
        <div className="cols">
          <div className="stack">
            <div className="card panel-err" role="alert">
              <img
                src={preocupado}
                alt=""
                width={mascot.preocupado.width}
                height={mascot.preocupado.height}
              />
              <h3>Não conseguimos carregar seus primeiros passos</h3>
              <p>{withCode(failed)}</p>
              <button
                type="button"
                className="btn sec sm"
                onClick={() => setAttempt((count) => count + 1)}
              >
                Tentar de novo
              </button>
            </div>
          </div>
          <div className="stack">
            <Doors content={content} />
          </div>
        </div>
      </div>
    );
  }

  if (!snapshot) return <Loading />;

  const done = doneCount(snapshot);
  const left = TOTAL - done;
  const name = firstName(shell.me.user.name);
  const instance = snapshot.instances[0] ?? null;
  // Folha S2, "Checklist completo": só depois da 1ª chamada com `zp_live_`, uma vez.
  const showComplete = left === 0 && !completeSeen && !skipped;

  return (
    <div className="inicio">
      {party ? (
        <div className="head party" role="status">
          <img
            src={comemorando}
            alt=""
            width={mascot.comemorando.width}
            height={mascot.comemorando.height}
          />
          <div>
            <h2>{partyTitle(snapshot, party)}</h2>
            <p>
              {snapshot.firstMessageDelivery === 'real'
                ? 'Olhe seu WhatsApp: ela chegou de verdade. Agora vamos fazer seu app ouvir.'
                : 'Ela saiu pela instância de teste. Agora vamos fazer seu app ouvir.'}
            </p>
          </div>
        </div>
      ) : skipped ? (
        <div className="head">
          <div>
            <h2>{name ? `Oi, ${name}!` : 'Início'}</h2>
            <p>
              {left === 0
                ? 'Você concluiu os primeiros passos.'
                : `O guia está guardado. ${left === 1 ? 'Falta 1 passo' : `Faltam ${left} passos`} para seu app conversar no WhatsApp.`}
            </p>
          </div>
          {left > 0 && (
            <div className="ha">
              <button type="button" className="btn sec" onClick={() => skip(false)}>
                Retomar o guia
              </button>
            </div>
          )}
        </div>
      ) : (
        <div className="head">
          <div>
            <h2>
              {done === 0 && name
                ? `Oi, ${name}! Vamos colocar seu WhatsApp no ar`
                : 'Vamos colocar seu WhatsApp no ar'}
            </h2>
            <p>
              {done === 0
                ? `São ${TOTAL} passos. A maioria das pessoas manda a 1ª mensagem em menos de 5 minutos.`
                : left === 0
                  ? 'Você concluiu os primeiros passos.'
                  : `${left === 1 ? 'Falta 1 passo' : `Faltam ${left} passos`} para seu app conversar no WhatsApp.`}
            </p>
          </div>
          {/* Com os 5 passos feitos, não há guia para pular. */}
          {left > 0 && (
            <div className="ha">
              <button type="button" className="btn gho" onClick={() => skip(true)}>
                Pular o guia
              </button>
            </div>
          )}
        </div>
      )}
      <div className="cols">
        {/* O mascote espia o card; na celebração ele já está no cabeçalho (um por tela). */}
        <div className={party || skipped || showComplete ? 'stack' : 'stack lift'}>
          {showComplete ? (
            <Complete onClose={closeComplete} />
          ) : (
            <section className="card" aria-label="Primeiros passos">
              {!party && !skipped && (
                <img
                  className="peek"
                  src={espiando}
                  alt=""
                  width={mascot.espiando.width}
                  height={mascot.espiando.height}
                />
              )}
              <div className="card-h">
                <h3>Primeiros passos</h3>
                <small>{`${done} de ${TOTAL}`}</small>
              </div>
              <div
                className="progress"
                role="progressbar"
                aria-label="Passos concluídos"
                aria-valuemin={0}
                aria-valuemax={TOTAL}
                aria-valuenow={done}
                aria-valuetext={`${done} de ${TOTAL}`}
              >
                {STEP_IDS.map((id, index) => (
                  <i key={id} className={index < done ? 'on' : undefined} />
                ))}
              </div>
              {!skipped && (
                <Steps
                  api={api}
                  projectId={projectId}
                  snapshot={snapshot}
                  instance={instance}
                  content={content}
                  now={now()}
                  onChange={apply}
                  secret={secret}
                  onSecret={setSecret}
                />
              )}
              {/* Com o passo aberto, o segredo aparece dentro dele. */}
              {secret !== null && (skipped || currentStep(snapshot) !== 'first_webhook') && (
                <SecretReveal
                  title="Segredo do webhook"
                  secret={secret}
                  onDone={() => setSecret(null)}
                />
              )}
            </section>
          )}
        </div>
        <div className="stack">
          <Instances snapshot={snapshot} />
          <Doors content={content} />
        </div>
      </div>
      {toast && (
        <div className="toasts">
          <div className="toast" role="status">
            <span className="tic ok">
              <Icon name="check" />
            </span>
            <div className="tb">
              <b>Seu agente enviou a 1ª mensagem</b>
              <span>
                {toast.agent
                  ? `O ${toast.agent} usou o MCP do Zapet às ${hour(toast.at)}.`
                  : `Ele usou o MCP do Zapet às ${hour(toast.at)}.`}
              </span>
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

function partyTitle(snapshot: InicioSnapshot, sent: StepDone): string {
  const took = elapsed(snapshot.startedAt, sent.at);
  return took ? `Primeira mensagem enviada em ${took}!` : 'Primeira mensagem enviada!';
}

/** Quadro 04: esqueletos no formato final. */
function Loading() {
  const row = (width: string) => (
    <div className="sk-row">
      <div className="sk round" />
      <div className={`sk ${width}`} />
    </div>
  );
  return (
    <div className="inicio">
      <div className="head" aria-busy="true">
        <div className="grow">
          <div className="sk title w46" />
          <div className="sk w34" />
        </div>
      </div>
      <div className="cols">
        <div className="stack">
          <section className="card" aria-busy="true" aria-label="Carregando os primeiros passos">
            <div className="card-h">
              <div className="sk h3 w30" />
              <div className="sk w10" />
            </div>
            <div className="sk line" />
            {row('w50')}
            {row('w44')}
            {row('w62')}
            <div className="sk block" />
            {row('w56')}
          </section>
        </div>
        <div className="stack">
          <div className="card" aria-busy="true">
            <div className="card-h">
              <div className="sk h3 w40" />
            </div>
            {row('w80')}
          </div>
          <div className="card" aria-busy="true">
            <div className="card-h">
              <div className="sk h3 w46" />
            </div>
            {row('w70')}
            {row('w62')}
            {row('w56')}
          </div>
        </div>
      </div>
    </div>
  );
}

interface StepsProps {
  readonly api: InicioApi;
  readonly projectId: string;
  readonly snapshot: InicioSnapshot;
  readonly instance: TestInstance | null;
  readonly content: ToolContent;
  readonly now: Date;
  readonly onChange: (snapshot: InicioSnapshot) => void;
  /** Segredo do webhook recém-criado, enquanto a pessoa não disse que copiou. */
  readonly secret: string | null;
  readonly onSecret: (secret: string | null) => void;
}

function Steps(props: StepsProps) {
  const { snapshot, content, now } = props;
  const current = currentStep(snapshot);

  const hints: Record<StepId, string> = {
    instance: 'Uns 10 segundos',
    first_message: content.sendHint,
    first_webhook: 'Seu app passa a receber as mensagens',
    real_number: 'Começa o trial de 7 dias. Pede cartão ou PIX.',
    production: 'Troca a key e o id de teste pelos de produção.',
  };

  return (
    <ol className="steps">
      {STEP_IDS.map((id) => {
        const done = snapshot.steps[id];
        if (done) {
          return (
            <li key={id} className="step done">
              <div className="ck done">
                <Icon name="check" label="Concluído" />
              </div>
              <div className="tx">
                <b>{TITLES[id]}</b>
              </div>
              <span className="when">{doneWhen(done, now)}</span>
            </li>
          );
        }
        const isCurrent = id === current;
        if (isCurrent && id === 'instance') return <CreateInstanceStep key={id} {...props} />;
        if (isCurrent && id === 'first_message') return <FirstMessageStep key={id} {...props} />;
        if (isCurrent && id === 'first_webhook') return <FirstWebhookStep key={id} {...props} />;
        if (isCurrent && id === 'production') return <ProductionStep key={id} {...props} />;
        return (
          <li
            key={id}
            className={isCurrent ? 'step now' : 'step'}
            aria-current={isCurrent ? 'step' : undefined}
          >
            <div className={isCurrent ? 'ck now' : 'ck'} />
            <div className="tx">
              <b>{TITLES[id]}</b>
              <span>{hints[id]}</span>
            </div>
            {/* Liberado desde o começo: a ordem é só sugerida (DESIGN.md). */}
            {id === 'real_number' && (
              <span className="act">
                <Link className={isCurrent ? 'btn pri sm' : 'btn sec sm'} to={paths.instancias}>
                  Conectar
                </Link>
              </span>
            )}
          </li>
        );
      })}
    </ol>
  );
}

function doneWhen(done: StepDone, now: Date): string {
  const text = when(done.at, now);
  if (done.via !== 'mcp') return text;
  return done.agent ? `${text}, pelo ${done.agent} (MCP)` : `${text}, pelo seu agente (MCP)`;
}

function OpenStep({
  id,
  hint,
  children,
}: {
  readonly id: StepId;
  readonly hint?: string;
  readonly children: ReactNode;
}) {
  return (
    <li className="step now open" aria-current="step">
      <div className="ck now" />
      <div className="tx">
        <b>{TITLES[id]}</b>
        {hint && <span>{hint}</span>}
      </div>
      <div className="body">{children}</div>
    </li>
  );
}

function CreateInstanceStep({ api, projectId, onChange }: StepsProps) {
  const [name, setName] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const fieldId = useId();
  const hintId = useId();

  async function submit(event: FormEvent): Promise<void> {
    event.preventDefault();
    if (busy) return;
    const invalid = instanceNameProblem(name);
    setProblem(invalid);
    if (invalid) return;
    setBusy(true);
    try {
      onChange(await api.createInstance(projectId, name.trim().replace(/\s+/g, ' ')));
    } catch (error) {
      setProblem(problemText(error, 'Não conseguimos criar a instância. Tente de novo.'));
      setBusy(false);
    }
  }

  return (
    <OpenStep id="instance" hint="Uns 10 segundos">
      <p>
        Uma instância é um número de WhatsApp ligado ao seu app. A de teste é simulada: conecta na
        hora e não precisa de celular.
      </p>
      <form className="row-act" noValidate onSubmit={(event) => void submit(event)}>
        <div className="field">
          <label htmlFor={fieldId}>Nome da instância</label>
          <input
            id={fieldId}
            className={problem ? 'inp e' : 'inp'}
            value={name}
            maxLength={MAX_INSTANCE_NAME_LENGTH}
            placeholder="Ex.: Atendimento da loja"
            autoComplete="off"
            aria-invalid={problem ? true : undefined}
            aria-describedby={problem ? hintId : undefined}
            onChange={(event) => {
              setName(event.target.value);
              setProblem(null);
            }}
          />
        </div>
        <SubmitButton busy={busy}>Criar instância</SubmitButton>
      </form>
      {problem && (
        <span id={hintId} className="hint err" role="alert">
          {withCode(problem)}
        </span>
      )}
    </OpenStep>
  );
}

function SubmitButton({
  busy,
  children,
}: {
  readonly busy: boolean;
  readonly children: ReactNode;
}) {
  return (
    <button type="submit" className={busy ? 'btn pri l' : 'btn pri'} aria-busy={busy || undefined}>
      {busy && <span className="sp" />}
      {children}
    </button>
  );
}

function FirstMessageStep({ instance, content }: StepsProps) {
  return (
    <OpenStep id="first_message">
      <p>{content.sendIntro}</p>
      <CodeBlock
        label="Como enviar a 1ª mensagem"
        snippets={content.sendSnippets(instance?.id ?? INSTANCE_PLACEHOLDER)}
      />
      <div className="mini-empty live" role="status">
        <span className="sp" />
        <span className="grow">
          <b>
            {instance
              ? `Esperando a 1ª mensagem de ${instance.name}`
              : 'Esperando a 1ª mensagem da instância de teste'}
          </b>
          <br />
          Este passo avança sozinho, venha o envio do seu app, do MCP ou do Playground.
        </span>
        <Link className="btn sec sm" to={paths.playground}>
          Abrir o Playground
        </Link>
      </div>
    </OpenStep>
  );
}

/** Quanto tempo o botão fica em "Copiado" antes de voltar. */
const COPIED_MS = 2000;

/** O que o bloco "mostrado uma vez" diz, conforme o segredo. */
const REVEAL_TEXT = {
  'Segredo do webhook': {
    text: 'Copie agora: ele não aparece de novo. Seu app usa este segredo para conferir que cada evento veio mesmo do Zapet.',
    store: 'Guarde como secret no servidor, nunca no código do navegador. Se perder, gere outro em',
    where: 'webhooks',
  },
  'Segredo do webhook de produção': {
    text: 'Copie agora: ele não aparece de novo. Os eventos de produção vêm assinados com este segredo; os de teste seguem com o de teste, na mesma URL, e o campo livemode diz qual é qual.',
    store:
      'Guarde em ZAPET_WEBHOOK_SECRET no servidor e mantenha o de teste em ZAPET_WEBHOOK_SECRET_TEST, nunca no código do navegador. Se perder, gere outro em',
    where: 'webhooks',
  },
  'Key de produção': {
    text: 'Copie agora: ela não aparece de novo. É a key que seu app usa para falar de verdade no WhatsApp.',
    store:
      'Guarde em ZAPET_API_KEY nos segredos do app, nunca no código do navegador. Se perder, crie outra em',
    where: 'keys',
  },
} as const;

/**
 * Um segredo mostrado uma vez só (como a key recém-criada em design/telas/keys.html): fica na
 * tela até a pessoa dizer que copiou.
 */
function SecretReveal({
  title,
  secret,
  onDone,
}: {
  readonly title: keyof typeof REVEAL_TEXT;
  readonly secret: string;
  readonly onDone: () => void;
}) {
  const [copy, setCopy] = useState<'idle' | 'ok' | 'fail'>('idle');
  const titleId = useId();
  const words = REVEAL_TEXT[title];

  useEffect(() => {
    if (copy === 'idle') return;
    const timer = setTimeout(() => setCopy('idle'), COPIED_MS);
    return () => clearTimeout(timer);
  }, [copy]);

  async function copySecret(): Promise<void> {
    try {
      await navigator.clipboard.writeText(secret);
      setCopy('ok');
    } catch {
      setCopy('fail');
    }
  }

  return (
    <section className="reveal" aria-labelledby={titleId}>
      <div>
        <b id={titleId} className="reveal-t">
          {title}
        </b>
        <p>{words.text}</p>
      </div>
      <div className="keybox">
        <code>{secret}</code>
        <button
          type="button"
          className={copy === 'ok' ? 'copy ok' : 'copy'}
          onClick={() => void copySecret()}
        >
          <Icon name={copy === 'ok' ? 'check' : 'copy'} />
          <span aria-live="polite">
            {copy === 'ok'
              ? 'Copiado'
              : copy === 'fail'
                ? 'Não deu para copiar. Selecione o texto.'
                : 'Copiar'}
          </span>
        </button>
      </div>
      <div className="note-warn">
        <Icon name="lock" />
        <span>
          {words.store}{' '}
          {words.where === 'keys' ? (
            <Link to={paths.keys}>API keys</Link>
          ) : (
            <Link to={paths.webhooks}>Webhooks</Link>
          )}
          .
        </span>
      </div>
      <div className="reveal-foot">
        <button type="button" className="btn pri sm" onClick={onDone}>
          Já copiei
        </button>
      </div>
    </section>
  );
}

function FirstWebhookStep({
  api,
  projectId,
  snapshot,
  content,
  onChange,
  secret,
  onSecret,
}: StepsProps) {
  const saved = snapshot.webhookUrl;
  const [editing, setEditing] = useState(false);
  const [url, setUrl] = useState(saved ?? '');
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [simulation, setSimulation] = useState<'idle' | 'busy' | 'sent'>('idle');
  const [simulationProblem, setSimulationProblem] = useState<string | null>(null);
  const fieldId = useId();
  const hintId = useId();
  const waiting = saved !== null && !editing;

  async function submit(event: FormEvent): Promise<void> {
    event.preventDefault();
    if (busy) return;
    const invalid = webhookUrlProblem(url);
    setProblem(invalid);
    if (invalid) return;
    setBusy(true);
    try {
      const { webhookSecret, ...next } = await api.saveWebhook(projectId, url.trim());
      if (webhookSecret) onSecret(webhookSecret);
      onChange(next);
      setEditing(false);
      setSimulation('idle');
      setSimulationProblem(null);
    } catch (error) {
      setProblem(problemText(error, 'Não conseguimos salvar a URL. Tente de novo.'));
    }
    setBusy(false);
  }

  async function simulate(): Promise<void> {
    if (simulation === 'busy') return;
    setSimulation('busy');
    setSimulationProblem(null);
    try {
      onChange(await api.simulateInbound(projectId));
      setSimulation('sent');
    } catch (error) {
      setSimulation('idle');
      setSimulationProblem(
        problemText(error, 'Não conseguimos simular a mensagem. Tente de novo.'),
      );
    }
  }

  return (
    <OpenStep id="first_webhook">
      <p>{content.webhookIntro}</p>
      <CodeBlock label="Como receber o 1º webhook" snippets={content.webhookSnippets()} />
      {secret !== null && (
        <SecretReveal title="Segredo do webhook" secret={secret} onDone={() => onSecret(null)} />
      )}
      {waiting ? (
        <>
          <div className="mini-empty live" role="status">
            <span className="sp" />
            <span className="grow">
              <b>{`Esperando o primeiro evento em ${saved}`}</b>
              <br />
              Mande uma mensagem do seu WhatsApp para a instância de teste ou simule uma.
            </span>
            <span className="acts">
              <button
                type="button"
                className="btn gho sm"
                onClick={() => {
                  setUrl(saved);
                  setEditing(true);
                }}
              >
                Trocar a URL
              </button>
              <button
                type="button"
                className={simulation === 'busy' ? 'btn sec sm l' : 'btn sec sm'}
                aria-busy={simulation === 'busy' || undefined}
                onClick={() => void simulate()}
              >
                {simulation === 'busy' && <span className="sp" />}
                Simular mensagem recebida
              </button>
            </span>
          </div>
          {simulationProblem && (
            <span className="hint err" role="alert">
              {withCode(simulationProblem)}
            </span>
          )}
          {simulation === 'sent' && (
            <span className="hint" role="status">
              Evento enviado. Se o passo não avançar, seu app não respondeu 200: confira o endereço
              e os registros do app.
            </span>
          )}
        </>
      ) : (
        <>
          <form className="row-act" noValidate onSubmit={(event) => void submit(event)}>
            <div className="field">
              <label htmlFor={fieldId}>URL do webhook no seu app</label>
              <input
                id={fieldId}
                type="url"
                inputMode="url"
                className={problem ? 'inp mono e' : 'inp mono'}
                value={url}
                placeholder={content.webhookPlaceholder}
                autoComplete="off"
                spellCheck={false}
                aria-invalid={problem ? true : undefined}
                aria-describedby={problem ? hintId : undefined}
                onChange={(event) => {
                  setUrl(event.target.value);
                  setProblem(null);
                }}
              />
            </div>
            <SubmitButton busy={busy}>Salvar e testar</SubmitButton>
          </form>
          {problem && (
            <span id={hintId} className="hint err" role="alert">
              {withCode(problem)}
            </span>
          )}
        </>
      )}
    </OpenStep>
  );
}

/**
 * Passo 5 (folha S2, D-81): cria a key de produção ali mesmo, entrega o prompt de troca e copia o
 * webhook de teste com 1 clique. Conclui só com a 1ª chamada real com `zp_live_`, que chega pelo
 * `subscribe`: nenhum botão daqui marca o passo.
 */
function ProductionStep({ api, projectId, snapshot, content, onChange }: StepsProps) {
  const { production } = snapshot;
  // A key e o segredo de produção só vêm na resposta que os criou: ficam aqui até "Já copiei".
  const [liveKey, setLiveKey] = useState<string | null>(null);
  const [liveSecret, setLiveSecret] = useState<string | null>(null);
  const [keyBusy, setKeyBusy] = useState(false);
  const [hookBusy, setHookBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const copied = production.webhookUrl !== null && production.webhookUrl === snapshot.webhookUrl;

  async function createKey(): Promise<void> {
    if (keyBusy) return;
    setKeyBusy(true);
    setProblem(null);
    try {
      const { liveKey: key, ...next } = await api.createLiveKey(projectId);
      if (key) setLiveKey(key);
      onChange(next);
    } catch (error) {
      setProblem(problemText(error, 'Não conseguimos criar a key de produção. Tente de novo.'));
    }
    setKeyBusy(false);
  }

  async function copyWebhook(): Promise<void> {
    if (hookBusy) return;
    setHookBusy(true);
    setProblem(null);
    try {
      const { liveWebhookSecret, ...next } = await api.copyWebhookToLive(projectId);
      if (liveWebhookSecret) setLiveSecret(liveWebhookSecret);
      onChange(next);
    } catch (error) {
      setProblem(problemText(error, 'Não conseguimos copiar o webhook. Tente de novo.'));
    }
    setHookBusy(false);
  }

  return (
    <OpenStep id="production">
      <p>
        Seu número está conectado, mas seu app ainda usa a key e a instância de teste. Três trocas e
        ele passa a falar de verdade.
      </p>
      {production.instanceId === null && (
        <span className="hint">
          Este projeto ainda não tem instância de produção. Conecte o número em{' '}
          <Link to={paths.instancias}>Instâncias</Link> e o id dela entra no prompt.
        </span>
      )}
      <CodeBlock
        label="Como levar seu app para produção"
        snippets={content.productionSnippets({
          instanceId: production.instanceId ?? INSTANCE_PLACEHOLDER,
          webhook: production.webhookUrl !== null,
        })}
      />
      {liveKey !== null && (
        <SecretReveal title="Key de produção" secret={liveKey} onDone={() => setLiveKey(null)} />
      )}
      {liveSecret !== null && (
        <SecretReveal
          title="Segredo do webhook de produção"
          secret={liveSecret}
          onDone={() => setLiveSecret(null)}
        />
      )}
      <div className="row-act wrap">
        <button
          type="button"
          className={`${production.keyPrefix ? 'btn sec' : 'btn pri'}${keyBusy ? ' l' : ''}`}
          aria-busy={keyBusy || undefined}
          onClick={() => void createKey()}
        >
          {keyBusy && <span className="sp" />}
          {production.keyPrefix ? 'Criar outra key de produção' : 'Criar key de produção'}
        </button>
        {snapshot.webhookUrl !== null && !copied && (
          <button
            type="button"
            className={hookBusy ? 'btn sec l' : 'btn sec'}
            aria-busy={hookBusy || undefined}
            onClick={() => void copyWebhook()}
          >
            {hookBusy && <span className="sp" />}
            Copiar webhook do teste
          </button>
        )}
      </div>
      {problem && (
        <span className="hint err" role="alert">
          {withCode(problem)}
        </span>
      )}
      {(production.keyPrefix !== null || copied) && (
        <span className="hint" role="status">
          {production.keyPrefix !== null && (
            <>
              Key de produção: <code>{`${production.keyPrefix}…`}</code>.{' '}
            </>
          )}
          {copied && (
            <>
              Webhook de produção em <code>{production.webhookUrl}</code>, a mesma URL do teste:
              cada modo assina com o seu segredo e o campo <code>livemode</code> diz qual é.
            </>
          )}
        </span>
      )}
      <div className="mini-empty live" role="status">
        <span className="sp" />
        <span className="grow">Esperando a 1ª chamada com a key de produção…</span>
      </div>
    </OpenStep>
  );
}

/** Folha S2, "Checklist completo (5 de 5)": no lugar do checklist, uma vez só. */
function Complete({ onClose }: { readonly onClose: () => void }) {
  return (
    <section className="card complete" aria-label="Primeiros passos concluídos">
      <img
        src={comemorando}
        alt=""
        width={mascot.comemorando.width}
        height={mascot.comemorando.height}
      />
      <div className="grow">
        <h3>Tudo pronto! Seu WhatsApp está no ar</h3>
        <span className="muted">
          Seu app fez a 1ª chamada com a key de produção. Os 5 passos estão concluídos.
        </span>
      </div>
      <button type="button" className="btn pri" onClick={onClose}>
        Ir para o painel
      </button>
    </section>
  );
}

function Instances({ snapshot }: { readonly snapshot: InicioSnapshot }) {
  const { instances, instanceLimit } = snapshot;
  return (
    <section className="card" aria-label="Instâncias de teste">
      <div className="card-h">
        <h3>Instâncias de teste</h3>
        <small>{`${instances.length} de ${instanceLimit}`}</small>
      </div>
      {instances.length === 0 ? (
        <div className="mini-empty">
          Nenhuma ainda. A primeira aparece aqui assim que você criar.
        </div>
      ) : (
        instances.map((instance) => (
          <div key={instance.id} className="inst">
            <div className="who-inst">
              <div className="nm" title={instance.name}>
                {instance.name}
              </div>
              <div className="sub">
                {instance.phone ? (
                  <>
                    <span className="mono">{instance.phone}</span> · número simulado
                  </>
                ) : (
                  'número simulado'
                )}
              </div>
            </div>
            {instance.connected ? (
              <span className="status s-ok">
                <span className="dot" />
                Conectada
              </span>
            ) : (
              <span className="status s-off">
                <span className="dot" />
                Desconectada
              </span>
            )}
            <Link
              className="btn gho sm icon"
              to={paths.instancias}
              aria-label={`Opções de ${instance.name}`}
            >
              <Icon name="more" />
            </Link>
          </div>
        ))
      )}
    </section>
  );
}

/** As outras portas da D-03: Playground e MCP, mais o guia da ferramenta. */
function Doors({ content }: { readonly content: ToolContent }) {
  const guide = (
    <>
      <span className="di">
        <Icon name="book" />
      </span>
      <div>
        <b>{content.guideTitle}</b>
        <span>{content.guideHint}</span>
      </div>
    </>
  );
  const go = (
    <span className="go">
      <Icon name="arrow" />
    </span>
  );
  return (
    <section className="card" aria-label="Outros jeitos de fazer">
      <div className="card-h">
        <h3>Outros jeitos de fazer</h3>
      </div>
      <div className="doors">
        <Link className="door" to={paths.playground}>
          <span className="di">
            <Icon name="play" />
          </span>
          <div>
            <b>Playground</b>
            <span>Envie e receba pela tela, sem código</span>
          </div>
          {go}
        </Link>
        {/* O MCP se autoriza em API keys › Ferramentas de IA (DESIGN.md). */}
        <Link className="door" to={paths.keys}>
          <span className="di">
            <Icon name="plug" />
          </span>
          <div>
            <b>MCP no Claude ou Cursor</b>
            <span>Peça em português: "manda um oi pro meu WhatsApp"</span>
          </div>
          {go}
        </Link>
        {externalLinks.docs ? (
          <a className="door" href={externalLinks.docs} target="_blank" rel="noreferrer">
            {guide}
            <span className="go">
              <Icon name="ext" label="Abre em outra aba" />
            </span>
          </a>
        ) : (
          <div className="door">{guide}</div>
        )}
      </div>
    </section>
  );
}
