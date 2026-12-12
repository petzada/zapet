// Página do agente (agentes.html, quadros 03 a 06): o editor à esquerda e o teste à direita.
// Abas: Instruções, Base de conhecimento, Ferramentas, Número e horário. O rascunho fica na tela
// até "Salvar"; o servidor confere o plano a cada mudança (402 `plan_upgrade_required`, D-135).
import { useEffect, useId, useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { Icon, paths, Segmented } from '../shell';
import { useAgentes } from './Agentes';
import type {
  AgentNumber,
  AgentPatch,
  AgentRouting,
  AgentSchedule,
  AgentTool,
  PanelAgent,
} from './api';
import { ExcluirDialog, LigarDialog, needsUpgrade, problemText } from './dialogs';
import { lowestPlanName, planHas, TOOLS, toolLock } from './format';
import { agentState, MoreMenu, StatusPill, Switch } from './parts';
import { ScheduleEditor, scheduleProblem } from './Schedule';

type Tab = 'instr' | 'base' | 'tools' | 'num';

const TABS: readonly { readonly id: Tab; readonly label: string }[] = [
  { id: 'instr', label: 'Instruções' },
  { id: 'base', label: 'Base de conhecimento' },
  { id: 'tools', label: 'Ferramentas' },
  { id: 'num', label: 'Número e horário' },
];

interface Draft {
  readonly name: string;
  readonly instructions: string;
  readonly tools: readonly AgentTool[];
  readonly instanceId: string | null;
  readonly schedule: AgentSchedule | null;
  readonly routing: AgentRouting | null;
}

const draftOf = (agent: PanelAgent): Draft => ({
  name: agent.name,
  instructions: agent.instructions,
  tools: agent.tools,
  instanceId: agent.number?.id ?? null,
  schedule: agent.schedule,
  routing: agent.routing,
});

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/** Só o que mudou, no formato do PATCH. */
function patchOf(saved: Draft, draft: Draft): AgentPatch {
  return {
    ...(draft.name.trim() !== saved.name && { name: draft.name.trim().replace(/\s+/g, ' ') }),
    ...(draft.instructions !== saved.instructions && { instructions: draft.instructions }),
    ...(!same(draft.tools, saved.tools) && { tools: draft.tools }),
    ...(draft.instanceId !== saved.instanceId &&
      draft.instanceId !== null && { instanceId: draft.instanceId }),
    ...(!same(draft.schedule, saved.schedule) && { schedule: draft.schedule }),
    ...(!same(draft.routing, saved.routing) && { routing: draft.routing }),
  };
}

export function Editor() {
  const ctx = useAgentes();
  const navigate = useNavigate();
  const { agentId = '' } = useParams();
  const fromList = ctx.data?.agents.find((a) => a.id === agentId) ?? null;
  const [loaded, setLoaded] = useState<PanelAgent | null>(fromList);
  const [missing, setMissing] = useState<string | null>(null);
  const agent = fromList ?? loaded;

  useEffect(() => {
    if (fromList || !ctx.data) return;
    let current = true;
    ctx.api.get(agentId).then(
      (got) => {
        if (current) setLoaded(got);
      },
      (error: unknown) => {
        if (current) setMissing(problemText(error, 'Não conseguimos abrir este agente.'));
      },
    );
    return () => {
      current = false;
    };
  }, [ctx.api, ctx.data, agentId, fromList]);

  if (missing) {
    return (
      <div className="card panel-err" role="alert">
        <h3>Este agente não abriu</h3>
        <p>{missing}</p>
        <Link className="btn sec" to={paths.agentes}>
          Voltar para Agentes
        </Link>
      </div>
    );
  }
  if (!agent || !ctx.data) {
    return (
      <div className="cols" role="status" aria-busy="true" aria-label="Carregando o agente">
        <div className="card">
          <div className="sk title" />
          <div className="sk block" />
        </div>
        <div className="card">
          <div className="sk block" />
        </div>
      </div>
    );
  }
  return (
    <EditorLoaded
      key={agent.id}
      agent={agent}
      onSaved={(saved) => {
        setLoaded(saved);
        ctx.put(saved);
      }}
      onRemoved={() => {
        ctx.drop(agent.id);
        ctx.notify({
          title: `${agent.name} excluído`,
          text: 'As conversas que ele teve continuam na Inbox.',
        });
        navigate(paths.agentes);
      }}
    />
  );
}

interface LoadedProps {
  readonly agent: PanelAgent;
  readonly onSaved: (agent: PanelAgent) => void;
  readonly onRemoved: () => void;
}

function EditorLoaded({ agent, onSaved, onRemoved }: LoadedProps) {
  const ctx = useAgentes();
  const tabsId = useId();
  const [tab, setTab] = useState<Tab>('instr');
  const saved = useMemo(() => draftOf(agent), [agent]);
  const [draft, setDraft] = useState<Draft>(saved);
  const [busy, setBusy] = useState(false);
  const [toggling, setToggling] = useState(false);
  const [problem, setProblem] = useState<{ text: string; upgrade: boolean } | null>(null);
  const [ask, setAsk] = useState<'ligar' | 'excluir' | null>(null);
  const [numbers, setNumbers] = useState<readonly AgentNumber[] | null>(null);

  const usage = ctx.data?.summary.usage ?? null;
  const planId = ctx.data?.summary.plan?.id ?? null;
  const kept = agent.status === 'kept';
  const patch = patchOf(saved, draft);
  const dirty = Object.keys(patch).length > 0;
  const schedProblem = scheduleProblem(draft.schedule);

  useEffect(() => {
    let current = true;
    ctx.api.numbers(agent.projectId, agent.mode).then(
      (list) => {
        if (current) setNumbers(list);
      },
      () => {
        if (current) setNumbers([]);
      },
    );
    return () => {
      current = false;
    };
  }, [ctx.api, agent.projectId, agent.mode]);

  const set = (change: Partial<Draft>) => setDraft((d) => ({ ...d, ...change }));

  async function save(): Promise<void> {
    if (busy || !dirty) return;
    if (!draft.name.trim()) {
      setTab('instr');
      setProblem({ text: 'Dê um nome ao agente.', upgrade: false });
      return;
    }
    if (schedProblem) {
      setTab('num');
      setProblem({ text: schedProblem, upgrade: false });
      return;
    }
    setBusy(true);
    setProblem(null);
    try {
      const next = await ctx.api.update(agent.id, patch);
      onSaved(next);
      setDraft(draftOf(next));
      ctx.notify({ title: `${next.name} salvo`, text: 'Vale a partir da próxima mensagem.' });
    } catch (error) {
      setProblem({
        text: problemText(
          error,
          'Não conseguimos salvar. O rascunho continua aqui; tente de novo.',
        ),
        upgrade: needsUpgrade(error),
      });
    } finally {
      setBusy(false);
    }
  }

  async function turnOff(): Promise<void> {
    setToggling(true);
    setProblem(null);
    try {
      const off = await ctx.api.update(agent.id, { enabled: false });
      onSaved(off);
      ctx.notify({
        title: `${agent.name} desligado`,
        text: 'As conversas seguem chegando na Inbox.',
        undo: () => {
          ctx.api.update(agent.id, { enabled: true }).then(
            (on) => {
              onSaved(on);
              ctx.notify({
                title: `${agent.name} ligado de novo`,
                text: 'Responde a partir da próxima mensagem.',
              });
            },
            () => ctx.notify({ title: 'Não deu para ligar de novo', text: 'Use o interruptor.' }),
          );
        },
      });
    } catch (error) {
      setProblem({
        text: problemText(error, 'Não conseguimos desligar. Ele continua ligado; tente de novo.'),
        upgrade: false,
      });
    } finally {
      setToggling(false);
    }
  }

  const number = numbers?.find((n) => n.id === draft.instanceId) ?? agent.number;
  const siblings = (ctx.data?.agents ?? []).filter(
    (a) => a.id !== agent.id && a.number?.id === draft.instanceId && a.status !== 'kept',
  );

  return (
    <>
      <div className="head">
        <div className="ttl">
          <Link className="back" to={paths.agentes}>
            <Icon name="arrow" />
            Agentes
          </Link>
          <h2>{agent.name}</h2>
          <p>
            {agent.number ? agent.number.name : 'Sem número'}
            {agent.number?.phone && (
              <>
                {' · '}
                <span className="mono">{agent.number.phone}</span>
              </>
            )}
          </p>
        </div>
        <div className="ha">
          <StatusPill state={agentState(agent, usage)} />
          <Switch
            on={agent.status === 'enabled'}
            text={agent.status === 'enabled' ? 'Ligado' : 'Desligado'}
            label={`${agent.status === 'enabled' ? 'Desligar' : 'Ligar'} o agente ${agent.name}`}
            disabled={kept || toggling}
            busy={toggling}
            onToggle={() => (agent.status === 'enabled' ? void turnOff() : setAsk('ligar'))}
          />
          <MoreMenu
            items={[
              {
                label: 'Excluir agente',
                icon: 'trash',
                danger: true,
                onSelect: () => setAsk('excluir'),
              },
            ]}
          />
        </div>
      </div>
      {kept && (
        <div className="note-info">
          <Icon name="clock" />
          <span>
            <b>Este agente está guardado.</b>
            {' A configuração continua aqui. Para ligar de novo, volte para um plano Agentes. '}
            <Link to={paths.conta}>Ver planos</Link>
          </span>
        </div>
      )}
      <div className="cols">
        <form
          className="card ed"
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          <div className="tabs" role="tablist" aria-label="Seções do agente">
            {TABS.map((item) => (
              <button
                key={item.id}
                type="button"
                role="tab"
                id={`${tabsId}-${item.id}`}
                aria-selected={tab === item.id}
                aria-controls={`${tabsId}-panel`}
                className={tab === item.id ? 's' : undefined}
                onClick={() => setTab(item.id)}
              >
                {item.label}
              </button>
            ))}
          </div>
          <div
            className="tabbody"
            role="tabpanel"
            id={`${tabsId}-panel`}
            aria-labelledby={`${tabsId}-${tab}`}
          >
            {tab === 'instr' && <InstrTab draft={draft} set={set} />}
            {tab === 'base' && <BaseTab />}
            {tab === 'tools' && <ToolsTab planId={planId} draft={draft} set={set} />}
            {tab === 'num' && (
              <NumberTab
                planId={planId}
                draft={draft}
                set={set}
                numbers={numbers}
                number={number ?? null}
                siblings={siblings}
              />
            )}
          </div>
          {problem && (
            <p className="err" role="alert">
              {problem.text}
              {problem.upgrade && (
                <>
                  {' '}
                  <Link to={paths.conta}>Mudar de plano</Link>
                </>
              )}
            </p>
          )}
          <div className="foot">
            <span className="grow">
              {dirty ? 'Mudanças não salvas.' : 'Tudo salvo. Vale para as próximas mensagens.'}
            </span>
            {dirty && (
              <>
                <button
                  type="button"
                  className="btn gho"
                  disabled={busy}
                  onClick={() => {
                    setDraft(saved);
                    setProblem(null);
                  }}
                >
                  Descartar
                </button>
                <button
                  type="submit"
                  className={`btn pri${busy ? ' l' : ''}`}
                  aria-busy={busy || undefined}
                >
                  {busy && <span className="sp" />}
                  Salvar
                </button>
              </>
            )}
          </div>
        </form>
        <TestCard />
      </div>
      {ask === 'ligar' && (
        <LigarDialog
          api={ctx.api}
          agent={agent}
          usage={usage}
          onClose={() => setAsk(null)}
          onDone={(on) => {
            setAsk(null);
            onSaved(on);
            ctx.notify({
              title: `${on.name} ligado`,
              text: 'Responde a partir da próxima mensagem.',
            });
          }}
        />
      )}
      {ask === 'excluir' && (
        <ExcluirDialog
          api={ctx.api}
          agent={agent}
          onClose={() => setAsk(null)}
          onDone={() => {
            setAsk(null);
            onRemoved();
          }}
        />
      )}
    </>
  );
}

interface TabProps {
  readonly draft: Draft;
  readonly set: (change: Partial<Draft>) => void;
}

function InstrTab({ draft, set }: TabProps) {
  return (
    <div className="form">
      <div className="field">
        <label htmlFor="agente-nome">Nome</label>
        <input
          id="agente-nome"
          className="inp"
          maxLength={100}
          value={draft.name}
          onChange={(event) => set({ name: event.target.value })}
        />
        <div className="hint">Só para você. O cliente não vê.</div>
      </div>
      <div className="field">
        <label htmlFor="agente-instrucoes">Instruções</label>
        <textarea
          id="agente-instrucoes"
          className="inp ta"
          maxLength={20_000}
          value={draft.instructions}
          onChange={(event) => set({ instructions: event.target.value })}
        />
        <div className="hint">
          Escreva como explicaria para alguém novo na recepção. Vale português comum. Para dizer
          quando ele passa para uma pessoa, escreva aqui também (ex.: "se falarem de dor forte,
          passe para uma pessoa").
        </div>
      </div>
    </div>
  );
}

/** Base de conhecimento (quadro 04). O envio de arquivos e páginas ainda não chegou. */
function BaseTab() {
  return (
    <div className="form">
      <div className="drop d" aria-disabled="true">
        <Icon name="upload" />
        <span>Arquivos PDF, DOCX e TXT, páginas do site e perguntas escritas</span>
        <span className="lockt">Em breve</span>
      </div>
      <div className="note-info">
        <Icon name="book" />
        <span>
          O envio de arquivos e páginas ainda está sendo construído. Por enquanto, o agente usa só
          as instruções: escreva lá preços, convênios, horários e o que mais ele precisa saber. Se
          não encontrar, ele diz que não sabe e passa para uma pessoa.
        </span>
      </div>
    </div>
  );
}

function ToolsTab({ planId, draft, set }: TabProps & { readonly planId: string | null }) {
  const toggle = (tool: AgentTool) =>
    set({
      tools: draft.tools.includes(tool)
        ? draft.tools.filter((t) => t !== tool)
        : [...draft.tools, tool],
    });
  return (
    <div className="cfg">
      {TOOLS.map((tool) => {
        const lock = toolLock(planId, tool.id);
        const on = draft.tools.includes(tool.id);
        return (
          <div key={tool.id} className={`r${lock && !on ? ' lock' : ''}`}>
            <span className="ri">
              <Icon name={tool.icon} />
            </span>
            <div>
              <b>{tool.name}</b>
              <span className="d">{lock ? tool.lockedDescription : tool.description}</span>
            </div>
            {lock && !on ? (
              <span className="lockt">
                <Icon name="lock" />
                {lock}
              </span>
            ) : (
              <Switch on={on} label={tool.name} onToggle={() => toggle(tool.id)} />
            )}
          </div>
        );
      })}
      <div className="r">
        <span className="ri">
          <Icon name="users" />
        </span>
        <div>
          <b>Em grupos</b>
          <span className="d">Só responde quando alguém menciona o número. Não dá para mudar.</span>
        </div>
        <span className="lockt">Sempre</span>
      </div>
    </div>
  );
}

interface NumberTabProps extends TabProps {
  readonly planId: string | null;
  readonly numbers: readonly AgentNumber[] | null;
  readonly number: AgentNumber | null;
  readonly siblings: readonly PanelAgent[];
}

function NumberTab({ planId, draft, set, numbers, number, siblings }: NumberTabProps) {
  const multi = planHas(planId, 'multi_agent');
  const routing = draft.routing;
  return (
    <div className="form">
      <div className="field">
        <label htmlFor="agente-numero">Número</label>
        <select
          id="agente-numero"
          className="inp sel"
          value={draft.instanceId ?? ''}
          disabled={numbers === null}
          onChange={(event) => set({ instanceId: event.target.value || null })}
        >
          {draft.instanceId === null && <option value="">Escolha um número</option>}
          {(numbers ?? (number ? [number] : [])).map((n) => (
            <option key={n.id} value={n.id}>
              {n.phone ? `${n.name} · ${n.phone}` : n.name}
            </option>
          ))}
        </select>
      </div>
      <ScheduleEditor value={draft.schedule} onChange={(schedule) => set({ schedule })} />
      {!multi ? (
        <div className="note-info">
          <Icon name="route" />
          <span>
            {`No seu plano cada número tem um agente. Para dividir por horário ou assunto (ex.: vendas e suporte), é a partir do ${lowestPlanName('multi_agent')}. `}
            <Link to={paths.conta}>Ver planos</Link>
          </span>
        </div>
      ) : siblings.length === 0 && routing === null ? (
        <p className="hint">
          Só este agente responde neste número. Para dividir o número, crie outro agente nele.
        </p>
      ) : (
        <RoutingEditor
          routing={routing}
          siblings={siblings}
          onChange={(next) => set({ routing: next })}
        />
      )}
      <div className="field">
        <span className="label">Começar conversa</span>
        <div className="note-info">
          <Icon name="send" />
          <span>
            O agente só começa uma conversa quando o seu sistema pede, pela API (ex.: "vence
            amanhã"). Sozinho, ele só responde.
          </span>
        </div>
      </div>
    </div>
  );
}

function RoutingEditor({
  routing,
  siblings,
  onChange,
}: {
  readonly routing: AgentRouting | null;
  readonly siblings: readonly PanelAgent[];
  readonly onChange: (routing: AgentRouting | null) => void;
}) {
  const by = routing?.by ?? siblings.find((s) => s.routing)?.routing?.by ?? 'schedule';
  const base: AgentRouting = routing ?? { by, fallback: false };
  const count = siblings.length + 1;
  const topicsId = useId();
  return (
    <>
      <div className="field">
        <span className="label">{`Este número tem ${count} agentes. Como dividir?`}</span>
        <Segmented
          label="Como dividir o número"
          value={by}
          options={[
            { value: 'schedule', label: 'Por horário' },
            { value: 'topic', label: 'Por assunto' },
          ]}
          onChange={(value) =>
            onChange({
              by: value,
              fallback: base.fallback,
              ...(value === 'topic' && { topics: base.topics ?? [] }),
            })
          }
        />
      </div>
      {by === 'topic' && (
        <div className="field">
          <label htmlFor={topicsId}>Assuntos deste agente</label>
          <input
            id={topicsId}
            className="inp"
            placeholder="vendas, segunda via de boleto"
            value={(base.topics ?? []).join(', ')}
            onChange={(event) =>
              onChange({
                ...base,
                by: 'topic',
                topics: event.target.value
                  .split(',')
                  .map((t) => t.trim())
                  .filter(Boolean)
                  .slice(0, 20),
              })
            }
          />
          <div className="hint">Separe por vírgula. Até 20.</div>
        </div>
      )}
      <label className="cbx-row">
        <input
          type="checkbox"
          checked={base.fallback}
          onChange={(event) => onChange({ ...base, by, fallback: event.target.checked })}
        />
        <span>
          {by === 'topic'
            ? 'Este agente responde os assuntos que ninguém cobre'
            : 'Este agente responde no resto do tempo e nos feriados'}
        </span>
      </label>
      <div className="route">
        {siblings.map((s) => (
          <div key={s.id} className="rr">
            <b>{s.name}</b>
            <span>
              {s.routing?.fallback
                ? by === 'topic'
                  ? 'Os assuntos que ninguém cobre'
                  : 'No resto do tempo e nos feriados'
                : by === 'topic'
                  ? (s.routing?.topics ?? []).join(', ') || 'sem assuntos'
                  : 'No horário dele'}
            </span>
            <Link className="lnk" to={`${paths.agentes}/${s.id}`}>
              Abrir
            </Link>
          </div>
        ))}
      </div>
    </>
  );
}

/** Testar (coluna da direita). A conversa simulada ainda não chegou ao painel. */
function TestCard() {
  return (
    <section className="card test" aria-label="Testar">
      <div className="th">
        <div className="tt">
          <b>Testar</b>
          <span>Você faz o papel do cliente</span>
        </div>
      </div>
      <div className="tn">
        <Icon name="clock" />
        <span>
          A conversa de teste ainda está sendo construída. Enquanto o agente estiver desligado, nada
          vai para o WhatsApp nem conta na franquia.
        </span>
      </div>
      <div className="msgs">
        <span className="day">Teste</span>
        <p className="mini">Aqui você vai conversar com o agente como se fosse um cliente.</p>
      </div>
      <div className="comp">
        <div className="box" aria-disabled="true">
          <span className="tx">Escreva como se fosse um cliente…</span>
          <span className="btn d sm icon" aria-hidden="true">
            <Icon name="send" />
          </span>
        </div>
      </div>
    </section>
  );
}
