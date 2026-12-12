// Página "Autorizar o terminal" do painel (F5-02, D-94; quadro 06 de `ferramentas.html`), em
// `/dashboard/cli-login`, pela sessão do painel. A pessoa confere o código que o terminal mostra,
// escolhe o projeto (o modo teste vem marcado) e autoriza ou cancela.
//
// - `GET  /dashboard/cli-login/:code`          → `CliLoginViewBody`.
// - `POST /dashboard/cli-login/:code/approve`  → `{ project_id?, mode? }` → `CliLoginViewBody`.
// - `POST /dashboard/cli-login/:code/deny`     → `CliLoginViewBody`.
//
// Contra phishing do código (alguém manda o link com o código dele para a vítima autorizar): a
// resposta traz de onde veio o pedido (IP, país, cidade, aparelho e hora) e se é a mesma rede de
// quem está vendo, para a página mostrar e pedir confirmação explícita (F5-08).
//
// Autorizar grava no DO do pedido o tenant da sessão, o projeto (conferido: de outro tenant dá
// `404`), o modo e o e-mail; a key só nasce quando o CLI busca o resultado. Pedido que não está
// mais pendente volta como está ("Já autorizado", "Este pedido expirou"). Código malformado ou
// sem pedido: `404`. Rate limit por conta contra tentativa de adivinhar código.
import type { CliLoginViewBody } from '@zapet/contracts';
import { type Context, Hono } from 'hono';
import { type DashboardEnv, dashboardSession } from '../dashboard/session.js';
import { ApiError } from '../errors.js';
import { fromPublicId } from '../ids.js';
import { isApiKeyMode } from '../keys/token.js';
import { getProject, listProjects } from '../projects/store.js';
import type { RateLimitPolicy } from '../ratelimit/bucket.js';
import { rateLimitFromEnv } from '../ratelimit/client.js';
import {
  CLI_LOGIN_ORIGIN,
  type CliGrant,
  type CliLoginView,
  cliLoginStub,
  displayUserCode,
  normalizeUserCode,
} from './protocol.js';
import {
  internal,
  limitBucket,
  loginNamespace,
  type RateLimiter,
  requestOrigin,
} from './routes.js';

/** Consultas e decisões por conta: 20 de rajada, depois 1 a cada 5 s (constante no código). */
export const CLI_DASHBOARD_POLICY: RateLimitPolicy = { rate: 0.2, burst: 20 };

export interface CliLoginDashboardOptions {
  /** Rate limit. Padrão: o binding `RATE_LIMIT`; sem ele, não limita. */
  readonly rateLimit?: RateLimiter | null;
}

export function cliLoginDashboardRoutes(
  options: CliLoginDashboardOptions = {},
): Hono<DashboardEnv> {
  const app = new Hono<DashboardEnv>();
  app.use(dashboardSession({ originHint: 'Autorize o terminal pela página do painel.' }));

  /** Código do path, o DO dele e a ficha do balde da conta. */
  const open = async (c: Context<DashboardEnv>) => {
    const namespace = loginNamespace(c.env, c.req.method, c.req.path);
    const client = options.rateLimit !== undefined ? options.rateLimit : rateLimitFromEnv(c.env);
    await limitBucket(client, `ratelimit:cli:dashboard:${c.get('tenantId')}`, CLI_DASHBOARD_POLICY);
    const code = normalizeUserCode(c.req.param('code'));
    if (!code) throw codeNotFound();
    return { code, stub: cliLoginStub(namespace, code) };
  };

  app.get('/:code', async (c) => {
    const { code, stub } = await open(c);
    const response = await stub.fetch(new Request(`${CLI_LOGIN_ORIGIN}/view`));
    return reply(c, code, response);
  });

  app.post('/:code/approve', async (c) => {
    const { code, stub } = await open(c);
    const body = await readOptionalJson(c.req.raw);
    const mode = body.mode ?? 'test';
    if (!isApiKeyMode(mode)) {
      throw new ApiError('validation_failed', {
        detail: 'O modo precisa ser `test` ou `live`.',
        hint: 'Omita `mode` para autorizar o modo teste.',
      });
    }
    const tenantId = c.get('tenantId');
    const db = c.get('db');
    let projectId: string;
    if (body.project_id === undefined || body.project_id === null) {
      const projects = await listProjects(db, tenantId);
      const fallback = projects.find((p) => p.isDefault) ?? projects[0];
      if (!fallback) throw new Error('cli-login: conta sem projeto');
      projectId = fallback.id;
    } else {
      // Lança `404 not_found` se o projeto não for deste tenant.
      const uuid =
        typeof body.project_id === 'string' ? fromPublicId('proj', body.project_id) : null;
      projectId = (await getProject(db, tenantId, uuid ?? '')).id;
    }
    const grant: CliGrant = {
      tenantId,
      projectId,
      mode,
      email: c.get('userEmail'),
      userId: c.get('userId'),
    };
    const response = await stub.fetch(internal('/decide', { decision: 'approve', grant }));
    return reply(c, code, response);
  });

  app.post('/:code/deny', async (c) => {
    const { code, stub } = await open(c);
    const response = await stub.fetch(internal('/decide', { decision: 'deny' }));
    return reply(c, code, response);
  });

  return app;
}

async function reply(
  c: Context<DashboardEnv>,
  code: string,
  response: Response,
): Promise<Response> {
  if (response.status === 404) {
    await response.body?.cancel();
    throw codeNotFound();
  }
  if (!response.ok) throw new Error(`CliLogin respondeu ${response.status}`);
  const view = (await response.json()) as CliLoginView;
  const viewer = requestOrigin(c.req.raw).ip;
  c.header('Cache-Control', 'no-store');
  return c.json({
    status: view.status,
    user_code: displayUserCode(code),
    device_name: view.deviceName,
    created_at: new Date(view.createdAt).toISOString(),
    expires_at: new Date(view.expiresAt).toISOString(),
    request_ip: view.origin.ip,
    request_country: view.origin.country,
    request_city: view.origin.city,
    same_network: view.origin.ip !== null && viewer === view.origin.ip,
  } satisfies CliLoginViewBody);
}

function codeNotFound(): ApiError {
  return new ApiError('not_found', {
    detail: 'Nenhum pedido de login com este código.',
    hint: 'Confira o código que aparece no terminal ou rode npx zapet login de novo.',
  });
}

async function readOptionalJson(
  request: Request,
): Promise<{ project_id?: unknown; mode?: unknown }> {
  const text = await request.text();
  if (text.trim() === '') return {};
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    body = undefined;
  }
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw new ApiError('invalid_request', {
      detail: 'O corpo da requisição precisa ser um objeto JSON.',
      hint: 'Envie `Content-Type: application/json`.',
    });
  }
  return body as { project_id?: unknown; mode?: unknown };
}
