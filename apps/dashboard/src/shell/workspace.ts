// O que a casca mostra além da sessão: organização, plano, projetos e alertas.
// Enquanto as APIs de projetos (F2-02) e de cobrança (F4) não chegam, vale o padrão de
// quem acabou de entrar: um projeto ("Meu projeto", D-80) e o sandbox sem plano.
import type { Me } from './session';

export interface Project {
  readonly id: string;
  readonly name: string;
}

export interface Workspace {
  /** Nome da organização, no card do rodapé. */
  readonly orgName: string;
  /** Linha de plano sob o nome, por exemplo "Constructor · 12 instâncias". */
  readonly planLabel: string;
  readonly projects: readonly Project[];
  /** Instâncias pedindo atenção: vira o número ao lado de "Instâncias". */
  readonly instanceAlerts: number;
  /** Fatura em aberto: ponto vermelho no avatar e na linha "Conta e faturas". */
  readonly invoiceOpen: boolean;
}

export type WorkspaceLoader = (me: Me) => Promise<Workspace>;

export const DEFAULT_PROJECT_NAME = 'Meu projeto';
export const SANDBOX_PLAN_LABEL = 'Sandbox · sem plano ainda';
/** Seleção que junta todos os projetos, quando a organização tem mais de um. */
export const ALL_PROJECTS = 'all';
export const ALL_PROJECTS_LABEL = 'Todos os projetos';

export function defaultWorkspace(me: Me): Workspace {
  return {
    orgName: me.user.name.trim() || me.user.email,
    planLabel: SANDBOX_PLAN_LABEL,
    projects: [{ id: me.account?.default_project_id ?? 'default', name: DEFAULT_PROJECT_NAME }],
    instanceAlerts: 0,
    invoiceOpen: false,
  };
}

/** Iniciais do avatar: primeira letra dos dois primeiros nomes ("Rafaela Cristina" vira "RC"). */
export function initials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  const letters = words.slice(0, 2).map((word) => [...word][0] ?? '');
  return letters.join('').toUpperCase();
}
