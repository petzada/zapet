// Link do convite de time (F7-02), em `/dashboard/team-invites`. Quem chega ainda não tem conta:
// por isso fica fora do `dashboardSession` (que exige conta).
//
// - `GET  /dashboard/team-invites/:token` → quem convidou, a conta, o papel e a validade. Sem
//   sessão: o token é a credencial. Convite que não vale (vencido, usado, cancelado, inexistente):
//   `404 not_found`, sem dizer qual. Limite por IP antes de abrir o banco.
// - `POST /dashboard/team-invites/accept` → `{ token, terms_accepted, terms_version }`, com a
//   sessão do login (link mágico ou Google, com o e-mail convidado) e sem conta própria. Cria o
//   membro com o papel do convite e grava o aceite dos termos; o link deixa de valer.
import type {
  TeamInviteAcceptedBody,
  TeamInvitePreviewBody,
  TeamInviteRole,
} from '@zapet/contracts';
import { createDb, type Db } from '@zapet/db';
import { type Context, Hono } from 'hono';
import postgres from 'postgres';
import { createAuth } from '../auth/better-auth.js';
import { type AuthConfig, authConfigFromEnv } from '../auth/config.js';
import { unconfiguredMailer } from '../auth/mailer.js';
import { CURRENT_TERMS_VERSION } from '../auth/terms.js';
import { executionContext } from '../dashboard/session.js';
import type { Env } from '../env.js';
import { ApiError } from '../errors.js';
import type { RateLimitPolicy } from '../ratelimit/bucket.js';
import { type RateLimitClient, rateLimitFromEnv } from '../ratelimit/client.js';
import { readJson } from './routes.js';
import { acceptInvite, findOpenInvite } from './store.js';

/** Por IP, antes de abrir o banco (barra quem tenta adivinhar tokens). */
export const TEAM_INVITE_IP_POLICY: RateLimitPolicy = { rate: 1, burst: 20 };

const MAX_CONNECTIONS = 2;

export interface TeamInviteRoutesOptions {
  /** Rate limit. Padrão: o binding `RATE_LIMIT`; sem ele, não limita. */
  readonly rateLimit?: Pick<RateLimitClient, 'consume'> | null;
}

interface InviteVariables {
  requestId: string;
  config: AuthConfig;
  sql: postgres.Sql;
  db: Db;
}

type InviteEnv = { Bindings: Env; Variables: InviteVariables };

export function teamInviteRoutes(options: TeamInviteRoutesOptions = {}): Hono<InviteEnv> {
  const app = new Hono<InviteEnv>();

  app.use(async (c, next) => {
    const config = authConfigFromEnv(c.env, c.req.url);
    if (!config) {
      throw new ApiError('not_found', {
        detail: `A rota ${c.req.method} ${c.req.path} não existe.`,
        hint: 'Confira o método e o caminho na referência da API: https://docs.zapet.dev',
      });
    }
    await limitByIp(c, options);
    const sql = postgres(config.connectionString, {
      max: MAX_CONNECTIONS,
      fetch_types: false,
      onnotice: false,
    }) as unknown as postgres.Sql;
    const db = createDb({ sql });
    c.set('config', config);
    c.set('sql', sql);
    c.set('db', db);
    try {
      await next();
    } finally {
      const closing = db.end();
      const ctx = executionContext(c);
      if (ctx) ctx.waitUntil(closing);
      else await closing;
    }
  });

  app.post('/accept', async (c) => {
    const config = c.get('config');
    const origin = c.req.header('Origin');
    if (!origin || !config.trustedOrigins.includes(origin)) {
      throw new ApiError('invalid_request', {
        detail: 'A origem da requisição não é o painel do Zapet.',
        hint: 'Aceite o convite pela página do painel.',
      });
    }
    const auth = createAuth({
      config,
      sql: c.get('sql'),
      db: c.get('db'),
      mailer: unconfiguredMailer,
    });
    const session = await auth.api.getSession({ headers: c.req.raw.headers });
    if (!session) {
      throw new ApiError('invalid_api_key', {
        detail: 'Sessão ausente ou expirada.',
        hint: 'Entre com o e-mail que recebeu o convite e tente de novo.',
      });
    }
    const body = await readJson(c.req.raw);
    const token = typeof body.token === 'string' ? body.token.trim() : '';
    const termsVersion = typeof body.terms_version === 'string' ? body.terms_version : '';
    if (body.terms_accepted !== true || termsVersion !== CURRENT_TERMS_VERSION) {
      throw new ApiError('validation_failed', {
        detail: 'É preciso aceitar os termos de uso vigentes para entrar no time.',
        hint: `Marque o aceite e envie \`terms_accepted: true\` com \`terms_version\` "${CURRENT_TERMS_VERSION}".`,
      });
    }
    const accepted = await acceptInvite(c.get('sql'), c.get('db'), {
      token,
      authUserId: session.user.id,
      email: session.user.email,
      name: session.user.name || null,
      termsVersion,
    });
    const response: TeamInviteAcceptedBody = {
      status: 'accepted',
      role: accepted.role,
      organization_name: accepted.organizationName,
    };
    c.header('Cache-Control', 'no-store');
    return c.json(response, 200);
  });

  app.get('/:token', async (c) => {
    const open = await findOpenInvite(c.get('sql'), c.get('db'), c.req.param('token'));
    const body: TeamInvitePreviewBody = {
      organization_name: open.organizationName,
      inviter_name: open.inviterName,
      role: open.role satisfies TeamInviteRole,
      expires_at: open.expiresAt.toISOString(),
    };
    c.header('Cache-Control', 'no-store');
    return c.json(body, 200);
  });

  return app;
}

async function limitByIp(c: Context<InviteEnv>, options: TeamInviteRoutesOptions): Promise<void> {
  const client = options.rateLimit !== undefined ? options.rateLimit : rateLimitFromEnv(c.env);
  if (!client) return;
  const ip = c.req.header('cf-connecting-ip') ?? 'unknown';
  let decision: Awaited<ReturnType<RateLimitClient['consume']>>;
  try {
    decision = await client.consume(
      `ratelimit:team-invite:ip:${await sha256(ip)}`,
      TEAM_INVITE_IP_POLICY,
    );
  } catch {
    return;
  }
  if (decision.allowed) return;
  throw new ApiError('rate_limited', {
    detail: 'Muitas tentativas em pouco tempo.',
    hint: 'Espere alguns segundos e tente de novo.',
    retryAfter: decision.retryAfter ?? 1,
  });
}

/** SHA-256 em hex: o IP não entra cru no nome do balde. */
async function sha256(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  let hex = '';
  for (const byte of new Uint8Array(digest)) hex += byte.toString(16).padStart(2, '0');
  return hex;
}
