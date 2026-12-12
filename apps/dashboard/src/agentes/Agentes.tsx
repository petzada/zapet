// Agentes (design/telas/agentes.html, F8-00; fatia F8-08). Item do menu logo abaixo de
// Instâncias, em todo plano (D-135). Três páginas na mesma rota:
// - `/agentes`: lista e agente selecionado, com a franquia no cabeçalho (quadros 01, 07, 08, 09 e
//   10, folhas S1 e S3);
// - `/agentes/novo`: criar por modelo, depois o número (quadro 02 e S2, "Novo · passo 2");
// - `/agentes/agt_...`: o agente ocupa a página, editor à esquerda e teste à direita (03 a 06).
// As regras de plano são do servidor (402 `plan_upgrade_required`); a tela só mostra o degrau.
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from 'react';
import { Route, Routes } from 'react-router';
import { ALL_PROJECTS, type Mode, type Project, useShell } from '../shell';
import type { AgentesApi, AgentsSummary, PanelAgent } from './api';
import { problemText } from './dialogs';
import { Editor } from './Editor';
import { Lista } from './Lista';
import { Novo } from './Novo';
import { Toast, type ToastState } from './parts';

/** Quanto tempo o toast fica na tela. */
export const TOAST_MS = 6000;

export interface AgentesProps {
  readonly api: AgentesApi;
  readonly toastMs?: number;
}

interface Loaded {
  readonly summary: AgentsSummary;
  readonly agents: readonly PanelAgent[];
}

export interface AgentesContextValue {
  readonly api: AgentesApi;
  readonly mode: Mode;
  /** Projetos em vista: o escolhido na casca, ou todos. */
  readonly scope: readonly Project[];
  /** Onde nasce o agente novo: o projeto escolhido, ou o primeiro. */
  readonly projectId: string;
  /** `null` carregando. */
  readonly data: Loaded | null;
  readonly failed: string | null;
  readonly retry: () => void;
  /** Troca (ou junta) um agente na lista, depois de salvar. */
  readonly put: (agent: PanelAgent) => void;
  readonly drop: (agentId: string) => void;
  readonly notify: (toast: ToastState) => void;
}

const AgentesContext = createContext<AgentesContextValue | null>(null);

export function useAgentes(): AgentesContextValue {
  const value = useContext(AgentesContext);
  if (!value) throw new Error('useAgentes fora de <Agentes>');
  return value;
}

const byNewest = (a: PanelAgent, b: PanelAgent): number => b.createdAt.localeCompare(a.createdAt);

export function Agentes({ api, toastMs = TOAST_MS }: AgentesProps) {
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
  const [toast, setToast] = useState<ToastState | null>(null);

  // `attempt` refaz a carga no "Tentar de novo"; `scopeKey` resume o `scope`.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `attempt` só dispara a nova tentativa.
  useEffect(() => {
    let current = true;
    setData(null);
    setFailed(null);
    Promise.all([api.summary(), ...scope.map((project) => api.list(project.id, shell.mode))]).then(
      ([summary, ...lists]) => {
        if (current) {
          setData({
            summary: summary as AgentsSummary,
            agents: (lists as PanelAgent[][]).flat().sort(byNewest),
          });
        }
      },
      (error: unknown) => {
        if (current) {
          setFailed(problemText(error, 'Nada foi perdido: seus agentes continuam como estavam.'));
        }
      },
    );
    return () => {
      current = false;
    };
  }, [api, scopeKey, shell.mode, attempt]);

  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), toastMs);
    return () => clearTimeout(timer);
  }, [toast, toastMs]);

  const put = useCallback((agent: PanelAgent) => {
    setData((loaded) => {
      if (!loaded) return loaded;
      const exists = loaded.agents.some((a) => a.id === agent.id);
      const agents = exists
        ? loaded.agents.map((a) => (a.id === agent.id ? agent : a))
        : [agent, ...loaded.agents];
      return { ...loaded, agents };
    });
  }, []);
  const drop = useCallback((agentId: string) => {
    setData((loaded) =>
      loaded ? { ...loaded, agents: loaded.agents.filter((a) => a.id !== agentId) } : loaded,
    );
  }, []);
  const retry = useCallback(() => setAttempt((n) => n + 1), []);

  const value: AgentesContextValue = {
    api,
    mode: shell.mode,
    scope,
    projectId: scope[0]?.id ?? allProjects[0]?.id ?? '',
    data,
    failed,
    retry,
    put,
    drop,
    notify: setToast,
  };

  return (
    <AgentesContext.Provider value={value}>
      <Page>
        <Routes>
          <Route index element={<Lista />} />
          <Route path="novo" element={<Novo />} />
          <Route path=":agentId" element={<Editor />} />
        </Routes>
        {toast && <Toast toast={toast} onClose={() => setToast(null)} />}
      </Page>
    </AgentesContext.Provider>
  );
}

function Page({ children }: { readonly children: ReactNode }) {
  return <div className="agentes">{children}</div>;
}
