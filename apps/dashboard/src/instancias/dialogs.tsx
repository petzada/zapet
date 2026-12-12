// Modais da tela Instâncias (instancias.html, folhas S2 e S3): criar (com vaga ou acima da
// franquia), renomear, desconectar, excluir, link de conexão e a confirmação de ligar ou desligar
// a Inbox. Um por vez, por cima da tela.

import { DELETED_INSTANCE_GRACE_DAYS } from '@zapet/contracts';
import {
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
  useEffect,
  useId,
  useRef,
  useState,
} from 'react';
import { Link } from 'react-router';
import { instanceNameProblem, MAX_INSTANCE_NAME_LENGTH } from '../inicio/content';
import { type Project, paths } from '../shell';
import {
  type ConnectLink,
  type InstanceMode,
  type InstanciasApi,
  type PanelInstance,
  type PlanSummary,
  TEST_INSTANCE_LIMIT,
  type TestInstance,
} from './api';
import { CopyButton } from './CopyButton';
import { allowance, day, extraPrice, ordinal, until } from './format';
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

export interface DialogProps {
  readonly title: string;
  /** Com uma chamada em andamento, Esc e "Cancelar" esperam. */
  readonly busy: boolean;
  readonly onClose: () => void;
  readonly onSubmit: () => void;
  readonly children: ReactNode;
}

/** Moldura do modal: foco entra e fica dentro, Esc fecha, e o foco volta para quem abriu. */
export function Dialog({ title, busy, onClose, onSubmit, children }: DialogProps) {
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

export interface FootProps {
  readonly busy: boolean;
  readonly onClose: () => void;
  readonly confirm: string;
  /** Ação destrutiva: o botão fica vermelho. */
  readonly danger?: boolean;
  readonly disabled?: boolean;
  readonly cancel?: string;
}

export function Foot({ busy, onClose, confirm, danger, disabled, cancel = 'Cancelar' }: FootProps) {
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
  /** Padrão: teste. Em produção, a vaga já foi conferida antes de abrir (S2, "com vaga"). */
  readonly mode?: InstanceMode;
}

/** "Nova instância" (S2): só nome e projeto. A de teste nasce conectada; a de produção abre a conexão. */
export function CreateDialog(props: CreateDialogProps) {
  const { api, projects, counts, onCreated, onClose } = props;
  const live = props.mode === 'live';
  const [name, setName] = useState('');
  const [projectId, setProjectId] = useState(props.defaultProjectId);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const nameId = useId();
  const projectFieldId = useId();
  const hintId = useId();
  const full = !live && (counts[projectId] ?? 0) >= TEST_INSTANCE_LIMIT;

  async function submit(): Promise<void> {
    if (busy || full) return;
    const invalid = instanceNameProblem(name);
    setProblem(invalid);
    if (invalid) return;
    setBusy(true);
    try {
      onCreated(await api.create(projectId, cleanName(name), live ? 'live' : 'test'));
    } catch (error) {
      setProblem(problemText(error, 'Não conseguimos criar a instância. Tente de novo.'));
      setBusy(false);
    }
  }

  return (
    <Dialog
      title={live ? 'Nova instância' : 'Nova instância de teste'}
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
      <Foot
        busy={busy}
        onClose={onClose}
        confirm={live ? 'Criar e conectar' : 'Criar instância'}
        disabled={full}
      />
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

/**
 * "Excluir" (S2). A de teste some na hora, sem os 7 dias. A de produção libera a vaga e fica em
 * "Excluídas recentemente" por 7 dias. Pede o nome.
 */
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
        {instance.mode === 'live' ? (
          <>
            <li>O número é desconectado agora e a vaga fica livre.</li>
            <li>
              {'Conversas e contatos desta instância são apagados em '}
              <b>{day(purgeDate(new Date()).toISOString())}</b>
              {'. Até lá, dá para restaurar em Instâncias › Excluídas recentemente.'}
            </li>
          </>
        ) : (
          <li>A instância de teste some na hora. Não dá para restaurar.</li>
        )}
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
  /** Dias de histórico da conta (D-140), para dizer quando o que já está guardado some. */
  readonly retentionDays: number;
  readonly onConfirm: () => void;
  readonly onClose: () => void;
}

/** "Desligar a Inbox" e "Religar a Inbox" (S3): diz o que muda antes de mudar. */
export function InboxDialog({ store, retentionDays, onConfirm, onClose }: InboxDialogProps) {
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
          : `Daqui em diante, o webhook continua entregando tudo, mas nada fica guardado. A Inbox, o suporte com IA e o log de entregas deixam de ver o conteúdo. O que já está guardado some no prazo do histórico da conta (até ${retentionDays} dias).`}
      </p>
      <Foot
        busy={false}
        onClose={onClose}
        confirm={store ? 'Voltar a guardar' : 'Parar de guardar'}
      />
    </Dialog>
  );
}

