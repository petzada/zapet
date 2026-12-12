// Lista de agentes e o agente selecionado (agentes.html, quadros 01, 07, 08 e 09; celular no
// quadro 10; estados da folha S1). A franquia de clientes atendidos fica no cabeçalho, como o uso
// em Instâncias (D-136).
import { mascot } from '@zapet/ui';
import curioso from '@zapet/ui/mascote/curioso.webp';
import esperando from '@zapet/ui/mascote/esperando.webp';
import preocupado from '@zapet/ui/mascote/preocupado.webp';
import { type ReactNode, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { externalLinks, Icon, paths } from '../shell';
import { useAgentes } from './Agentes';
import type { AgentsUsage, PanelAgent } from './api';
import { ExcluirDialog, LigarDialog } from './dialogs';
import { agentsEntryOffer, day, formatCount, planHas, TOOLS, toolName, whenText } from './format';
import {
  type AgentState,
  agentState,
  Meter,
  MoreMenu,
  StatusPill,
  Switch,
  UsageBanner,
  useIsMobile,
} from './parts';

type Ask =
  | { readonly kind: 'ligar'; readonly agent: PanelAgent }
  | { readonly kind: 'excluir'; readonly agent: PanelAgent }
  | { readonly kind: 'desligar'; readonly agent: PanelAgent };

const SUB =
  'Agentes de IA que respondem o WhatsApp dos seus números. Você monta aqui ou pelo Claude, com o MCP.';

export function Lista() {
  const ctx = useAgentes();
  const { data, failed } = ctx;
  const mobile = useIsMobile();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [numberFilter, setNumberFilter] = useState('all');
  const [ask, setAsk] = useState<Ask | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  const agents = data?.agents ?? [];
  const usage = data?.summary.usage ?? null;
  const planId = data?.summary.plan?.id ?? null;
  const hasAgentPlan = planHas(planId, 'agent');

  const numbers = useMemo(() => {
    const seen = new Map<string, string>();
    for (const agent of agents) if (agent.number) seen.set(agent.number.id, agent.number.name);
    return [...seen].map(([id, name]) => ({ id, name }));
  }, [agents]);
  const visible =
    numberFilter === 'all' ? agents : agents.filter((a) => a.number?.id === numberFilter);
  const selected = visible.find((a) => a.id === selectedId) ?? visible[0] ?? null;

  async function turnOff(agent: PanelAgent): Promise<void> {
    setBusyId(agent.id);
    setProblem(null);
    try {
      const off = await ctx.api.update(agent.id, { enabled: false });
      ctx.put(off);
      ctx.notify({
        title: `${agent.name} desligado`,
        text: 'As conversas seguem chegando na Inbox.',
        undo: () => {
          ctx.notify({ title: 'Ligando de novo…', text: agent.name });
          ctx.api.update(agent.id, { enabled: true }).then(
            (on) => {
              ctx.put(on);
              ctx.notify({
                title: `${agent.name} ligado de novo`,
                text: 'Responde a partir da próxima mensagem.',
              });
            },
            () =>
              ctx.notify({
                title: 'Não deu para ligar de novo',
                text: 'Ligue pelo interruptor do agente.',
              }),
          );
        },
      });
    } catch (error) {
      setProblem(
        error instanceof Error && 'hint' in error && typeof error.hint === 'string'
          ? error.hint
          : 'Não conseguimos desligar agora. Ele continua ligado; tente de novo.',
      );
    } finally {
      setBusyId(null);
    }
  }

  /** Interruptor: ligar pergunta antes (S2); desligar é na hora no computador e pergunta no celular. */
  function toggle(agent: PanelAgent): void {
    if (agent.status === 'enabled') {
      if (mobile) setAsk({ kind: 'desligar', agent });
      else void turnOff(agent);
    } else {
      setAsk({ kind: 'ligar', agent });
    }
  }

  const meter = usage ? <Meter usage={usage} /> : null;
  const newButton = hasAgentPlan ? (
    <Link className="btn pri" to={`${paths.agentes}/novo`}>
      <Icon name="plus" />
      Novo agente
    </Link>
  ) : null;
  // A faixa "Modo teste" é a da casca; aqui só a da franquia.
  const pre = usage ? <UsageBanner usage={usage} /> : null;

  if (failed !== null) {
    return (
      <>
        <Head sub={SUB} />
        <div className="card panel-err" role="alert">
          <img
            src={preocupado}
            alt=""
            width={mascot.preocupado.width}
            height={mascot.preocupado.height}
          />
          <h3>Não conseguimos carregar os agentes</h3>
          <p>{failed}</p>
          <button type="button" className="btn sec" onClick={ctx.retry}>
            Tentar de novo
          </button>
        </div>
      </>
    );
  }

  if (data === null) {
    return (
      <>
        <Head sub={SUB} />
        <div className="split" role="status" aria-busy="true" aria-label="Carregando os agentes">
          <div className="card">
            {[1, 2, 3, 4].map((n) => (
              <div key={n} className="sk row" />
            ))}
          </div>
          <div className="card">
            <div className="sk title" />
            <div className="sk sub" />
            <div className="sk block" />
          </div>
        </div>
      </>
    );
  }

  // Quadro 09: plano API (ou sem plano) e nenhum agente guardado: a oferta.
  if (!hasAgentPlan && agents.length === 0) {
    return (
      <>
        {pre}
        <Head sub="Agentes de IA que respondem o WhatsApp dos seus números." />
        <div className="card offer">
          <div className="empty flat">
            <img src={curioso} alt="" width={mascot.curioso.width} height={mascot.curioso.height} />
            <h3>Um agente de IA para atender o seu WhatsApp</h3>
            <p>
              {`Ele responde dúvidas com os seus arquivos, marca horário na sua agenda e chama você quando precisa. Você monta aqui ou pelo Claude. Nos planos Agentes, ${agentsEntryOffer()}.`}
            </p>
            <div className="acts">
              <Link className="btn pri" to={paths.conta}>
                Ver planos Agentes
              </Link>
              {externalLinks.docs ? (
                <a className="btn sec" href={externalLinks.docs} target="_blank" rel="noreferrer">
                  Como funciona
                </a>
              ) : null}
            </div>
          </div>
        </div>
      </>
    );
  }

  const keptNote = !hasAgentPlan ? (
    <div className="note-info">
      <Icon name="clock" />
      <span>
        <b>{`Seus ${agents.length === 1 ? 'agente está guardado' : `${agents.length} agentes estão guardados`}.`}</b>
        {
          ' Instruções, base de conhecimento e ferramentas continuam aqui. Para ligar de novo, volte para um plano Agentes. '
        }
        <Link to={paths.conta}>Ver planos</Link>
      </span>
    </div>
  ) : null;

  const dialogs = (
    <>
      {ask?.kind === 'ligar' && (
        <LigarDialog
          api={ctx.api}
          agent={ask.agent}
          usage={usage}
          onClose={() => setAsk(null)}
          onDone={(agent) => {
            setAsk(null);
            ctx.put(agent);
            ctx.notify({
              title: `${agent.name} ligado`,
              text: 'Responde a partir da próxima mensagem.',
            });
          }}
        />
      )}
      {ask?.kind === 'excluir' && (
        <ExcluirDialog
          api={ctx.api}
          agent={ask.agent}
          onClose={() => setAsk(null)}
          onDone={() => {
            setAsk(null);
            ctx.drop(ask.agent.id);
            ctx.notify({
              title: `${ask.agent.name} excluído`,
              text: 'As conversas que ele teve continuam na Inbox.',
            });
          }}
        />
      )}
    </>
  );

  if (mobile) {
    return (
      <>
        {pre}
        {usage && (
          <div className="mcard">
            <Meter usage={usage} />
            {usage.state !== 'ok' && (
              <Link className="btn sec lg wide" to={paths.conta}>
                Mudar de plano
              </Link>
            )}
          </div>
        )}
        {keptNote}
        {ask?.kind === 'desligar' && (
          <div className="mcard" role="alertdialog" aria-labelledby="agente-desligar-t">
            <b
              id="agente-desligar-t"
              className="mtitle"
            >{`Desligar o agente ${ask.agent.name}?`}</b>
            <p>
              {`Ele para de responder no ${ask.agent.number?.phone ?? 'número dele'} agora. As conversas seguem chegando na Inbox. Dá para ligar de novo a qualquer hora.`}
            </p>
            <button
              type="button"
              className="btn dan lg wide"
              onClick={() => {
                const agent = ask.agent;
                setAsk(null);
                void turnOff(agent);
              }}
            >
              Desligar agora
            </button>
            <button type="button" className="btn sec lg wide" onClick={() => setAsk(null)}>
              Cancelar
            </button>
          </div>
        )}
        <div className="mcard mlist">
          <div className="mhead">
            <b>Agentes</b>
            <span>{agents.length}</span>
          </div>
          {agents.length === 0 ? (
            <p>Nenhum agente ainda. Para criar, abra no computador.</p>
          ) : (
            agents.map((agent) => {
              const state = agentState(agent, usage);
              const sub =
                agent.status === 'draft'
                  ? 'Rascunho · teste no computador'
                  : `${agent.number?.name ?? 'Sem número'} · ${formatCount(agent.clientsServed)} clientes`;
              return (
                <div key={agent.id} className="mrow">
                  <div>
                    <b>{agent.name}</b>
                    <span className="s">{sub}</span>
                  </div>
                  <Switch
                    on={agent.status === 'enabled'}
                    label={`${agent.status === 'enabled' ? 'Desligar' : 'Ligar'} o agente ${agent.name}`}
                    disabled={state === 'draft' || state === 'kept' || busyId === agent.id}
                    busy={busyId === agent.id}
                    onToggle={() => toggle(agent)}
                  />
                </div>
              );
            })
          )}
          {problem && (
            <p className="err" role="alert">
              {problem}
            </p>
          )}
          <p className="mnote">Para editar e testar, abra no computador.</p>
        </div>
        {dialogs}
      </>
    );
  }

  return (
    <>
      {pre}
      <Head sub={SUB} meter={meter} action={newButton} />
      {keptNote}
      {agents.length === 0 ? (
        <div className="card">
          <div className="empty flat">
            <img
              className="sm"
              src={esperando}
              alt=""
              width={mascot.esperando.width}
              height={mascot.esperando.height}
            />
            <h3>Nenhum agente ainda</h3>
            <p>Comece por um modelo pronto. Ele nasce desligado, para você testar antes.</p>
            <div className="acts">{newButton}</div>
          </div>
        </div>
      ) : (
        <div className="split">
          <div className="card listcard">
            {numbers.length > 1 && (
              <div className="filters">
                <label className="sr" htmlFor="agentes-numero">
                  Número
                </label>
                <select
                  id="agentes-numero"
                  className="inp sel"
                  value={numberFilter}
                  onChange={(event) => setNumberFilter(event.target.value)}
                >
                  <option value="all">Todos os números</option>
                  {numbers.map((n) => (
                    <option key={n.id} value={n.id}>
                      {n.name}
                    </option>
                  ))}
                </select>
              </div>
            )}
            <ul className="rows" aria-label="Agentes">
              {visible.map((agent) => (
                <li key={agent.id}>
                  <AgentRow
                    agent={agent}
                    state={agentState(agent, usage)}
                    selected={agent.id === selected?.id}
                    onSelect={() => setSelectedId(agent.id)}
                  />
                </li>
              ))}
            </ul>
            <div className="more">{footLine(agents)}</div>
          </div>
          {selected && (
            <Detail
              agent={selected}
              siblings={agents.filter(
                (a) =>
                  a.id !== selected.id &&
                  a.number?.id === selected.number?.id &&
                  a.status !== 'kept',
              )}
              usage={usage}
              busy={busyId === selected.id}
              problem={problem}
              onToggle={() => toggle(selected)}
              onRemove={() => setAsk({ kind: 'excluir', agent: selected })}
            />
          )}
        </div>
      )}
      {dialogs}
    </>
  );
}

function footLine(agents: readonly PanelAgent[]): string {
  const numbers = new Set(agents.flatMap((a) => (a.number ? [a.number.id] : []))).size;
  const a = agents.length === 1 ? '1 agente' : `${agents.length} agentes`;
  const n = numbers === 1 ? '1 número' : `${numbers} números`;
  return `${a} em ${n} · um contato atendido por dois agentes conta 1 na franquia`;
}

function Head({
  sub,
  meter,
  action,
}: {
  readonly sub: string;
  readonly meter?: ReactNode;
  readonly action?: ReactNode;
}) {
  return (
    <div className="head">
      <div>
        <h2>Agentes</h2>
        <p>{sub}</p>
      </div>
      {(meter || action) && (
        <div className="ha">
          {meter}
          {action}
        </div>
      )}
    </div>
  );
}

function AgentRow({
  agent,
  state,
  selected,
  onSelect,
}: {
  readonly agent: PanelAgent;
  readonly state: AgentState;
  readonly selected: boolean;
  readonly onSelect: () => void;
}) {
  const served =
    agent.status === 'draft' || agent.status === 'kept' ? '—' : formatCount(agent.clientsServed);
  return (
    <button
      type="button"
      className={`ag${selected ? ' s' : ''}`}
      aria-current={selected || undefined}
      onClick={onSelect}
    >
      <span className="ai3">
        <Icon name="bot" />
      </span>
      <span className="who">
        <span className="nm">{agent.name}</span>
        <span className="sub">
          <span className="ntag">{agent.number?.name ?? 'sem número'}</span>
          {whenText(agent)}
        </span>
      </span>
      <StatusPill state={state} />
      <span className="vol">
        {served}
        <small>clientes</small>
      </span>
    </button>
  );
}

interface DetailProps {
  readonly agent: PanelAgent;
  readonly siblings: readonly PanelAgent[];
  readonly usage: AgentsUsage | null;
  readonly busy: boolean;
  readonly problem: string | null;
  readonly onToggle: () => void;
  readonly onRemove: () => void;
}

/** O agente selecionado (quadro 01): situação, números do mês, instruções, ferramentas e número. */
function Detail({ agent, siblings, usage, busy, problem, onToggle, onRemove }: DetailProps) {
  const navigate = useNavigate();
  const state = agentState(agent, usage);
  const lines = agent.instructions.split('\n');
  const quote = lines.slice(0, 3).join('\n') + (lines.length > 3 ? '…' : '');
  const kept = agent.status === 'kept';
  return (
    <div className="card detail">
      <div className="dt-h">
        <div>
          <h3>{agent.name}</h3>
          <p>
            {agent.number ? (
              <>
                {agent.number.name}
                {agent.number.phone && (
                  <>
                    {' · '}
                    <span className="mono">{agent.number.phone}</span>
                  </>
                )}
              </>
            ) : (
              'Sem número'
            )}
            {` · criado em ${day(agent.createdAt)}`}
          </p>
        </div>
        <Switch
          on={agent.status === 'enabled'}
          text={busy ? undefined : agent.status === 'enabled' ? 'Ligado' : 'Desligado'}
          label={`${agent.status === 'enabled' ? 'Desligar' : 'Ligar'} o agente ${agent.name}`}
          disabled={kept || busy}
          busy={busy}
          onToggle={onToggle}
        />
      </div>
      {problem && (
        <p className="err" role="alert">
          {problem}
        </p>
      )}
      {state === 'stop' && (
        <div className="notice stop">
          <span>
            <b>Parado pela franquia.</b> Quem escrever agora recebe a mensagem normalmente no
            WhatsApp, mas o agente não responde. As conversas ficam na Inbox para alguém da equipe
            atender.
          </span>
        </div>
      )}
      {state === 'wait' && (
        <div className="note-warn">
          <Icon name="alert" />
          <span>
            <b>O número caiu.</b>
            {' O agente segue ligado, mas não tem como responder. '}
            <Link to={paths.instancias}>Reconectar em Instâncias</Link>
          </span>
        </div>
      )}
      {agent.number && !agent.number.storeConversations && (
        <div className="note-warn">
          <Icon name="alert" />
          <span>
            <b>Este número não guarda conversas (só relay).</b> O agente vê só a última mensagem de
            cada pessoa. Para ele lembrar do que já foi conversado, ligue a Inbox nas configurações
            da instância.
          </span>
        </div>
      )}
      <div className="facts">
        <div>
          <span>Clientes no mês</span>
          <b>{formatCount(agent.clientsServed)}</b>
        </div>
        <div>
          <span>Passou para uma pessoa</span>
          <b>
            {agent.pausedHandoff === 1
              ? '1 conversa'
              : `${formatCount(agent.pausedHandoff)} conversas`}
          </b>
        </div>
        <div>
          <span>Pausado pelo celular</span>
          <b>
            {agent.pausedPhone === 1
              ? '1 conversa agora'
              : `${formatCount(agent.pausedPhone)} conversas agora`}
          </b>
        </div>
      </div>
      <div className="sec2">
        <h4>O que ele faz</h4>
        {agent.instructions.trim() ? (
          <div className="quote">{quote}</div>
        ) : (
          <p>Ainda sem instruções. Escreva em Editar e testar.</p>
        )}
      </div>
      <div className="sec2">
        <h4>Ferramentas</h4>
        {agent.tools.length ? (
          <div className="tchips">
            {agent.tools.map((tool) => {
              const icon = TOOLS.find((t) => t.id === tool)?.icon;
              return (
                <span key={tool} className="chip">
                  {icon && <Icon name={icon} />}
                  {toolName(tool)}
                </span>
              );
            })}
          </div>
        ) : (
          <p>Nenhuma ferramenta ligada.</p>
        )}
      </div>
      <div className="sec2">
        <h4>{siblings.length ? 'Divide o número' : 'No número'}</h4>
        <p>
          {siblings.length ? (
            <>
              {'Com '}
              {siblings.map((s, i) => (
                <span key={s.id}>
                  {i > 0 && (i === siblings.length - 1 ? ' e ' : ', ')}
                  <b className="tx">{s.name}</b>
                </span>
              ))}
              {agent.routing?.by === 'topic' ? ', por assunto.' : ', por horário.'}
            </>
          ) : (
            'Atende sozinho este número.'
          )}
          {' Em grupos, só responde quando alguém menciona o número.'}
        </p>
      </div>
      <div className="dacts">
        <button
          type="button"
          className="btn pri sm"
          onClick={() => navigate(`${paths.agentes}/${agent.id}`)}
        >
          {kept ? 'Ver configuração' : 'Editar e testar'}
        </button>
        <Link className="btn sec sm" to={paths.inbox}>
          <Icon name="inbox" />
          Ver conversas na Inbox
        </Link>
        <MoreMenu
          items={[{ label: 'Excluir agente', icon: 'trash', danger: true, onSelect: onRemove }]}
        />
      </div>
    </div>
  );
}
