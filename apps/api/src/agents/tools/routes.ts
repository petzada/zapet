// Rotas das ferramentas do agente (F8-05), dentro de `/v1/agents/:id` pela key do projeto, e a
// volta do OAuth do Google (fora de `/v1`, sem key: quem chega é o navegador do dono da agenda).
// Contrato em `@zapet/contracts/openapi.yaml`.
//
// - `GET|POST /v1/agents/:id/knowledge`, `DELETE …/knowledge/:document_id` → base de conhecimento.
// - `GET /v1/agents/:id/integrations` → integrações (tokens nunca voltam).
// - `PUT|DELETE …/integrations/customer_api` → chamar o sistema do cliente (Agentes 3+).
// - `PUT …/integrations/labels` → lista fechada de etiquetas (Agentes 3+).
// - `POST|DELETE …/integrations/google_calendar` → Google Agenda (Agentes 3+, flag por tenant).
// - `GET /v1/agents/:id/leads` → leads e etiquetas salvos pelo agente.
// - `GET /oauth/google-calendar/callback` → volta do Google; página simples em pt-BR.
import { connectionStringFromEnv, createDb, openSql } from '@zapet/db';
import { type Context, Hono } from 'hono';
import type { AppEnv } from '../../app.js';
import type { Env } from '../../env.js';
import { ApiError } from '../../errors.js';
import type { ApiKeyEnv } from '../../keys/middleware.js';
import { agentCalendarEnabled } from '../runtime/consumer.js';
import { CALENDAR_CALLBACK_PATH, type GoogleOAuth, googleOAuthFromEnv } from './calendar.js';
import { finishCalendarConnect, startCalendarConnect } from './calendar-connect.js';
import {
  deleteIntegration,
  getIntegrations,
  parseCalendar,
  parseCustomerApi,
  parseLabels,
  secretsUnavailable,
  setCustomerApi,
  setLabels,
} from './integrations.js';
import { createKnowledge, deleteKnowledge, listKnowledge, parseKnowledge } from './knowledge.js';
import { listLeads } from './leads.js';
import { usableAgentSecretsKey } from './secrets.js';

export interface AgentToolsOptions {
  /** `AGENT_SECRETS_KEY`. Padrão: o ambiente. */
  readonly secretsKey?: string | null;
  /** Cliente OAuth do Google. Padrão: `GOOGLE_CLIENT_ID`/`GOOGLE_CLIENT_SECRET` do ambiente. */
  readonly googleOAuth?: GoogleOAuth | null;
  /** Flag `agents.google_calendar`. Padrão: `INTERNAL_TENANT_IDS` do ambiente. */
  readonly calendarEnabled?: (tenantId: string) => boolean;
  readonly now?: () => Date;
}

type Readers = {
  readonly secretsKey: (c: Context) => string | null;
  readonly oauth: (c: Context) => GoogleOAuth | null;
  readonly now: () => Date;
};

function readers(options: AgentToolsOptions): Readers {
  return {
    secretsKey: (c) =>
      options.secretsKey !== undefined
        ? options.secretsKey
        : usableAgentSecretsKey((c.env as Env | undefined)?.AGENT_SECRETS_KEY),
    oauth: (c) =>
      options.googleOAuth !== undefined
        ? options.googleOAuth
        : googleOAuthFromEnv((c.env as Env | undefined) ?? {}),
    now: options.now ?? (() => new Date()),
  };
}

