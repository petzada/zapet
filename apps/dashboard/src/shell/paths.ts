// Rotas do painel e endereços de fora. Um lugar só, para as telas não espalharem caminho.
import type { IconName } from '@zapet/ui';

export const paths = {
  inicio: '/',
  playground: '/playground',
  instancias: '/instancias',
  agentes: '/agentes',
  webhooks: '/webhooks',
  inbox: '/inbox',
  keys: '/keys',
  ajuda: '/ajuda',
  conta: '/conta',
  perfil: '/conta/perfil',
  notificacoes: '/conta/notificacoes',
  /** Membros de time e marca do link de conexão (F7-02), pelo menu do avatar. */
  time: '/time',
  entrar: '/entrar',
  /** Autorização das ferramentas de IA (MCP, F5-08), fora da casca como a Entrada. */
  autorizar: '/autorizar',
  /** Autorização do terminal (`npx zapet login`, F5-02/F5-08), fora da casca. */
  cli: '/cli',
} as const;

export type PageKey = Exclude<keyof typeof paths, 'entrar' | 'autorizar' | 'cli'>;

/** Páginas com rotas filhas (ex.: `/agentes/novo`, `/agentes/agt_...`). */
export const nestedPages: ReadonlySet<PageKey> = new Set<PageKey>(['agentes']);

/**
 * Endereços de fora, pela configuração do build (`VITE_DOCS_URL`, `VITE_STATUS_URL`).
 * Sem valor, o item aparece como texto, sem link quebrado.
 */
export const externalLinks: { readonly docs?: string; readonly status?: string } = {
  ...(import.meta.env.VITE_DOCS_URL && { docs: import.meta.env.VITE_DOCS_URL }),
  ...(import.meta.env.VITE_STATUS_URL && { status: import.meta.env.VITE_STATUS_URL }),
};

export const pageTitles: Record<PageKey, string> = {
  inicio: 'Início',
  playground: 'Playground',
  instancias: 'Instâncias',
  agentes: 'Agentes',
  webhooks: 'Webhooks',
  inbox: 'Inbox',
  keys: 'API keys',
  ajuda: 'Ajuda',
  conta: 'Conta e faturas',
  perfil: 'Perfil',
  notificacoes: 'Notificações',
  time: 'Time e marca',
};

export interface NavItem {
  readonly key: PageKey;
  readonly icon: IconName;
}

/** Itens da barra lateral, na ordem do desenho (`side()` em design/telas/shell.js). */
export const navItems: readonly NavItem[] = [
  { key: 'inicio', icon: 'home' },
  { key: 'playground', icon: 'play' },
  { key: 'instancias', icon: 'phone' },
  // Logo abaixo de Instâncias, em todo plano: no API, a tela mostra a oferta (D-135).
  { key: 'agentes', icon: 'bot' },
  { key: 'webhooks', icon: 'hook' },
  { key: 'inbox', icon: 'inbox' },
  { key: 'keys', icon: 'key' },
  { key: 'ajuda', icon: 'smile' },
];
