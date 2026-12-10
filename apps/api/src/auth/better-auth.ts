// Better Auth do painel (D-30, D-57): Google + link mágico, sem senha. Instância criada por
// requisição, com o cliente postgres.js da própria requisição (fornecedores/stack.md §7, S2 do
// ALINHAMENTO): nada de conexão aberta no escopo do módulo do Worker.
//
// As tabelas ficam no schema `auth` (migration 0002_auth), com colunas em snake_case.
import { type Db, provisionAccount } from '@zapet/db';
import { betterAuth } from 'better-auth';
import { magicLink } from 'better-auth/plugins/magic-link';
import { Kysely } from 'kysely';
import { PostgresJSDialect } from 'kysely-postgres-js';
import type postgres from 'postgres';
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
      ...(config.cookieDomain && {
        crossSubDomainCookies: { enabled: true, domain: config.cookieDomain },
      }),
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
    ],
    databaseHooks: {
      session: {
        create: {
          // 1º login: cria tenant, projeto padrão e grava o aceite do cadastro (D-80, D-93.16).
          // Falha aqui não derruba o login: o `GET /auth/me` tenta de novo.
          after: async (session, ctx) => {
            try {
              const [user] = await input.sql.unsafe(
                'SELECT email, name, email_verified FROM auth.users WHERE id = $1',
                [session.userId],
              );
              if (!user) return;
              const headers = ctx?.request?.headers ?? ctx?.headers;
              await provisionAccount(db, {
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
