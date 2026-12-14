// Better Auth do painel (D-30, D-57): Google + link mágico, sem senha. Instância criada por
// requisição, com o cliente postgres.js da própria requisição (fornecedores/stack.md §7, S2 do
// ALINHAMENTO): nada de conexão aberta no escopo do módulo do Worker.
//
// As tabelas ficam no schema `auth` (migration 0002_auth), com colunas em snake_case.
import { acceptBetaInvite, type Db } from '@zapet/db';
import { betterAuth } from 'better-auth';
import { APIError } from 'better-auth/api';
import { magicLink } from 'better-auth/plugins/magic-link';
import { Kysely } from 'kysely';
import { PostgresJSDialect } from 'kysely-postgres-js';
import type postgres from 'postgres';
import { canCreateUser, provisionGatedAccount } from '../invites/gate.js';
import { MCP_DISABLED_PATHS, mcpOAuthPlugins } from '../mcp/oauth.js';
import type { AuthConfig } from './config.js';
import type { MagicLinkMailer } from './mailer.js';

/** Validade do link mágico: 15 minutos, como diz a Entrada (`design/telas/entrada.html`). */
export const MAGIC_LINK_EXPIRES_IN_SECONDS = 15 * 60;
/** Validade da sessão do painel. */
export const SESSION_EXPIRES_IN_SECONDS = 60 * 60 * 24 * 30;
/** Cookie com o id do aceite dado antes do Google (o e-mail só aparece depois do OAuth). */
export const CONSENT_COOKIE = 'zapet_signup_consent';

export interface CreateAuthInput {
  readonly config: AuthConfig;
  readonly sql: postgres.Sql;
  readonly db: Db;
  readonly mailer: MagicLinkMailer;
  /**
   * Cadastro aberto para todos (flag `signup.open`, F2-14)? Padrão: fechado, só entra quem tem
   * convite (na dúvida, fecha).
   */
  readonly signupOpen?: boolean;
  /** Erro ao criar a conta no hook do login: só metadados, nunca e-mail ou link. */
  readonly onProvisionError?: (error: unknown) => void;
  /** Só nos testes: confere se as tabelas batem com o que o Better Auth espera. */
  readonly validateSchema?: boolean;
}

const timestamps = { createdAt: 'created_at', updatedAt: 'updated_at' } as const;

