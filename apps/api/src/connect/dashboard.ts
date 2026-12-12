// Links de conexão no painel (F3-05, D-14), em `/dashboard/connect-links`, pela sessão do painel
// (nunca por API key). Contrato em `@zapet/contracts` (`connect.ts`).
//
// - `POST /dashboard/connect-links`             → `{ instance_id, project_id?, inviter_name? }`;
//   a resposta traz o token e a URL, a única vez que aparecem. Cancela o link anterior.
// - `GET  /dashboard/connect-links?instance_id=` → links da instância, mais novo primeiro.
// - `GET  /dashboard/connect-links/:id`          → um link (`clink_...`).
// - `POST /dashboard/connect-links/:id/revoke`   → cancela na hora (idempotente).
//
// A instância precisa ser da conta da sessão (outra conta: `404`). Ao cancelar (ou trocar) um
// link, a página aberta dele recebe `revoked` pelo WebSocket.
import type {
  ConnectLinkBody,
  ConnectLinkCreatedBody,
  ConnectLinkListBody,
} from '@zapet/contracts';
import { type Context, Hono } from 'hono';
import { type DashboardEnv, dashboardSession } from '../dashboard/session.js';
import { ApiError } from '../errors.js';
import { fromPublicId, toPublicId } from '../ids.js';
import type { LiveNamespace } from '../live/protocol.js';
import { loadBrand } from '../team/brand.js';
import { customDomainEnabled } from '../team/domain.js';
import { brandAllowed } from '../team/public.js';
import { broadcastConnectStatus, statusMessage } from './live.js';
import {
  type ConnectLink,
  createConnectLink,
  getConnectLink,
  linkStatus,
  listConnectLinks,
  revokeConnectLink,
} from './store.js';

/** Origem pública da página de conexão, se `CONNECT_BASE_URL` não vier configurado. */
export const DEFAULT_CONNECT_BASE_URL = 'https://conectar.zapet.dev';

export function connectLinksRoutes(): Hono<DashboardEnv> {
  const app = new Hono<DashboardEnv>();

  app.use(dashboardSession({ originHint: 'Gere o link de conexão pelo painel.' }));

  app.post('/', async (c) => {
    const body = await readJson(c.req.raw);
    const tenantId = c.get('tenantId');
    const created = await createConnectLink(c.get('db'), tenantId, {
      instanceId: body.instance_id,
      projectId: body.project_id,
      inviterName: body.inviter_name,
    });
    const namespace = c.env?.LIVE_INSPECTOR as LiveNamespace | undefined;
    for (const linkId of created.revokedIds) {
      await broadcastConnectStatus(namespace, tenantId, linkId, statusMessage('revoked', null));
    }
    const response: ConnectLinkCreatedBody = {
      ...connectLinkBody(created.link),
      token: created.token,
      url: `${await linkOrigin(c)}/${created.token}`,
    };
    // O token sai só aqui. `no-store` impede que um cache intermediário o guarde.
    return send(c, response, 201);
  });

  app.get('/', async (c) => {
    const links = await listConnectLinks(
      c.get('db'),
      c.get('tenantId'),
      c.req.query('instance_id'),
    );
    return send(c, {
      data: links.map((link) => connectLinkBody(link)),
      has_more: false,
    } satisfies ConnectLinkListBody);
  });

  app.get('/:id', async (c) => {
    const link = await getConnectLink(c.get('db'), c.get('tenantId'), linkIdParam(c));
    return send(c, connectLinkBody(link));
  });

  app.post('/:id/revoke', async (c) => {
    const tenantId = c.get('tenantId');
    const result = await revokeConnectLink(c.get('db'), tenantId, linkIdParam(c));
    if (result.revoked) {
      await broadcastConnectStatus(
        c.env?.LIVE_INSPECTOR as LiveNamespace | undefined,
        tenantId,
        result.link.id,
        statusMessage('revoked', null),
      );
    }
    return send(c, connectLinkBody(result.link));
  });

  return app;
}

/** Corpo de um link (nunca o token nem o hash). */
export function connectLinkBody(link: ConnectLink, now: Date = new Date()): ConnectLinkBody {
  return {
    id: toPublicId('clink', link.id),
    instance_id: toPublicId('inst', link.instanceId),
    project_id: toPublicId('proj', link.projectId),
    status: linkStatus(link, now),
    inviter_name: link.inviterName,
    expires_at: link.expiresAt.toISOString(),
    opened_at: link.openedAt?.toISOString() ?? null,
    connected_at: link.connectedAt?.toISOString() ?? null,
    revoked_at: link.revokedAt?.toISOString() ?? null,
    created_at: link.createdAt.toISOString(),
  };
}

/** Id do path: só `clink_...`. Malformado vira um id impossível e o store responde `404`. */
function linkIdParam(c: Context<DashboardEnv>): string {
  return fromPublicId('clink', c.req.param('id')) ?? '';
}

/**
 * Origem do link: o domínio próprio da conta (F7-02, D-14), quando a flag está ligada para ela, o
 * degrau tem marca própria e o certificado já está ativo; senão, a página do Zapet.
 */
async function linkOrigin(c: Context<DashboardEnv>): Promise<string> {
  const tenantId = c.get('tenantId');
  if (customDomainEnabled(c.env, tenantId) && (await brandAllowed(c.get('db'), tenantId))) {
    const brand = await loadBrand(c.get('db'), tenantId);
    if (brand.custom_domain && brand.domain_status === 'active') {
      return `https://${brand.custom_domain}`;
    }
  }
  return baseUrl(c);
}

function baseUrl(c: Context<DashboardEnv>): string {
  const configured = c.env?.CONNECT_BASE_URL?.trim();
  return (configured || DEFAULT_CONNECT_BASE_URL).replace(/\/+$/, '');
}

function send(c: Context<DashboardEnv>, body: unknown, status: 200 | 201 = 200): Response {
  c.header('Cache-Control', 'no-store');
  return c.json(body, status);
}

async function readJson(request: Request): Promise<Record<string, unknown>> {
  const body: unknown = await request.json().catch(() => undefined);
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw new ApiError('invalid_request', {
      detail: 'O corpo da requisição precisa ser um objeto JSON.',
      hint: 'Envie `Content-Type: application/json` com {"instance_id": "inst_..."}.',
    });
  }
  return body as Record<string, unknown>;
}
