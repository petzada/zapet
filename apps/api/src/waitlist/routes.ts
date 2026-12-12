// Lista de espera do site (F1-03, D-66 fase 1): `POST /v1/waitlist`. Rota interna, fora do
// contrato público da OpenAPI: quem chama é o formulário do site (`SITE_ORIGINS`; quadro S1 de
// `design/telas/site.html`), direto do navegador, sem key.
//
// Corpo: `{ email, consent: true, consent_version, turnstile_token }`.
// - `201 { status: "joined", joined_at }`: entrou agora.
// - `200 { status: "already_joined", joined_at }`: já estava; não cria segunda inscrição.
// - `422 validation_failed`: e-mail inválido, sem aceite ou antirrobô desconfiou. O header
//   `Zapet-Waitlist-Error` diz qual (`invalid_email`, `consent_required`, `challenge_required`)
//   para o site mostrar a mensagem certa sem ler o `detail`.
// - `500 internal_error`: não salvou. O site mantém o e-mail no campo e oferece tentar de novo.
//
// Anti-abuso: Turnstile invisível (D-101), com o mesmo secret do cadastro (F2-01). Quando o
// siteverify recusa, o site mostra o desafio interativo e reenvia com o token novo. Antes dele,
// um limite por IP (binding `WAITLIST_RATE_LIMITER`, constantes no `wrangler.jsonc`) segura
// quem martela a rota, inclusive para descobrir quem já está na lista: `429 rate_limited`.
// Nada de e-mail em log nem no Sentry (D-73): o erro do banco sobe sem a mensagem original.
//
// Depois de gravar (F1-04), em `waitUntil`: o contato vai para o segmento da lista no MillionSend
// e quem entrou agora recebe a confirmação (`followup.ts`). Falha ali nunca muda a resposta.
import { connectionStringFromEnv, createDb, type Db } from '@zapet/db';
import {
  type ContactList,
  isEmailError,
  type Mailer,
  mailerFromEnv,
  millionSendContactsFromEnv,
} from '@zapet/emails';
import { type Context, Hono } from 'hono';
import { type FetchLike, verifyTurnstile } from '../auth/turnstile.js';
import type { Env } from '../env.js';
import { ApiError } from '../errors.js';
import type { Logger } from '../log.js';
import { siteOrigins } from '../middleware/site-cors.js';
import type { ErrorReporter } from '../sentry.js';
import {
  type WaitlistFollowUpDeps,
  type WaitlistFollowUpStep,
  waitlistFollowUp,
} from './followup.js';

/**
 * Versão vigente do texto de aceite do formulário ("Aceito receber e-mails do Zapet sobre o
 * beta..."). Constante no código (D-110): muda por PR junto com o texto do site.
 */
export const WAITLIST_CONSENT_VERSION = '2026-12-10';

/** Header que diz ao site qual mensagem do quadro S1 mostrar num 422. */
export const WAITLIST_ERROR_HEADER = 'Zapet-Waitlist-Error';

export type WaitlistErrorReason = 'invalid_email' | 'consent_required' | 'challenge_required';

export interface WaitlistRoutesOptions {
  /** `fetch` do siteverify do Turnstile; nos testes, um falso. */
  readonly fetch?: FetchLike;
  /** Abre o banco da requisição. Padrão: Hyperdrive ou `DATABASE_URL`, uma conexão. */
  readonly openDb?: (connectionString: string) => Db;
  /** Log das falhas do MillionSend, só com metadados. Padrão: nenhum. */
  readonly logger?: Logger;
  /** Sentry das falhas do MillionSend. Padrão: nenhum. */
  readonly reporter?: ErrorReporter;
  /**
   * MillionSend (F1-04). Padrão: do ambiente (`MILLIONSEND_API_KEY`, `EMAIL_FROM`,
   * `EMAIL_APP_URL`...). Nos testes, os fakes; `null` desliga.
   */
  readonly millionSend?: {
    readonly contacts?: ContactList | null;
    readonly mailer?: Mailer | null;
  };
}

interface WaitlistConfig {
  readonly turnstileSecret: string;
  readonly connectionString: string;
}

type WaitlistEnv = { Bindings: Env; Variables: { requestId?: string } };

const ROUTE = '/v1/waitlist';

const MAX_EMAIL_LENGTH = 320;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@.]{2,}$/;

