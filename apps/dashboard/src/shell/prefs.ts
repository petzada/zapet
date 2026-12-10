// Escolhas da casca guardadas neste navegador: modo (D-26) e projeto (D-80).
import { ALL_PROJECTS, type Project } from './workspace';

export type Mode = 'test' | 'live';

export const MODE_STORAGE_KEY = 'zapet-mode';
export const PROJECT_STORAGE_KEY = 'zapet-project';
/** Quem chega começa no sandbox. */
export const DEFAULT_MODE: Mode = 'test';

function read(key: string): string | null {
  try {
    return globalThis.localStorage?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

function write(key: string, value: string): void {
  try {
    globalThis.localStorage?.setItem(key, value);
  } catch {
    // Storage bloqueado: a escolha vale só para esta página.
  }
}

export function getMode(): Mode {
  const saved = read(MODE_STORAGE_KEY);
  return saved === 'test' || saved === 'live' ? saved : DEFAULT_MODE;
}

export function saveMode(mode: Mode): void {
  write(MODE_STORAGE_KEY, mode);
}

/** Projeto salvo, se ainda existe; senão o primeiro. "Todos" só vale com mais de um projeto. */
export function resolveProjectId(projects: readonly Project[]): string {
  const saved = read(PROJECT_STORAGE_KEY);
  if (saved === ALL_PROJECTS && projects.length > 1) return ALL_PROJECTS;
  if (saved && projects.some((project) => project.id === saved)) return saved;
  return projects[0]?.id ?? ALL_PROJECTS;
}

export function saveProjectId(id: string): void {
  write(PROJECT_STORAGE_KEY, id);
}