/** Data em que a Inbox de uma instância excluída agora some de vez (7 dias, quadro 08). */
export function purgeDate(now: Date): Date {
  return new Date(now.getTime() + DELETED_INSTANCE_GRACE_DAYS * 24 * 60 * 60 * 1000);
}

export interface DisconnectDialogProps {
  readonly api: InstanciasApi;
  readonly instance: PanelInstance;
  readonly onDisconnected: (instance: PanelInstance) => void;
  readonly onClose: () => void;
}

/** "Desconectar" (S2): tira o número; vaga, Inbox e configurações ficam (D-34). */
export function DisconnectDialog({
  api,
  instance,
  onDisconnected,
  onClose,
}: DisconnectDialogProps) {
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(): Promise<void> {
    if (busy) return;
    setBusy(true);
    setProblem(null);
    try {
      onDisconnected(await api.disconnect(instance.id));
    } catch (error) {
      setProblem(problemText(error, 'Não conseguimos desconectar. O número continua aqui.'));
      setBusy(false);
    }
  }

  return (
    <Dialog
      title="Desconectar o número?"
      busy={busy}
      onClose={onClose}
      onSubmit={() => void submit()}
    >
      <p>
        {instance.phone ? (
          <>
            {'O WhatsApp '}
            <span className="mono">{instance.phone}</span>
            {' sai desta instância.'}
          </>
        ) : (
          'O WhatsApp sai desta instância.'
        )}
        {
          ' A vaga, as conversas e as configurações continuam, e você pode conectar de novo quando quiser.'
        }
      </p>
      {problem && (
        <p className="limit" role="alert">
          {problem}
        </p>
      )}
      <Foot busy={busy} onClose={onClose} confirm="Desconectar" />
    </Dialog>
  );
}

export interface QuotaDialogProps {
  readonly summary: PlanSummary;
  readonly onClose: () => void;
}

/**
 * "Nova instância (acima da franquia)" (S2). O extra é pago antes de a instância nascer (D-86),
 * pelo unitário do plano (D-134). O pagamento pelo painel ainda não existe (F4-05): a tela mostra
 * o valor e leva para Conta e faturas, sem fingir cobrança.
 */
