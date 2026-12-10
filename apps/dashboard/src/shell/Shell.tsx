// Casca do painel: barra lateral, faixa de aviso e a página da rota (inicio.html, conta.html).
// Carrega a sessão por `GET /auth/me`; sem sessão ou sem conta, manda para a Entrada.
import { watchSystemTheme } from '@zapet/ui';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from 'react';
import { Outlet, useNavigate } from 'react-router';
import { AvatarMenu } from './AvatarMenu';
import { paths } from './paths';
import { getMode, type Mode, resolveProjectId, saveMode, saveProjectId } from './prefs';
import { Sidebar } from './Sidebar';
import type { Me, SessionApi } from './session';
import { defaultWorkspace, type Workspace, type WorkspaceLoader } from './workspace';

export interface ShellServices {
  readonly session: SessionApi;
  /** Organização, plano, projetos e alertas. Sem isso, vale o padrão de quem acabou de entrar. */
  readonly loadWorkspace?: WorkspaceLoader;
}

/** O que as páginas do painel leem da casca. */
export interface ShellContextValue {
  readonly me: Me;
  readonly workspace: Workspace;
  readonly mode: Mode;
  /** Id do projeto escolhido, ou `ALL_PROJECTS`. */
  readonly projectId: string;
}

const ShellContext = createContext<ShellContextValue | null>(null);

export function useShell(): ShellContextValue {
  const value = useContext(ShellContext);
  if (!value) throw new Error('useShell só funciona em página dentro da casca do painel.');
  return value;
}

type Account = { readonly me: Me; readonly workspace: Workspace };
type Problem = 'load' | 'sign_out';

export function Shell({ services }: { readonly services: ShellServices }) {
  const navigate = useNavigate();
  const [account, setAccount] = useState<Account | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [mode, setMode] = useState<Mode>(getMode);
  const [projectId, setProjectId] = useState<string | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const whoRef = useRef<HTMLButtonElement | null>(null);
  const menuId = useId();

  const load = useCallback(
    async (isCurrent: () => boolean): Promise<void> => {
      setProblem(null);
      try {
        const me = await services.session.me();
        if (!isCurrent()) return;
        if (!me?.account || me.terms.needs_acceptance) {
          navigate(paths.entrar, { replace: true });
          return;
        }
        const workspace = services.loadWorkspace
          ? await services.loadWorkspace(me)
          : defaultWorkspace(me);
        if (!isCurrent()) return;
        setProjectId(resolveProjectId(workspace.projects));
        setAccount({ me, workspace });
      } catch {
        if (isCurrent()) setProblem('load');
      }
    },
    [services, navigate],
  );

  useEffect(() => {
    let current = true;
    void load(() => current);
    return () => {
      current = false;
    };
  }, [load]);

  // Com a escolha em "Sistema", o painel acompanha a troca de tema do aparelho.
  useEffect(() => watchSystemTheme(), []);

  const closeMenu = useCallback(() => setMenuOpen(false), []);

  function changeMode(next: Mode): void {
    saveMode(next);
    setMode(next);
  }

  function changeProject(id: string): void {
    saveProjectId(id);
    setProjectId(id);
  }

  async function signOut(): Promise<void> {
    setMenuOpen(false);
    try {
      await services.session.signOut();
    } catch {
      setProblem('sign_out');
      return;
    }
    navigate(paths.entrar, { replace: true, state: { signedOut: true } });
  }

  const context = useMemo<ShellContextValue | null>(
    () => (account && projectId ? { ...account, mode, projectId } : null),
    [account, mode, projectId],
  );

  return (
    <div className="app shell">
      <Sidebar
        account={account}
        mode={mode}
        onModeChange={changeMode}
        projectId={projectId}
        onProjectChange={changeProject}
        menuId={menuId}
        menuOpen={menuOpen}
        onToggleMenu={() => setMenuOpen((open) => !open)}
        whoRef={whoRef}
      />
      <main className="main" aria-busy={!context && !problem}>
        {/* Uma faixa por vez; a mais grave ganha (inicio.html, S1). */}
        {problem === 'load' ? (
          <div className="banner err" role="alert">
            <span className="bt">
              <b>Não conseguimos carregar sua conta.</b> Confira a internet e tente de novo.
            </span>
            <span className="ba">
              <button type="button" className="btn sec sm" onClick={() => void load(() => true)}>
                Tentar de novo
              </button>
            </span>
          </div>
        ) : problem === 'sign_out' ? (
          <div className="banner err" role="alert">
            <span className="bt">
              <b>Não conseguimos sair.</b> Você continua logado. Tente de novo.
            </span>
          </div>
        ) : (
          mode === 'test' && (
            <div className="banner test">
              Modo teste · só o seu WhatsApp do cadastro recebe de verdade
            </div>
          )
        )}
        {context && (
          <ShellContext.Provider value={context}>
            <Outlet />
          </ShellContext.Provider>
        )}
      </main>
      {menuOpen && account && (
        <AvatarMenu
          id={menuId}
          user={account.me.user}
          invoiceOpen={account.workspace.invoiceOpen}
          anchor={whoRef}
          onClose={closeMenu}
          onSignOut={() => void signOut()}
        />
      )}
    </div>
  );
}