/** Registra as rotas das ferramentas no app de `/v1/agents` (já com a key resolvida). */
export function registerAgentToolRoutes(
  app: Hono<ApiKeyEnv>,
  options: AgentToolsOptions = {},
): void {
  const read = readers(options);

  app.get('/:id/knowledge', async (c) => {
    const data = await listKnowledge(c.get('db'), c.get('apiKey'), c.req.param('id'));
    return send(c, { data, has_more: false });
  });

  app.post('/:id/knowledge', async (c) => {
    const input = parseKnowledge(await readJson(c.req.raw));
    const doc = await createKnowledge(c.get('db'), c.get('apiKey'), c.req.param('id'), input);
    return send(c, doc, 201);
  });

  app.delete('/:id/knowledge/:document_id', async (c) => {
    await deleteKnowledge(
      c.get('db'),
      c.get('apiKey'),
      c.req.param('id'),
      c.req.param('document_id'),
    );
    return noContent(c);
  });

  app.get('/:id/integrations', async (c) =>
    send(c, await getIntegrations(c.get('db'), c.get('apiKey'), c.req.param('id'))),
  );

  app.put('/:id/integrations/customer_api', async (c) => {
    const input = parseCustomerApi(await readJson(c.req.raw));
    const body = await setCustomerApi(
      c.get('db'),
      c.get('apiKey'),
      c.req.param('id'),
      input,
      read.secretsKey(c),
    );
    return send(c, body);
  });

  app.delete('/:id/integrations/customer_api', async (c) => {
    await deleteIntegration(c.get('db'), c.get('apiKey'), c.req.param('id'), 'customer_api');
    return noContent(c);
  });

  app.put('/:id/integrations/labels', async (c) => {
    const labels = parseLabels(await readJson(c.req.raw));
    return send(c, await setLabels(c.get('db'), c.get('apiKey'), c.req.param('id'), labels));
  });

  app.post('/:id/integrations/google_calendar', async (c) => {
    const key = c.get('apiKey');
    const enabled = options.calendarEnabled
      ? options.calendarEnabled(key.tenantId)
      : agentCalendarEnabled((c.env as Env | undefined) ?? {}, key.tenantId);
    const oauth = read.oauth(c);
    const secretsKey = read.secretsKey(c);
    if (!enabled || !oauth) {
      throw new ApiError('not_found', {
        detail: 'A Google Agenda ainda não está disponível para esta conta.',
        hint: 'Ela está em liberação gradual. Fale com o suporte para entrar.',
      });
    }
    if (!secretsKey) throw secretsUnavailable();
    const config = parseCalendar(await readJson(c.req.raw));
    const body = await startCalendarConnect(c.get('db'), key, c.req.param('id'), config, {
      secretsKey,
      oauth,
      redirectUri: callbackUrl(c),
      now: read.now(),
    });
    return send(c, body, 201);
  });

  app.delete('/:id/integrations/google_calendar', async (c) => {
    await deleteIntegration(c.get('db'), c.get('apiKey'), c.req.param('id'), 'google_calendar');
    return noContent(c);
  });

  app.get('/:id/leads', async (c) => {
    const page = await listLeads(c.get('db'), c.get('apiKey'), c.req.param('id'), {
      limit: c.req.query('limit') ?? null,
      startingAfter: c.req.query('starting_after') ?? null,
      endingBefore: c.req.query('ending_before') ?? null,
    });
    return send(c, { data: page.data, has_more: page.hasMore });
  });
}

/** Volta do OAuth do Google (`GET /oauth/google-calendar/callback`). */
export function calendarCallbackRoutes(options: AgentToolsOptions = {}): Hono<AppEnv> {
  const app = new Hono<AppEnv>();
  const read = readers(options);
  app.get('/', async (c) => {
    const secretsKey = read.secretsKey(c);
    const oauth = read.oauth(c);
    if (!secretsKey || !oauth) return page('invalid');
    const db = createDb({ sql: openSql(connectionStringFromEnv(c.env ?? {}), 1) });
    try {
      const outcome = await finishCalendarConnect(
        db,
        { state: c.req.query('state'), code: c.req.query('code'), error: c.req.query('error') },
        { secretsKey, oauth, redirectUri: callbackUrl(c), now: read.now() },
      );
      return page(outcome);
    } finally {
      await db.end();
    }
  });
  return app;
}

const PAGES = {
  connected: [
    'Google Agenda conectada',
    'Pronto. O agente já pode consultar e marcar horários. Pode fechar esta aba.',
  ],
  denied: [
    'Conexão cancelada',
    'A autorização não foi dada. Gere um link novo pela API ou pelo painel quando quiser.',
  ],
  failed: [
    'Não deu certo',
    'O Google não confirmou a autorização. Gere um link novo e tente de novo.',
  ],
  invalid: [
    'Link inválido ou vencido',
    'Este link já foi usado ou passou de 10 minutos. Gere um link novo.',
  ],
} as const;

function page(outcome: keyof typeof PAGES): Response {
  const [title, text] = PAGES[outcome];
  const html = `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title} · Zapet</title></head><body style="font-family:system-ui,sans-serif;max-width:32rem;margin:4rem auto;padding:0 1rem"><h1>${title}</h1><p>${text}</p></body></html>`;
  return new Response(html, {
    status: outcome === 'connected' ? 200 : 400,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'",
      'Referrer-Policy': 'no-referrer',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

/** URL de volta cadastrada no cliente OAuth: origem pública da API + caminho fixo. */
function callbackUrl(c: Context): string {
  const base = (c.env as Env | undefined)?.BETTER_AUTH_URL?.trim() || new URL(c.req.url).origin;
  return `${base.replace(/\/+$/, '')}${CALENDAR_CALLBACK_PATH}`;
}

function send(c: Context, body: unknown, status: 200 | 201 = 200): Response {
  c.header('Cache-Control', 'no-store');
  return c.json(body, status);
}

function noContent(c: Context): Response {
  c.header('Cache-Control', 'no-store');
  return c.body(null, 204);
}

async function readJson(request: Request): Promise<Record<string, unknown>> {
  const text = await request.text().catch(() => '');
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    body = undefined;
  }
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw new ApiError('invalid_request', {
      detail: 'O corpo da requisição precisa ser um objeto JSON.',
      hint: 'Envie `Content-Type: application/json` com um objeto.',
    });
  }
  return body as Record<string, unknown>;
}