export function QuotaDialog({ summary, onClose }: QuotaDialogProps) {
  const plan = summary.plan;
  const next = summary.liveInstances + 1;
  if (!plan || summary.next === 'no_plan') {
    return (
      <Info title="Instâncias de produção pedem um plano" onClose={onClose}>
        <p>
          Escolha um plano para conectar números de verdade. No modo teste, as instâncias seguem
          grátis.
        </p>
      </Info>
    );
  }
  if (summary.next === 'extras_limit_reached') {
    return (
      <Info title={`Criar a ${ordinal(next)} instância?`} onClose={onClose}>
        <p>
          {`Sua conta chegou ao teto de ${plan.extrasLimit} extras sem análise. Fale com o suporte em Ajuda para analisar mais, ou exclua uma instância sem uso.`}
        </p>
      </Info>
    );
  }
  if (summary.next === 'contact_sales') {
    return (
      <Info title={`Criar a ${ordinal(next)} instância?`} onClose={onClose}>
        <p>
          {`Seu contrato ${plan.name} inclui ${allowance(plan)}. Para ampliar, fale com a equipe comercial.`}
        </p>
      </Info>
    );
  }
  const price = extraPrice(plan);
  return (
    <Info title={`Criar a ${ordinal(next)} instância?`} onClose={onClose}>
      <p>
        {`Seu plano ${plan.name} inclui ${plan.included}. Esta será a ${ordinal(plan.extras + 1)} extra (de até ${plan.extrasLimit}). A instância é criada assim que o pagamento cair.`}
      </p>
      {price && (
        <div className="sum">
          <div className="l">
            <span>Extra, pelo valor de um número do plano</span>
            <span>{`+ ${price.monthly}/mês`}</span>
          </div>
          <div className="l tot">
            <span>Nova mensalidade</span>
            <span>{price.newTotal}</span>
          </div>
        </div>
      )}
      {plan.id === 'agents_10' && (
        <div className="cmp">
          <b>{`Com ${next} instâncias, vale conversar sobre o plano Agência.`}</b>
        </div>
      )}
      <p className="limit" role="status">
        O pagamento do extra pelo painel ainda não está disponível. Veja o plano em Conta e faturas.
      </p>
    </Info>
  );
}

interface InfoProps {
  readonly title: string;
  readonly onClose: () => void;
  readonly children: ReactNode;
}

/** Modal só de aviso: Cancelar e o caminho para Conta e faturas, onde mora o plano. */
function Info({ title, onClose, children }: InfoProps) {
  return (
    <Dialog title={title} busy={false} onClose={onClose} onSubmit={onClose}>
      {children}
      <div className="foot">
        <button type="button" className="btn sec" onClick={onClose}>
          Cancelar
        </button>
        <Link className="btn pri" to={paths.conta}>
          Ver o plano
        </Link>
      </div>
    </Dialog>
  );
}

export interface LinkDialogProps {
  readonly api: InstanciasApi;
  readonly instance: PanelInstance;
  readonly onCreated: (link: ConnectLink) => void;
  readonly onClose: () => void;
}

/**
 * "Mandar link de conexão" (D-14): gera o link (cancela o anterior) e mostra uma vez a URL para
 * copiar e mandar a quem está com o celular.
 */
export function LinkDialog({ api, instance, onCreated, onClose }: LinkDialogProps) {
  const [link, setLink] = useState<ConnectLink | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(): Promise<void> {
    if (link) {
      onClose();
      return;
    }
    if (busy) return;
    setBusy(true);
    setProblem(null);
    try {
      const created = await api.createLink(instance.id);
      setLink(created);
      onCreated(created);
    } catch (error) {
      setProblem(problemText(error, 'Não conseguimos gerar o link. Tente de novo.'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      title="Mandar link de conexão"
      busy={busy}
      onClose={onClose}
      onSubmit={() => void submit()}
    >
      {link?.url ? (
        <>
          <p>
            {`Mande este link para quem está com o celular de "${instance.name}". Vale até ${until(link.expiresAt, new Date())} e mostra o QR ou um código de pareamento.`}
          </p>
          <div className="linkrow">
            <code className="url">{link.url}</code>
            <CopyButton text={link.url} />
          </div>
          <p className="hint">Este endereço só aparece agora. Gerar outro cancela este.</p>
          <div className="foot">
            <button type="submit" className="btn pri">
              Pronto
            </button>
          </div>
        </>
      ) : (
        <>
          <p>
            A pessoa abre o link no celular ou no computador e conecta o WhatsApp sem precisar do
            seu acesso ao painel. O link vale 24 horas e você pode cancelar quando quiser. Gerar um
            novo cancela o anterior.
          </p>
          {problem && (
            <p className="limit" role="alert">
              {problem}
            </p>
          )}
          <Foot busy={busy} onClose={onClose} confirm="Gerar link" />
        </>
      )}
    </Dialog>
  );
}
