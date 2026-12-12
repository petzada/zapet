// Textos fixos de Ferramentas de IA (ferramentas.html) e o jeito de cada ferramenta instalar o
// MCP do Zapet. Nenhum jeito leva key: a ferramenta abre o navegador e a pessoa autoriza na
// página `/autorizar` (D-94).
import { MCP_SERVER_PATH } from '@zapet/contracts';
import type { Snippet } from '../inicio';
import type { ToolMode } from './api';

export const TOOL_IDS = ['cursor', 'claude_code', 'claude_desktop', 'windsurf', 'vscode'] as const;
export type InstallToolId = (typeof TOOL_IDS)[number];

export const TOOL_NAMES: Record<InstallToolId, string> = {
  cursor: 'Cursor',
  claude_code: 'Claude Code',
  claude_desktop: 'Claude Desktop',
  windsurf: 'Windsurf',
  vscode: 'VS Code',
};

/** Ferramenta marcada de saída: a das 2 perguntas do 1º acesso, se for uma destas; senão o Cursor. */
export function preferredTool(answer: string | undefined): InstallToolId {
  return (TOOL_IDS as readonly string[]).includes(answer ?? '')
    ? (answer as InstallToolId)
    : 'cursor';
}

/** Endereço do MCP para colar na ferramenta. O domínio próprio (`mcp.zapet.dev`) vem depois. */
export function mcpUrl(apiOrigin: string): string {
  return `${apiOrigin.replace(/\/+$/, '')}${MCP_SERVER_PATH}`;
}

/** Botão "Adicionar ao Cursor": o link de instalação do próprio Cursor, com o endereço do MCP. */
export function cursorInstallLink(url: string): string {
  const config = btoa(JSON.stringify({ url }));
  return `cursor://anysphere.cursor-deeplink/mcp/install?name=zapet&config=${encodeURIComponent(config)}`;
}

export interface InstallSteps {
  /** Frase antes do bloco de código. */
  readonly lead?: string;
  /** Frase depois do bloco. */
  readonly after?: string;
  readonly snippet: Snippet;
}

const json = (value: unknown): string => JSON.stringify(value, null, 2);

/** Como instalar em cada ferramenta (quadros 01 e 02, "Outras ferramentas" da S2). */
export function installSteps(tool: InstallToolId, url: string): InstallSteps {
  switch (tool) {
    case 'cursor':
      return {
        lead: 'Ou cole em .cursor/mcp.json:',
        snippet: snippet('mcp.json', json({ mcpServers: { zapet: { url } } })),
      };
    case 'claude_code':
      return {
        after: 'Na primeira chamada o Claude abre o navegador para você autorizar.',
        snippet: snippet('Terminal', `claude mcp add --transport http zapet ${url}`),
      };
    case 'claude_desktop':
      return {
        lead: 'Em Configurações › Conectores, clique em "Adicionar conector personalizado" e cole o endereço:',
        after: 'O Claude abre o navegador para você autorizar.',
        snippet: snippet('Endereço', url),
      };
    case 'windsurf':
      return {
        lead: 'Cole em ~/.codeium/windsurf/mcp_config.json:',
        snippet: snippet('mcp_config.json', json({ mcpServers: { zapet: { serverUrl: url } } })),
      };
    case 'vscode':
      return {
        lead: 'Cole em .vscode/mcp.json:',
        snippet: snippet('mcp.json', json({ servers: { zapet: { type: 'http', url } } })),
      };
  }
}

function snippet(label: string, text: string): Snippet {
  return { id: label, label, copyLabel: 'Copiar', text, wrap: false };
}

/**
 * O que a IA pode e não pode (quadros 01, 03 e 04). Vale para a autorização inteira, inclusive
 * as tools de mensagens e agentes que entram depois (D-141): a pessoa autoriza sabendo disso.
 */
export const CAN = [
  'Criar instâncias e gerar link de conexão',
  'Configurar o webhook e ver as entregas',
  'Gerar código para a sua stack',
  'Montar, testar e ligar agentes',
  'Ler, buscar e enviar mensagens, sem limite por dia',
] as const;

export const CANNOT = ['Criar instância paga além do plano', 'Ver ou criar API keys'] as const;

export const MODE_LABEL: Record<ToolMode, string> = { test: 'teste', live: 'produção' };

/** Nome da ferramenta na tela: o do registro, ou um genérico. */
export function toolName(clientName: string | null): string {
  return clientName?.trim() || 'Ferramenta sem nome';
}

/** Duas letras para o quadradinho da ferramenta ("Cu", "Cl"). */
export function toolInitials(clientName: string | null): string {
  const name = clientName?.trim() ?? '';
  const letters = [...name].filter((char) => /\p{L}|\p{N}/u.test(char));
  if (letters.length === 0) return '?';
  return `${letters[0]?.toUpperCase()}${letters[1]?.toLowerCase() ?? ''}`;
}