export function waitlistRoutes(options: WaitlistRoutesOptions = {}): Hono<WaitlistEnv> {
  const app = new Hono<WaitlistEnv>();
  const openDb =
    options.openDb ?? ((connectionString: string) => createDb({ connectionString, max: 1 }));

  app.post('/', async (c) => {
    // Sem Turnstile ou sem banco configurado, a rota não existe (como `/auth/*`).
    const config = configFromEnv(c.env);
    if (!config) throw notFound(c.req.method, c.req.path);

    if (!(await withinRateLimit(c.env, c.req.header('cf-connecting-ip')))) {
      throw new ApiError('rate_limited', {
        detail: 'Muitas tentativas de entrar na lista a partir desta rede.',
        hint: 'Espere um minuto e envie de novo.',
        retryAfter: WAITLIST_RETRY_AFTER_SECONDS,
      });
    }

    const body = await readJson(c.req.raw);
    // Primeiro o que não gasta o token do Turnstile, que só vale uma vez.
    const email = requireEmail(body.email);
    const consentVersion = requireConsent(body);
    const human = await verifyTurnstile({
      secret: config.turnstileSecret,
      token: typeof body.turnstile_token === 'string' ? body.turnstile_token : undefined,
      remoteIp: c.req.header('cf-connecting-ip'),
      ...(options.fetch && { fetch: options.fetch }),
    });
    if (!human) {
      throw waitlistError('challenge_required', {
        detail: 'A verificação antirrobô desconfiou desta tentativa.',
        hint: 'Confirme que você não é um robô e envie de novo.',
      });
    }

    const db = openDb(config.connectionString);
    try {
      const result = await db.joinWaitlist({ email, consentVersion }).catch(() => {
        // A mensagem do driver pode trazer a linha recusada (com o e-mail): não sobe.
        throw new WaitlistStoreError();
      });
      await scheduleFollowUp(c, options, { email, created: result.created });
      c.header('Cache-Control', 'no-store');
      return c.json(
        {
          status: result.created ? 'joined' : 'already_joined',
          joined_at: result.joinedAt.toISOString(),
        },
        result.created ? 201 : 200,
      );
    } finally {
      const closing = db.end().catch(() => {});
      const ctx = executionContext(c);
      if (ctx) ctx.waitUntil(closing);
      else await closing;
    }
  });

  return app;
}

/**
 * Agenda o pós-cadastro (contato no segmento e confirmação) em `waitUntil` e volta na hora. Sem
 * contexto de execução (testes com `app.request`), devolve a promessa, que nunca rejeita.
 */
function scheduleFollowUp(
  c: Context<WaitlistEnv>,
  options: WaitlistRoutesOptions,
  lead: { email: string; created: boolean },
): Promise<void> | undefined {
  const requestId = c.get('requestId') ?? 'none';
  const onFailure = (step: WaitlistFollowUpStep, error: unknown) => {
    const kind = isEmailError(error) ? `:${error.kind}` : '';
    const status = isEmailError(error) ? (error.status ?? 0) : 0;
    options.logger?.({
      level: 'warn',
      event: `waitlist_${step}_failed`,
      request_id: requestId,
      method: 'POST',
      route: ROUTE,
      status,
      error_name: `${error instanceof Error ? error.name : typeof error}${kind}`,
    });
    // O `EmailError` só carrega status e o `name` do fornecedor: nada do lead.
    options.reporter?.capture(error, { requestId, method: 'POST', route: ROUTE, status });
  };

  let deps: WaitlistFollowUpDeps;
  try {
    const env = c.env;
    const configured = options.millionSend;
    deps = {
      contacts:
        configured?.contacts !== undefined ? configured.contacts : millionSendContactsFromEnv(env),
      segmentId: env.MILLIONSEND_WAITLIST_SEGMENT_ID?.trim() || null,
      mailer: configured?.mailer !== undefined ? configured.mailer : mailerFromEnv(env),
      siteUrl: siteOrigins(env)[0],
      onFailure,
    };
  } catch (error) {
    // Configuração inválida (ex.: `EMAIL_FROM` malformado): avisa e segue sem o pós-cadastro.
    onFailure('confirmation', error);
    return undefined;
  }
  // Sem MillionSend configurado: pula em silêncio.
  if (!deps.mailer && !(deps.contacts && deps.segmentId)) return undefined;

  const running = waitlistFollowUp(deps, lead);
  const ctx = executionContext(c);
  if (!ctx) return running;
  ctx.waitUntil(running);
  return undefined;
}

