// Endereços do MCP remoto (F5-03, D-94). Nada aqui é segredo.
//
// - Recurso protegido (RFC 8707/9728): `<BETTER_AUTH_URL>/mcp`. Os access tokens saem presos a
//   ele (`aud`), e o MCP só aceita token com esse `aud`.
// - Página de autorização (`ferramentas.html`, quadros 03 a 05 e S1): onde a pessoa entra (se
//   precisar), escolhe o projeto e o modo e autoriza. Mora no painel; a URL vem de
//   `MCP_AUTHORIZE_URL` e, sem ele, é `<primeira origem do painel>/autorizar`.

/** Caminho do MCP no Worker da API. */
export const MCP_PATH = '/mcp';
/** Caminho da página de autorização no painel, quando `MCP_AUTHORIZE_URL` não vem configurado. */
export const DEFAULT_AUTHORIZE_PATH = '/autorizar';
/** Metadados do recurso protegido (RFC 9728), na raiz do domínio da API. */
export const PROTECTED_RESOURCE_METADATA_PATH = `/.well-known/oauth-protected-resource${MCP_PATH}`;
/**
 * Claim do access token com o id da autorização (projeto + modo) que a pessoa escolheu. URI
 * como nome, para não colidir com claims registrados.
 */
export const AUTHORIZATION_CLAIM = 'https://zapet.dev/mcp_authorization';
/** Escopos que as ferramentas podem pedir. O alcance de verdade é o da autorização. */
export const MCP_SCOPES = ['openid', 'offline_access'] as const;
/** Access token curto: a desconexão corta na hora de qualquer jeito (o MCP confere o banco). */
export const ACCESS_TOKEN_TTL_SECONDS = 60 * 60;
/**
 * Registro dinâmico aberto (RFC 7591), por IP (`cf-connecting-ip`): uma ferramenta se registra
 * uma vez por conexão, então 10 por hora sobra para uso normal e segura o abuso (PLANO §1.2
 * regra 8). Abaixo do padrão do plugin (5 por minuto).
 */
export const CLIENT_REGISTRATION_RATE_LIMIT = { window: 60 * 60, max: 10 } as const;
/** A escolha de projeto e modo vale até o primeiro token sair, como o pedido OAuth (10 min). */
export const PENDING_AUTHORIZATION_TTL_SECONDS = 10 * 60;

/** Recurso protegido do MCP, a partir da origem pública da API. */
export function mcpResource(baseURL: string): string {
  return `${new URL(baseURL).origin}${MCP_PATH}`;
}

/** URL dos metadados do recurso, anunciada no `WWW-Authenticate` do 401. */
export function protectedResourceMetadataUrl(baseURL: string): string {
  return `${new URL(baseURL).origin}${PROTECTED_RESOURCE_METADATA_PATH}`;
}

/**
 * Página de autorização: `MCP_AUTHORIZE_URL`, senão `/autorizar` na primeira origem do painel
 * (a primeira de `trustedOrigins` diferente da própria API), senão na própria API.
 */
export function authorizePageUrl(
  configured: string | undefined,
  baseURL: string,
  trustedOrigins: readonly string[],
): string {
  const explicit = configured?.trim();
  if (explicit) return explicit;
  const api = new URL(baseURL).origin;
  const panel = trustedOrigins.find((origin) => origin !== api) ?? api;
  return `${panel.replace(/\/+$/, '')}${DEFAULT_AUTHORIZE_PATH}`;
}