export function createAuth(input: CreateAuthInput) {
  const { config, db } = input;
  const kysely = new Kysely({ dialect: new PostgresJSDialect({ postgres: input.sql }) });

  return betterAuth({
    appName: 'Zapet',
    secret: config.secret,
    baseURL: config.baseURL,
    basePath: '/auth',
    trustedOrigins: [...config.trustedOrigins],
    // Servidor OAuth do MCP (F5-03): a rota `/token` do plugin JWT não é usada.
    disabledPaths: [...MCP_DISABLED_PATHS],
    telemetry: { enabled: false },
    logger: { level: 'error', disabled: true },
    database: {
      db: kysely,
      type: 'postgres',
      schemaName: 'auth',
      transaction: false,
    },
    user: {
      modelName: 'users',
      fields: { emailVerified: 'email_verified', ...timestamps },
    },
    session: {
      modelName: 'sessions',
      expiresIn: SESSION_EXPIRES_IN_SECONDS,
      fields: {
        expiresAt: 'expires_at',
        ipAddress: 'ip_address',
        userAgent: 'user_agent',
        userId: 'user_id',
        ...timestamps,
      },
    },
    account: {
      modelName: 'accounts',
      encryptOAuthTokens: true,
      fields: {
        accountId: 'account_id',
        providerId: 'provider_id',
        userId: 'user_id',
        accessToken: 'access_token',
        refreshToken: 'refresh_token',
        idToken: 'id_token',
        accessTokenExpiresAt: 'access_token_expires_at',
        refreshTokenExpiresAt: 'refresh_token_expires_at',
        ...timestamps,
      },
    },
    verification: {
      modelName: 'verifications',
      fields: { expiresAt: 'expires_at', ...timestamps },
    },
    rateLimit: {
      enabled: true,
      storage: 'database',
      modelName: 'rate_limits',
      fields: { lastRequest: 'last_request' },
    },
    emailAndPassword: { enabled: false },
    advanced: {
      database: { generateId: 'uuid', validateSchema: input.validateSchema ?? false },
      ipAddress: { ipAddressHeaders: ['cf-connecting-ip'] },
      // Cookie da sessão só no host da API (host-only, sem `Domain`): o painel chama a API com
      // `credentials: 'include'` e não precisa dele no próprio host. Com `Domain=zapet.dev`, ele
      // iria também para os endereços das agências (`<slug>.zapet.dev`, F7-02b). Os cookies velhos
      // de domínio são apagados na transição (`legacy-cookies.ts`).
    },
    ...(config.google && {
      socialProviders: {
        google: {
          clientId: config.google.clientId,
          clientSecret: config.google.clientSecret,
          prompt: 'select_account' as const,
        },
      },
    }),
    plugins: [
      magicLink({
        expiresIn: MAGIC_LINK_EXPIRES_IN_SECONDS,
        storeToken: 'hashed',
        sendMagicLink: async ({ email, url }) => {
          await input.mailer({ to: email, url });
        },
      }),
      // MCP remoto (F5-03, D-94): OAuth por projeto e modo para Claude, Cursor e afins.
      ...mcpOAuthPlugins({
        db,
        baseURL: config.baseURL,
        trustedOrigins: config.trustedOrigins,
        authorizeUrl: config.mcpAuthorizeUrl,
      }),
    ],
    databaseHooks: {
      user: {
        create: {
          // Beta fechado (F2-14, D-97): sem convite em aberto para o e-mail, a conta não nasce.
          // Vale para o link mágico e para o Google; o Better Auth redireciona com
          // `?error=signup_closed` para a URL de erro do login.
          before: async (user) => {
            if (
              await canCreateUser(input.sql, { open: input.signupOpen === true, email: user.email })
            ) {
              return;
            }
            throw new APIError('FORBIDDEN', {
              code: 'signup_closed',
              message: 'O cadastro está fechado no beta: só entra quem recebeu convite.',
            });
          },
          // O convite usado não vale de novo. Falha aqui não derruba o login.
          after: async (user) => {
            try {
              await acceptBetaInvite(input.sql, { email: user.email, authUserId: user.id });
            } catch (error) {
              input.onProvisionError?.(error);
            }
          },
        },
      },
      session: {
        create: {
          // 1º login: cria tenant, projeto padrão e grava o aceite do cadastro (D-80, D-93.16),
          // só para quem pode ter conta própria no beta (convite do beta, não só de time).
          // Falha aqui não derruba o login: o `GET /auth/me` tenta de novo.
          after: async (session, ctx) => {
            try {
              const [user] = await input.sql.unsafe(
                'SELECT email, name, email_verified FROM auth.users WHERE id = $1',
                [session.userId],
              );
              if (!user) return;
              const headers = ctx?.request?.headers ?? ctx?.headers;
              await provisionGatedAccount(input.sql, db, input.signupOpen === true, {
                authUserId: session.userId,
                email: String(user.email),
                emailVerified: user.email_verified === true,
                name: user.name ? String(user.name) : null,
                consentId: readCookie(headers?.get('cookie') ?? null, CONSENT_COOKIE),
              });
            } catch (error) {
              input.onProvisionError?.(error);
            }
          },
        },
      },
    },
  });
}

export type Auth = ReturnType<typeof createAuth>;

/** Valor de um cookie no header `Cookie`, ou `null`. */
export function readCookie(header: string | null, name: string): string | null {
  if (!header) return null;
  for (const part of header.split(';')) {
    const [key, ...rest] = part.trim().split('=');
    if (key === name) return decodeURIComponent(rest.join('='));
  }
  return null;
}