/** Falha ao gravar na lista, sem a mensagem original do banco (que pode ter o e-mail). */
export class WaitlistStoreError extends Error {
  constructor() {
    super('Falha ao gravar na lista de espera.');
    this.name = 'WaitlistStoreError';
  }
}

/** `ApiError` do formulário, com o motivo no header para o site. */
export class WaitlistError extends ApiError {
  readonly reason: WaitlistErrorReason;

  constructor(reason: WaitlistErrorReason, init: { detail: string; hint: string }) {
    super('validation_failed', init);
    this.reason = reason;
  }
}

function waitlistError(
  reason: WaitlistErrorReason,
  init: { detail: string; hint: string },
): WaitlistError {
  return new WaitlistError(reason, init);
}

/** Período do `WAITLIST_RATE_LIMITER` no `wrangler.jsonc` (a Cloudflare aceita 10 ou 60 s). */
export const WAITLIST_RETRY_AFTER_SECONDS = 60;

/**
 * Limite por IP. Sem o binding (testes, `wrangler dev` antigo), ou se ele falhar, deixa passar:
 * o Turnstile continua valendo e a lista não cai por causa do limitador.
 */
async function withinRateLimit(env: Env | undefined, ip: string | undefined): Promise<boolean> {
  const limiter = env?.WAITLIST_RATE_LIMITER;
  if (!limiter) return true;
  try {
    const { success } = await limiter.limit({ key: ip?.trim() || 'sem-ip' });
    return success;
  } catch {
    return true;
  }
}

function configFromEnv(env: Env | undefined): WaitlistConfig | null {
  const turnstileSecret = env?.TURNSTILE_SECRET_KEY?.trim();
  if (!env || !turnstileSecret) return null;
  try {
    return { turnstileSecret, connectionString: connectionStringFromEnv(env) };
  } catch {
    return null;
  }
}

/** Valida o e-mail e diz o que falta, não só "inválido" (quadro S1). */
export function requireEmail(value: unknown): string {
  const email = typeof value === 'string' ? value.trim().toLowerCase() : '';
  if (email && email.length <= MAX_EMAIL_LENGTH && EMAIL.test(email)) return email;

  let detail = 'O e-mail informado não é válido.';
  if (!email) detail = 'Falta o e-mail.';
  else if (email.length > MAX_EMAIL_LENGTH) detail = 'O e-mail é longo demais.';
  else if (/\s/.test(email)) detail = 'O e-mail não pode ter espaços.';
  else if (!email.includes('@')) detail = 'Falta o @ do e-mail.';
  else if (email.indexOf('@') !== email.lastIndexOf('@')) detail = 'O e-mail tem mais de um @.';
  else if (email.startsWith('@')) detail = 'Falta o começo do e-mail, antes do @.';
  else if (!/@[^@]+\.[^@.]{2,}$/.test(email)) detail = 'Falta o final do e-mail, como .com.br.';
  throw waitlistError('invalid_email', {
    detail,
    hint: 'Confira o e-mail digitado e envie de novo.',
  });
}

export function requireConsent(body: Record<string, unknown>): string {
  const version = typeof body.consent_version === 'string' ? body.consent_version : undefined;
  if (body.consent !== true || !version) {
    throw waitlistError('consent_required', {
      detail: 'Marque o aceite para a gente poder te avisar.',
      hint: `Envie \`consent: true\` com \`consent_version: "${WAITLIST_CONSENT_VERSION}"\`.`,
    });
  }
  if (version !== WAITLIST_CONSENT_VERSION) {
    throw waitlistError('consent_required', {
      detail: 'O texto de aceite mudou desde que a página foi aberta.',
      hint: 'Recarregue a página, confira o aceite e envie de novo.',
    });
  }
  return version;
}

async function readJson(request: Request): Promise<Record<string, unknown>> {
  const body: unknown = await request.json().catch(() => undefined);
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw new ApiError('invalid_request', {
      detail: 'O corpo da requisição precisa ser um objeto JSON.',
      hint: 'Envie `Content-Type: application/json`.',
    });
  }
  return body as Record<string, unknown>;
}

interface WaitUntil {
  waitUntil(promise: Promise<unknown>): void;
}

function executionContext(c: Context<WaitlistEnv>): WaitUntil | null {
  try {
    return c.executionCtx;
  } catch {
    return null;
  }
}

function notFound(method: string, path: string): ApiError {
  return new ApiError('not_found', {
    detail: `A rota ${method} ${path} não existe.`,
    hint: 'Confira o método e o caminho na referência da API: https://docs.zapet.dev',
  });
}
