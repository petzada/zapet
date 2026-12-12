// Servidor OAuth do MCP (F5-03, D-94, D-122.7): o plugin `mcp()` do Better Auth (OAuth 2.1 com
// PKCE, registro dinâmico RFC 7591, metadados RFC 8414/9728), com o `jwt()` assinando os access
// tokens (RFC 9068, presos ao recurso `<api>/mcp`). Sem `oauthProvider()` junto: o `mcp()` já é
// o provider (fornecedores/stack.md §7). Entra no mesmo Better Auth do login do painel, criado
// por requisição (nada de conexão aberta no escopo do módulo).
//
// Projeto e modo (D-94): depois do login, o `postLogin` manda a pessoa para a página de
// autorização do painel, que grava a escolha (`./store.ts`) e consente. O id dessa escolha é o
// `referenceId` do consentimento e dos tokens, e vai no access token no claim
// `AUTHORIZATION_CLAIM`. Sem escolha pendente na sessão, nenhum código OAuth sai.
import { mcp } from '@better-auth/mcp';
import type { Db } from '@zapet/db';
import { APIError } from 'better-auth/api';
import { jwt } from 'better-auth/plugins/jwt';
import {
  ACCESS_TOKEN_TTL_SECONDS,
  AUTHORIZATION_CLAIM,
  authorizePageUrl,
  CLIENT_REGISTRATION_RATE_LIMIT,
  MCP_SCOPES,
  mcpResource,
} from './config.js';
import { JWT_SCHEMA, OAUTH_SCHEMA } from './oauth-schema.js';
import { findPendingAuthorization, markAuthorized } from './store.js';

export interface McpOAuthInput {
  readonly db: Db;
  /** Origem pública da API (`BETTER_AUTH_URL`). */
  readonly baseURL: string;
  readonly trustedOrigins: readonly string[];
  /** `MCP_AUTHORIZE_URL`, se configurado. */
  readonly authorizeUrl: string | undefined;
}

/** Rota do JWT plugin que não serve ao MCP (o token é o do `/oauth2/token`). */
export const MCP_DISABLED_PATHS = ['/token'];

/** Plugins do Better Auth para o servidor OAuth do MCP. */
export function mcpOAuthPlugins(input: McpOAuthInput) {
  const { db } = input;
  const page = authorizePageUrl(input.authorizeUrl, input.baseURL, input.trustedOrigins);

  /** Escolha de projeto e modo pendente na sessão do painel, ou `null`. */
  const pending = async (session: { id: string; userId: string }) => {
    const account = await db.resolveAuthUser(session.userId);
    if (!account) return null;
    return findPendingAuthorization(db, account.tenantId, session.id);
  };

  return [
    jwt({ disableSettingJwtHeader: true, schema: JWT_SCHEMA }),
    mcp({
      resource: mcpResource(input.baseURL),
      // Sem sessão, com escolha pendente faltando ou com consentimento a dar: a mesma página.
      loginPage: page,
      consentPage: page,
      scopes: [...MCP_SCOPES],
      accessTokenExpiresIn: ACCESS_TOKEN_TTL_SECONDS,
      // Claude, Cursor, Windsurf e VS Code se registram sozinhos (RFC 7591). Cliente nativo com
      // callback em loopback ou esquema próprio que não diz o tipo vira `native`.
      allowDynamicClientRegistration: true,
      allowUnauthenticatedClientRegistration: true,
      clientRegistrationDefaultApplicationType: 'infer',
      // Registro aberto com teto por IP (o limite do Better Auth já está ligado, no banco).
      rateLimit: { register: { ...CLIENT_REGISTRATION_RATE_LIMIT } },
      // Ninguém gerencia cliente OAuth pela sessão do painel (`/oauth2/create-client`,
      // `get-clients`, `update-client`...): as ferramentas só entram pelo registro dinâmico,
      // que não leva sessão. Sem isto, qualquer conta logada criaria clientes sem o teto acima.
      clientPrivileges: () => false,
      // Better Auth criado por requisição: a semeadura do recurso não relê o banco a cada vez.
      resourceSeedScope: 'process',
      schema: OAUTH_SCHEMA,
      postLogin: {
        page,
        shouldRedirect: async ({ session }) => (await pending(session)) === null,
        consentReferenceId: async ({ session }) => {
          const found = await pending(session);
          if (!found) {
            throw new APIError('FORBIDDEN', {
              error: 'access_denied',
              error_description: 'Escolha o projeto e o modo na página de autorização do Zapet.',
            });
          }
          return found.id;
        },
      },
      // O id da autorização vai no token; o primeiro token marca a autorização como valendo. Uma
      // autorização desconectada não emite token nenhum (nem por refresh).
      customAccessTokenClaims: async ({ user, referenceId }) => {
        if (!user || !referenceId) return {};
        const account = await db.resolveAuthUser(user.id);
        if (
          !account ||
          !(await markAuthorized(db, account.tenantId, account.userId, referenceId))
        ) {
          throw new APIError('UNAUTHORIZED', {
            error: 'invalid_grant',
            error_description:
              'Esta autorização foi desconectada. Autorize de novo pela ferramenta.',
          });
        }
        return { [AUTHORIZATION_CLAIM]: referenceId };
      },
    }),
  ];
}
