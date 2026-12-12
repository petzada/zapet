// Modais da tela Agentes (agentes.html, folha S2): ligar e excluir. Desligar no computador não tem
// modal: é na hora, com "Desfazer" no toast. A moldura (foco preso, Esc) é a de Instâncias.
import { useState } from 'react';
import { Dialog, Foot } from '../instancias/dialogs';
import type { AgentesApi, AgentsUsage, PanelAgent } from './api';
import { formatCount, scheduleText } from './format';
import { AgentesRequestError } from './http';

/**
 * O que dizer quando uma chamada falha: o próximo passo que a API mandou (`hint` do
 * problem+json), ou o que aconteceu (`detail`). Sem resposta da API, o texto da tela.
 */
export function problemText(error: unknown, fallback: string): string {
  if (error instanceof AgentesRequestError) return error.hint ?? error.detail ?? fallback;
  return fallback;
}

/** O plano não libera: o erro pede para mudar de plano (402 `plan_upgrade_required`). */
export const needsUpgrade = (error: unknown): boolean =>
  error instanceof AgentesRequestError && error.code === 'plan_upgrade_required';

export interface LigarDialogProps {
  readonly api: AgentesApi;
  readonly agent: PanelAgent;
  readonly usage: AgentsUsage | null;
  readonly onDone: (agent: PanelAgent) => void;
  readonly onClose: () => void;
}

/** "Ligar o agente?" (S2): onde ele responde, o que acontece no celular e na franquia. */
export function LigarDialog({ api, agent, usage, onDone, onClose }: LigarDialogProps) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  async function confirm(): Promise<void> {
    if (busy) return;
    setBusy(true);
    setProblem(null);
    try {
      onDone(await api.update(agent.id, { enabled: true }));
    } catch (error) {
      setProblem(problemText(error, 'Não conseguimos ligar agora. Nada mudou; tente de novo.'));
      setBusy(false);
    }
  }

  const where = agent.number?.phone ?? agent.number?.name ?? 'número dele';
  const when = scheduleText(agent.schedule);
  return (
    <Dialog
      title={`Ligar o agente ${agent.name}?`}
      busy={busy}
      onClose={onClose}
      onSubmit={() => void confirm()}
    >
      <ul>
        <li>
          {'Ele responde as conversas individuais do '}
          <b>{where}</b>
          {when === 'o tempo todo' ? ', o tempo todo.' : `, ${when}.`}
        </li>
        <li>Em grupos, só quando alguém menciona o número.</li>
        <li>Quando você responde pelo celular, ele pausa naquela conversa.</li>
        {usage ? (
          <li>
            {`Cada contato atendido conta 1 na franquia: ${formatCount(usage.served)} de ${formatCount(usage.included)} usados neste mês.`}
          </li>
        ) : null}
        {agent.mode === 'test' ? <li>No modo teste, responde só as mensagens simuladas.</li> : null}
      </ul>
      {problem && (
        <p className="limit" role="alert">
          {problem}
        </p>
      )}
      <Foot busy={busy} onClose={onClose} confirm="Ligar agente" />
    </Dialog>
  );
}

export interface ExcluirDialogProps {
  readonly api: AgentesApi;
  readonly agent: PanelAgent;
  readonly onDone: () => void;
  readonly onClose: () => void;
}

/** "Excluir o agente?" (S2): pede o nome. As conversas ficam na Inbox. */
export function ExcluirDialog({ api, agent, onDone, onClose }: ExcluirDialogProps) {
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const matches = typed.trim() === agent.name.trim();

  async function confirm(): Promise<void> {
    if (busy || !matches) return;
    setBusy(true);
    setProblem(null);
    try {
      await api.remove(agent.id);
      onDone();
    } catch (error) {
      setProblem(problemText(error, 'Não conseguimos excluir agora. Nada mudou; tente de novo.'));
      setBusy(false);
    }
  }

  return (
    <Dialog
      title={`Excluir o agente "${agent.name}"?`}
      busy={busy}
      onClose={onClose}
      onSubmit={() => void confirm()}
    >
      <ul>
        <li>Instruções, base de conhecimento e ferramentas são apagadas.</li>
        <li>As conversas que ele teve continuam na Inbox.</li>
        <li>Não dá para desfazer.</li>
      </ul>
      <div className="field">
        <label htmlFor="agente-excluir-nome">Digite o nome do agente para confirmar</label>
        <input
          id="agente-excluir-nome"
          className="inp"
          autoComplete="off"
          value={typed}
          onChange={(event) => setTyped(event.target.value)}
        />
      </div>
      {problem && (
        <p className="limit" role="alert">
          {problem}
        </p>
      )}
      <Foot busy={busy} onClose={onClose} confirm="Excluir agente" danger disabled={!matches} />
    </Dialog>
  );
}
