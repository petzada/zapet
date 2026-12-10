// Projetos da conta para o seletor global (D-80): `GET /dashboard/projects`
// (apps/api/src/projects, F2-02), com a sessão do painel. O `fetch` é injetável.
import { SessionRequestError } from './session';
import { defaultWorkspace, type Project, type WorkspaceLoader } from './workspace';

export interface ProjectsApi {
  /** Projetos da conta, com o padrão primeiro. */
  list(): Promise<Project[]>;
}

export interface ProjectsApiOptions {
  /** Origem da API, sem barra no fim. */
  readonly baseUrl: string;
  readonly fetch?: typeof fetch;
}

interface ProjectListBody {
  readonly data?: readonly { readonly id?: unknown; readonly name?: unknown }[];
}

export function createProjectsApi(options: ProjectsApiOptions): ProjectsApi {
  const baseUrl = options.baseUrl.replace(/\/+$/, '');
  return {
    async list() {
      const response = await (options.fetch ?? globalThis.fetch)(`${baseUrl}/dashboard/projects`, {
        credentials: 'include',
        headers: { Accept: 'application/json' },
      });
      if (!response.ok) throw new SessionRequestError(response.status);
      const body = (await response.json()) as ProjectListBody;
      return (body.data ?? []).flatMap((item) =>
        typeof item.id === 'string' && typeof item.name === 'string'
          ? [{ id: item.id, name: item.name }]
          : [],
      );
    },
  };
}

/**
 * O padrão de quem acabou de entrar, com os projetos de verdade da conta.
 * Plano e alertas continuam no padrão até as APIs deles chegarem (F4, F3).
 */
export function workspaceFromProjects(projects: ProjectsApi): WorkspaceLoader {
  return async (me) => {
    const base = defaultWorkspace(me);
    const list = await projects.list();
    return list.length > 0 ? { ...base, projects: list } : base;
  };
}
