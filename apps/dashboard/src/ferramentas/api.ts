// O que as telas de Ferramentas de IA (F5-08, ferramentas.html) precisam da API. A implementação
// de verdade (`./http.ts`) fala com as rotas `/dashboard/mcp/*` (F5-03, contrato em
// `@zapet/contracts`, `dashboard-mcp.ts`); os testes e o `pnpm dev` usam o fake em memória.
import type { McpAuthorizationMode } from '@zapet/contracts';

export type ToolMode = McpAuthorizationMode;

/** Uma ferramenta conectada (uma autorização do MCP), como a tela usa. */
export interface ConnectedTool {
  /** `mcpa_...`. */
  readonly id: string;
  readonly projectId: string;
  readonly projectName: string;
  readonly mode: ToolMode;
  /** Nome que a ferramenta deu no registro; `null` se não deu. */
  readonly clientName: string | null;
  readonly clientId: string;
  /** Quem autorizou. */
  readonly userEmail: string;
  readonly status: 'active' | 'revoked';
  readonly authorizedAt: string;
  readonly lastUsedAt: string | null;
  readonly revokedAt: string | null;
}

export interface AuthorizeProject {
  readonly id: string;
  readonly name: string;
  readonly isDefault: boolean;
}

/** O que a página de autorização mostra antes da escolha. */
export interface AuthorizeInfo {
  readonly clientId: string;
  readonly clientName: string | null;
  readonly userEmail: string;
  readonly projects: readonly AuthorizeProject[];
  readonly defaultMode: ToolMode;
  readonly accountStatus: 'active' | 'suspended';
}

export type AuthorizeChoice =
  | {
      readonly oauthQuery: string;
      readonly accept: true;
      readonly projectId: string;
      readonly mode: ToolMode;
    }
  | { readonly oauthQuery: string; readonly accept: false };

export interface AuthorizeResult {
  /** Para onde mandar o navegador: a ferramenta, com o código ou com `access_denied`. */
  readonly redirectUrl: string;
  readonly authorizationId: string | null;
}

export interface FerramentasApi {
  /** Ferramentas conectadas; `projectId` `null` junta todos os projetos. */
  list(projectId: string | null): Promise<ConnectedTool[]>;
  /** Desconecta na hora (idempotente). */
  revoke(id: string): Promise<ConnectedTool>;
  /** Quem está pedindo acesso, pela query do pedido OAuth (sem o `?`). */
  authorizeInfo(oauthQuery: string): Promise<AuthorizeInfo>;
  /** Autoriza (projeto e modo) ou cancela. */
  authorize(choice: AuthorizeChoice): Promise<AuthorizeResult>;
}
