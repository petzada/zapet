// Casca do painel (F2-20). As páginas usam `useShell()` para ler conta, modo e projeto,
// e entram nas rotas por `shellRoutes({ pages })`.
export { Icon, type IconProps } from './Icon';
export {
  externalLinks,
  type NavItem,
  navItems,
  type PageKey,
  pageTitles,
  paths,
} from './paths';
export { DEFAULT_MODE, MODE_STORAGE_KEY, type Mode, PROJECT_STORAGE_KEY } from './prefs';
export {
  createProjectsApi,
  type ProjectsApi,
  type ProjectsApiOptions,
  workspaceFromProjects,
} from './projects';
export { type ShellRoutesOptions, shellRoutes } from './routes';
export { Segmented, type SegmentedOption, type SegmentedProps } from './Segmented';
export { Shell, type ShellContextValue, type ShellServices, useShell } from './Shell';
export {
  createSessionApi,
  type Me,
  type SessionApi,
  type SessionApiOptions,
  SessionRequestError,
} from './session';
export {
  ALL_PROJECTS,
  ALL_PROJECTS_LABEL,
  DEFAULT_PROJECT_NAME,
  defaultWorkspace,
  type Project,
  SANDBOX_PLAN_LABEL,
  type Workspace,
  type WorkspaceLoader,
} from './workspace';
