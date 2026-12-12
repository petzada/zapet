// Ferramentas de IA no painel (F5-03, D-94): contrato interno entre a API
// (`apps/api/src/mcp/dashboard.ts`) e o painel (página de autorização e a aba "Ferramentas de IA"
// de API keys, F5-08). Como as outras rotas `/dashboard/*`, não é API pública nem está na
// OpenAPI: quem chama é o painel, com o cookie de sessão do Better Auth. Mora aqui pela regra 1
// do PLANO §1.2.
//
// Autorizar (a ferramenta abre o navegador; o servidor OAuth manda para a página do painel com a
// query assinada do pedido):
// - `GET  /dashboard/mcp/authorize?<query do OAuth>` → `McpAuthorizeInfoBody` (quem pede e os
//   projetos que a pessoa pode escolher).
// - `POST /dashboard/mcp/authorize` → `McpAuthorizeRequest` → `McpAuthorizeResultBody`. O painel
//   segue para `redirect_url` (volta para a ferramenta com o código, ou com `access_denied`).
//
// Lista e desconexão (dono e admin veem todas; membro, só as próprias):
// - `GET  /dashboard/mcp/authorizations?project_id=` → `McpAuthorizationListBody`.
// - `POST /dashboard/mcp/authorizations/{id}/revoke`  → `McpAuthorizationBody` (idempotente, na hora).
//
// Campos em inglês e snake_case (D-17), datas em ISO 8601 UTC. Erros em problem+json (D-21).

/** Prefixo das rotas de ferramentas de IA do painel. */
export const DASHBOARD_MCP_PATH = '/dashboard/mcp';

/** Endereço do MCP para colar na ferramenta (o domínio próprio `mcp.zapet.dev` vem depois). */
export const MCP_SERVER_PATH = '/mcp';

export type McpAuthorizationMode = 'test' | 'live';

/** Uma ferramenta conectada, na lista de Ferramentas de IA. */
export interface McpAuthorizationBody {
  /** Id público, `mcpa_...`. */
  readonly id: string;
  /** Id público do projeto, `proj_...`. */
  readonly project_id: string;
  readonly project_name: string;
  readonly mode: McpAuthorizationMode;
  /** Nome que a ferramenta deu no registro (ex.: "Claude", "Cursor"); `null` se não deu. */
  readonly client_name: string | null;
  readonly client_id: string;
  /** Quem autorizou (dono e admin veem de todos). */
  readonly user_email: string;
  readonly status: 'active' | 'revoked';
  readonly authorized_at: string;
  readonly last_used_at: string | null;
  readonly revoked_at: string | null;
}

export interface McpAuthorizationListBody {
  readonly data: readonly McpAuthorizationBody[];
  readonly has_more: boolean;
}

export interface McpAuthorizeProjectBody {
  /** `proj_...`. */
  readonly id: string;
  readonly name: string;
  readonly is_default: boolean;
}

/** O que a página de autorização mostra antes da escolha. */
export interface McpAuthorizeInfoBody {
  readonly client_id: string;
  readonly client_name: string | null;
  /** E-mail da sessão ("Entrando como ..."). */
  readonly user_email: string;
  readonly projects: readonly McpAuthorizeProjectBody[];
  /** Modo sugerido: teste (D-94). */
  readonly default_mode: McpAuthorizationMode;
  /** Conta suspensa: a página avisa (as tools de escrita recusam). */
  readonly account_status: 'active' | 'suspended';
}

export interface McpAuthorizeRequest {
  /** A query do pedido OAuth, exatamente como chegou na página (assinada pelo servidor). */
  readonly oauth_query: string;
  /** `false` cancela: a ferramenta recebe `access_denied`. */
  readonly accept: boolean;
  /** Obrigatórios com `accept: true`. */
  readonly project_id?: string;
  readonly mode?: McpAuthorizationMode;
}

export interface McpAuthorizeResultBody {
  /** Para onde o painel manda o navegador (a ferramenta, com o código ou o erro). */
  readonly redirect_url: string;
  /** `mcpa_...` da autorização criada; `null` ao cancelar. */
  readonly authorization_id: string | null;
}
