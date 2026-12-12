// Novo agente (agentes.html, quadro 02 e folha S2 "Novo · passo 2"): escolher o modelo, depois o
// número e o nome. Cada modelo já vem com instruções e ferramentas; o agente nasce desligado,
// pronto para testar. O modelo que o plano não libera aparece com o degrau (folha S1).
// Com "Todos os projetos" na casca e mais de um projeto, o passo 2 pede o projeto antes do
// número: o agente nunca nasce num projeto que a pessoa não escolheu.
import { useEffect, useId, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { Icon, paths } from '../shell';
import { useAgentes } from './Agentes';
import type { AgentNumber, AgentTemplate } from './api';
import { needsUpgrade, problemText } from './dialogs';
import { planHas, TEMPLATES, templateLock, templateUses } from './format';

const MAX_NAME = 100;

export function Novo() {
  const ctx = useAgentes();
  const navigate = useNavigate();
  const [step, setStep] = useState<1 | 2>(1);
  const [template, setTemplate] = useState<AgentTemplate | null>(null);
  const [numbers, setNumbers] = useState<readonly AgentNumber[] | null>(null);
  const [numbersFailed, setNumbersFailed] = useState(false);
  const [instanceId, setInstanceId] = useState<string | null>(null);
  const onlyProject = ctx.scope.length === 1 ? (ctx.scope[0]?.id ?? null) : null;
  const [projectId, setProjectId] = useState<string | null>(onlyProject);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<{ text: string; upgrade: boolean } | null>(null);

  const groupName = useId();
  const planId = ctx.data?.summary.plan?.id ?? null;
  const agents = ctx.data?.agents ?? [];
  const chosen = TEMPLATES.find((t) => t.id === template) ?? null;
  const chosenLock = chosen ? templateLock(planId, chosen) : null;

  useEffect(() => {
    setProjectId(onlyProject);
  }, [onlyProject]);

  useEffect(() => {
    setNumbers(null);
    setNumbersFailed(false);
    setInstanceId(null);
    if (!projectId) return;
    let current = true;
    ctx.api.numbers(projectId, ctx.mode).then(
      (list) => {
        if (current) setNumbers(list);
      },
      () => {
        if (current) setNumbersFailed(true);
      },
    );
    return () => {
      current = false;
    };
  }, [ctx.api, projectId, ctx.mode]);

  const back = (
    <Link className="back" to={paths.agentes}>
      <Icon name="arrow" />
      Agentes
    </Link>
  );
  const head = (
    <div className="head">
      <div className="ttl">
        {back}
        <h2>Novo agente</h2>
      </div>
      <div className="ha">
        <Link className="btn gho" to={paths.agentes}>
          Cancelar
        </Link>
      </div>
    </div>
  );

  if (ctx.data && !planHas(planId, 'agent')) {
    return (
      <>
        {head}
        <div className="wz">
          <div className="note-info">
            <Icon name="lock" />
            <span>
              {'O seu plano não tem agente de IA. '}
              <Link to={paths.conta}>Ver planos Agentes</Link>
            </span>
          </div>
        </div>
      </>
    );
  }

  async function create(): Promise<void> {
    if (busy || !template || !instanceId || !projectId) return;
    setBusy(true);
    setProblem(null);
    try {
      const clean = name.trim().replace(/\s+/g, ' ');
      const agent = await ctx.api.create({
        projectId,
        mode: ctx.mode,
        instanceId,
        template,
        ...(clean && { name: clean }),
      });
      ctx.put(agent);
      ctx.notify({
        title: `${agent.name} criado`,
        text: 'Nasce desligado. Teste antes de ligar.',
      });
      navigate(`${paths.agentes}/${agent.id}`);
    } catch (error) {
      setProblem({
        text: problemText(error, 'Não conseguimos criar agora. Nada foi criado; tente de novo.'),
        upgrade: needsUpgrade(error),
      });
      setBusy(false);
    }
  }

  const trail = (
    <ol className="trail" aria-label="Passos">
      <li className={`tp ${step === 1 ? 'now' : 'done'}`}>
        <span className="no">{step === 1 ? '1' : <Icon name="check" />}</span>
        {step === 1 || !chosen ? 'Modelo' : chosen.title}
      </li>
      <li className="sep" aria-hidden="true" />
      <li className={`tp ${step === 2 ? 'now' : 'next'}`}>
        <span className="no">2</span>
        Número
      </li>
    </ol>
  );

  if (step === 1) {
    return (
      <>
        {head}
        <div className="wz">
          {trail}
          <div>
            <h2>Por onde começar?</h2>
            <p className="lead">
              Escolha o mais parecido com o que você quer. Tudo pode ser mudado depois.
            </p>
          </div>
          <fieldset className="mdls">
            <legend className="sr">Modelos</legend>
            {TEMPLATES.map((t) => {
              const lock = templateLock(planId, t);
              const uses = templateUses(t);
              return (
                <label
                  key={t.id}
                  className={`mdl${template === t.id ? ' s' : ''}${lock ? ' d' : ''}`}
                >
                  <input
                    type="radio"
                    name={`${groupName}-modelo`}
                    checked={template === t.id}
                    onChange={() => setTemplate(t.id)}
                  />
                  {lock && (
                    <span className="lockt">
                      <Icon name="lock" />
                      {lock}
                    </span>
                  )}
                  <span className="mi3">
                    <Icon name={t.icon} />
                  </span>
                  <b>{t.title}</b>
                  <span className="p">{t.description}</span>
                  {uses.length > 0 && (
                    <span className="uses">
                      {uses.map((u) => (
                        <span key={u}>{u}</span>
                      ))}
                    </span>
                  )}
                </label>
              );
            })}
          </fieldset>
          {chosenLock && (
            <div className="note-info">
              <Icon name="lock" />
              <span>
                {`Este modelo vem a partir do ${chosenLock}. `}
                <Link to={paths.conta}>Mudar de plano</Link>
                {' ou escolha Atendimento e dúvidas ou Do zero.'}
              </span>
            </div>
          )}
          <div className="foot">
            <span className="grow">
              Também dá para pedir ao Claude: "crie um agente de agendamento no número da recepção".
            </span>
            <button
              type="button"
              className={`btn pri${!template || chosenLock ? ' d' : ''}`}
              disabled={!template || chosenLock !== null}
              onClick={() => setStep(2)}
            >
              Continuar
            </button>
          </div>
        </div>
      </>
    );
  }

  const agentsOn = (id: string) =>
    agents.filter((a) => a.number?.id === id && a.status !== 'kept').map((a) => a.name);

  return (
    <>
      {head}
      <form
        className="wz"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          void create();
        }}
      >
        {trail}
        <div>
          <h2>Em qual número?</h2>
        </div>
        {ctx.scope.length > 1 && (
          <div className="field">
            <label htmlFor="agente-novo-projeto">Projeto</label>
            <select
              id="agente-novo-projeto"
              className="inp"
              required
              value={projectId ?? ''}
              onChange={(event) => setProjectId(event.target.value || null)}
            >
              <option value="" disabled>
                Escolha o projeto
              </option>
              {ctx.scope.map((project) => (
                <option key={project.id} value={project.id}>
                  {project.name}
                </option>
              ))}
            </select>
            <div className="hint">O agente fica neste projeto e só usa os números dele.</div>
          </div>
        )}
        {!projectId ? null : numbersFailed ? (
          <p className="err" role="alert">
            Não conseguimos carregar os números. Volte e tente de novo.
          </p>
        ) : numbers === null ? (
          <div role="status" aria-busy="true" aria-label="Carregando os números">
            <div className="sk row" />
            <div className="sk row" />
          </div>
        ) : numbers.length === 0 ? (
          <div className="note-info">
            <Icon name="phone" />
            <span>
              {ctx.mode === 'test'
                ? 'Este projeto ainda não tem instância de teste. '
                : 'Este projeto ainda não tem número conectado. '}
              <Link to={paths.instancias}>Criar em Instâncias</Link>
            </span>
          </div>
        ) : (
          <fieldset className="opts">
            <legend className="sr">Números</legend>
            {numbers.map((n) => {
              const on = agentsOn(n.id);
              return (
                <label key={n.id} className={`opt${instanceId === n.id ? ' s' : ''}`}>
                  <input
                    type="radio"
                    name={`${groupName}-numero`}
                    checked={instanceId === n.id}
                    onChange={() => setInstanceId(n.id)}
                  />
                  <span>
                    <b>{n.name}</b>
                    <span>
                      {[
                        n.phone ?? 'sem número conectado',
                        on.length ? `já tem ${on.join(' e ')}` : 'sem agente',
                      ].join(' · ')}
                    </span>
                  </span>
                </label>
              );
            })}
          </fieldset>
        )}
        <div className="field">
          <label htmlFor="agente-novo-nome">Nome</label>
          <input
            id="agente-novo-nome"
            className="inp"
            maxLength={MAX_NAME}
            placeholder={chosen?.title ?? ''}
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
          <div className="hint">Só para você. O cliente não vê.</div>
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
          <button type="button" className="btn gho" onClick={() => setStep(1)}>
            Voltar
          </button>
          <span className="grow">Nasce desligado. Você testa antes de ligar.</span>
          <button
            type="submit"
            className={`btn pri${busy ? ' l' : ''}${!instanceId ? ' d' : ''}`}
            disabled={!instanceId}
            aria-busy={busy || undefined}
          >
            {busy && <span className="sp" />}
            Criar agente
          </button>
        </div>
      </form>
    </>
  );
}
