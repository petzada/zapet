// Rotas da página pública do link de conexão (F3-05, D-14, D-107, D-128), em `/connect`, fora da
// API pública `/v1` (que recusa navegador, D-79). Sem login: o token do link é a credencial.
// Contrato em `@zapet/contracts` (`connect.ts`).
//
// - `GET  /connect/:token`              → o que a página mostra; marca o link como aberto.
// - `POST /connect/:token/qr`           → QR (computador). A página pede de novo a cada 20 s.
// - `POST /connect/:token/pairing-code` → `{ phone }`: código de pareamento (celular, D-107). A
//                                         página pede um novo a cada 60 s, sem contador (D-128).
// - `GET  /connect/:token/live`         → WebSocket com o status ao vivo (`ConnectLiveMessage`).
// - `GET  /connect/:token/logo`         → logo da marca de quem gerou o link (F7-02, Agentes 3+).
//
// Marca própria (F7-02, D-14): do Agentes 3 em diante, a página recebe `brand` com o nome, a cor
// (com contraste garantido) e o endereço do logo, todos validados no painel. Abaixo, `null`.
//
// Endereço da agência (F7-02b): a página aberta em `https://<slug>.zapet.dev` manda essa origem
// (`Origin`, que a página não escolhe). O link só vale no endereço da conta dona dele (o atual ou um
// ainda em quarentena): o de A aberto em `b.zapet.dev` responde `404`, igual a token inexistente.
// Sem origem de agência (`conectar.zapet.dev`, imagem do logo), vale como antes.
//
// O fornecedor só aparece pelas funções de `instances/store.ts`, pela interface `Provider` (D-02),
// com a mesma flag por tenant das instâncias de produção (D-109). A instância de teste conecta na
// hora pelo sandbox, sem QR (D-26).
//
// Link cancelado: `410 connect_link_revoked`. Vencido (24 h) ou já usado numa conexão que caiu:
// `410 connect_link_expired`. Token que não existe: `404 not_found`. Rate limit por IP (antes de
// abrir o banco), por link nas leituras e, mais apertado, por link no que chama o fornecedor.
// O número do pareamento não é guardado nem logado (D-40).
import {
  CONNECT_PAIRING_REFRESH_SECONDS,
  CONNECT_QR_REFRESH_SECONDS,
  type ConnectPageBody,
  type ConnectPairingBody,
  type ConnectQrBody,
  connectSubdomainFromOrigin,
} from '@zapet/contracts';
import { connectionStringFromEnv, createDb, type Db, openSql } from '@zapet/db';
import type { ProviderAlert } from '@zapet/provider';
import { type Context, Hono } from 'hono';
import { executionContext } from '../dashboard/session.js';
import type { Env } from '../env.js';
import { ApiError } from '../errors.js';
import {
  type LiveEnv,
  type LiveProviderFactory,
  liveInstancesEnabled,
  whatsMiauFromEnv,
} from '../instances/live.js';
import {
  connectInstance,
  getInstance,
  type Instance,
  instanceQr,
  LIVE_DISABLED,
  type LiveContext,
  refreshInstanceStatus,
} from '../instances/store.js';
import type { ApiKeyAuth } from '../keys/middleware.js';
import type { LiveNamespace } from '../live/protocol.js';
import type { MediaBucket } from '../media/config.js';
import { normalizePhone } from '../messages/recipient.js';
import type { RateLimitPolicy } from '../ratelimit/bucket.js';
import { type RateLimitClient, rateLimitFromEnv } from '../ratelimit/client.js';
import { logoResponse } from '../team/brand-routes.js';
import { brandLogo, connectBrand } from '../team/public.js';
import { holdsSubdomain } from '../team/subdomain.js';
import { broadcastConnectStatus, maskPhone, openConnectSocket, statusMessage } from './live.js';
import {
  findPublicLink,
  linkExpired,
  linkNotFound,
  linkRevoked,
  markInstanceConnected,
  markOpened,
  type PublicLink,
} from './store.js';

/** Por IP, em todas as rotas, antes de abrir o banco (barra quem tenta adivinhar tokens). */
export const CONNECT_IP_POLICY: RateLimitPolicy = { rate: 2, burst: 30 };
/** Por link, nas leituras (página e WebSocket). */
export const CONNECT_READ_POLICY: RateLimitPolicy = { rate: 1, burst: 20 };
/**
 * Por link, no que chama o fornecedor (QR e código): 1 a cada 5 s, rajada de 6. A página pede um
 * QR a cada 20 s e um código a cada 60 s; sobra para "Gerar outro código".
 */
export const CONNECT_PROVIDER_POLICY: RateLimitPolicy = { rate: 0.2, burst: 6 };

/** Conexões por requisição: o pool de verdade é o Hyperdrive. */
const MAX_CONNECTIONS = 2;

export interface ConnectRoutesOptions {
  /** Provider de produção. Padrão: `WhatsMiauProvider` pelos secrets `WHATSMIAU_*`. */
  readonly live?: LiveProviderFactory;
  /** Alerta crítico do fornecedor (conta suspensa, credencial recusada). Só metadados. */
  readonly onProviderAlert?: (alert: ProviderAlert) => void;
  /** Rate limit. Padrão: o binding `RATE_LIMIT`; sem ele, não limita. */
  readonly rateLimit?: Pick<RateLimitClient, 'consume'> | null;
}

interface ConnectVariables {
  requestId: string;
  db: Db;
}

type ConnectEnv = { Bindings: Env; Variables: ConnectVariables };

/** A página no momento: o link, a instância e o status já decidido. */
interface Snapshot {
  readonly page: PublicLink;
  readonly instance: Instance;
  readonly status: 'waiting' | 'connected';
}

export function connectRoutes(options: ConnectRoutesOptions = {}): Hono<ConnectEnv> {
  const app = new Hono<ConnectEnv>();
  const liveFactory = options.live ?? whatsMiauFromEnv;
  const onAlert = options.onProviderAlert ?? (() => {});

  const limiter = (c: Context<ConnectEnv>): Pick<RateLimitClient, 'consume'> | null =>
    options.rateLimit !== undefined ? options.rateLimit : rateLimitFromEnv(c.env);

  /** Gasta uma ficha do balde; recusada, `429` com `Retry-After`. DO fora do ar: passa. */
  const limit = async (c: Context<ConnectEnv>, name: string, policy: RateLimitPolicy) => {
    const client = limiter(c);
    if (!client) return;
    let decision: Awaited<ReturnType<RateLimitClient['consume']>>;
    try {
      decision = await client.consume(name, policy);
    } catch {
      return;
    }
    if (decision.allowed) return;
    throw new ApiError('rate_limited', {
      detail: 'Muitas tentativas neste link em pouco tempo.',
      hint: 'Espere alguns segundos e tente de novo.',
      retryAfter: decision.retryAfter ?? 1,
    });
  };

  /** Fornecedor real só para instância de produção, com a flag da F3-04 olhada para a conta. */
  const liveFor = (c: Context<ConnectEnv>, page: PublicLink): LiveContext => {
    if (page.mode !== 'live') return LIVE_DISABLED;
    const env = (c.env ?? {}) as LiveEnv;
    return {
      enabled: liveInstancesEnabled(env, page.tenantId),
      provider: liveFactory(env, onAlert),
    };
  };

  /** O link visto como uma key do projeto e do modo da instância (reuso de `instances/store`). */
  const authOf = (page: PublicLink): ApiKeyAuth => ({
    keyId: page.link.id,
    tenantId: page.tenantId,
    projectId: page.link.projectId,
    mode: page.mode,
    tenantStatus: page.tenantStatus,
  });

  /**
   * Link + instância agora. Na de produção, pergunta ao fornecedor (o webhook de conexão não grava
   * o status da instância, e uma queda depois da conexão também não); se ele falhar, vale o que
   * está no banco. Só a página e o WebSocket chamam, com o balde de leitura do link.
   */
  const snapshot = async (c: Context<ConnectEnv>, page: PublicLink): Promise<Snapshot> => {
    const db = c.get('db');
    const auth = authOf(page);
    let instance = await getInstance(db, auth, page.link.instanceId);
    const live = liveFor(c, page);
    if (instance.mode === 'live' && live.enabled && live.provider) {
      instance = await refreshInstanceStatus(db, auth, instance.id, live).catch(() => instance);
    }
    return settle(c, page, instance);
  };

  /**
   * Decide o status da página e barra o link que não vale. Conectou agora por este link: marca
   * o link como usado e avisa as páginas abertas.
   */
  const settle = async (
    c: Context<ConnectEnv>,
    page: PublicLink,
    instance: Instance,
  ): Promise<Snapshot> => {
    const { link } = page;
    if (link.revokedAt) throw linkRevoked();
    const connected = instance.status === 'connected';
    if (link.connectedAt) {
      // Link usado: só mostra que está conectado; caiu depois, o link não vale mais.
      if (!connected) throw linkExpired(true);
      return { page, instance, status: 'connected' };
    }
    if (link.expiresAt.getTime() <= Date.now()) throw linkExpired();
    if (connected) await linkConnected(c, page, instance);
    return { page, instance, status: connected ? 'connected' : 'waiting' };
  };

  const linkConnected = async (c: Context<ConnectEnv>, page: PublicLink, instance: Instance) => {
    const changed = await c
      .get('db')
      .withTenant(page.tenantId, (tx) => markInstanceConnected(tx, page.tenantId, instance.id));
    const message = statusMessage('connected', instance.connectedPhone);
    const namespace = c.env?.LIVE_INSPECTOR as LiveNamespace | undefined;
    for (const linkId of changed) {
      await broadcastConnectStatus(namespace, page.tenantId, linkId, message);
    }
  };

  /** Barreiras antes de chamar o fornecedor: link valendo e instância ainda sem conexão. */
  const beforeProvider = async (c: Context<ConnectEnv>, page: PublicLink) => {
    if (page.link.revokedAt) throw linkRevoked();
    await limit(
      c,
      `ratelimit:connect:provider:${page.tenantId}:${page.link.id}`,
      CONNECT_PROVIDER_POLICY,
    );
    const current = await getInstance(c.get('db'), authOf(page), page.link.instanceId);
    return settle(c, page, current);
  };

  /** Link do path, só no endereço da conta dona dele (de A em `b.zapet.dev`: `404`). */
  const findLink = async (c: Context<ConnectEnv>): Promise<PublicLink> => {
    const page = await findPublicLink(c.get('db'), c.req.param('token') ?? '');
    const slug = connectSubdomainFromOrigin(c.req.header('Origin') ?? '');
    if (slug !== null && !(await holdsSubdomain(c.get('db'), page.tenantId, slug))) {
      throw linkNotFound();
    }
    return page;
  };

  /**
   * O link de novo, depois da chamada ao fornecedor: cancelado ou vencido enquanto ela rodava,
   * o QR ou código já gerado não sai (o `settle` com o link relido responde `410`).
   */
  const reread = (c: Context<ConnectEnv>, page: PublicLink): Promise<PublicLink> =>
    findLink(c).then((fresh) =>
      fresh.link.id === page.link.id ? fresh : Promise.reject(linkRevoked()),
    );

  // Rate limit por IP e banco da requisição.
  app.use(async (c, next) => {
    const ip = c.req.header('cf-connecting-ip') ?? 'unknown';
    await limit(c, `ratelimit:connect:ip:${await sha256(ip)}`, CONNECT_IP_POLICY);
    const db = createDb({
      sql: openSql(connectionStringFromEnv(c.env ?? {}), MAX_CONNECTIONS),
    });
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

  /** Link do path, com o balde de leitura dele. */
  const open = async (c: Context<ConnectEnv>): Promise<PublicLink> => {
    const page = await findLink(c);
    await limit(c, `ratelimit:connect:read:${page.tenantId}:${page.link.id}`, CONNECT_READ_POLICY);
    return page;
  };

  app.get('/:token', async (c) => {
    const page = await open(c);
    const state = await snapshot(c, page);
    if (!page.link.openedAt) await markOpened(c.get('db'), page.tenantId, page.link.id);
    const body: ConnectPageBody = {
      status: state.status,
      expires_at: page.link.expiresAt.toISOString(),
      inviter_name: page.link.inviterName,
      instance_name: page.instanceName,
      mode: page.mode,
      connected_phone_masked:
        state.status === 'connected' ? maskPhone(state.instance.connectedPhone) : null,
      // Conectou agora (por este link): o `connected_at` gravado é deste instante.
      connected_at:
        page.link.connectedAt?.toISOString() ??
        (state.status === 'connected' ? new Date().toISOString() : null),
      brand: await connectBrand(c.get('db'), page.tenantId, (version) => {
        const url = new URL(`/connect/${encodeURIComponent(c.req.param('token'))}/logo`, c.req.url);
        url.searchParams.set('v', String(version));
        return url.toString();
      }),
    };
    return send(c, body);
  });

  app.get('/:token/logo', async (c) => {
    const page = await open(c);
    const bucket = c.env?.MEDIA_BUCKET as unknown as MediaBucket | undefined;
    const brand = bucket ? await brandLogo(c.get('db'), page.tenantId) : null;
    if (!bucket || !brand) {
      throw new ApiError('not_found', {
        detail: 'Este link não tem logo.',
        hint: 'A página usa a marca do Zapet.',
      });
    }
    // O endereço muda quando o logo muda (`?v=`): pode ficar em cache.
    return logoResponse(bucket, brand, 'public, max-age=3600');
  });

  app.post('/:token/qr', async (c) => {
    const page = await findLink(c);
    const state = await beforeProvider(c, page);
    const done = (qr: string | null, s: Snapshot): Response =>
      send(c, {
        status: s.status,
        qr_code: s.status === 'connected' ? null : qr,
        refresh_in: CONNECT_QR_REFRESH_SECONDS,
        connected_phone_masked:
          s.status === 'connected' ? maskPhone(s.instance.connectedPhone) : null,
      } satisfies ConnectQrBody);
    if (state.status === 'connected') return done(null, state);

    const db = c.get('db');
    const auth = authOf(page);
    const live = liveFor(c, page);
    // QR da sessão já aberta; sem sessão aberta (ou na de teste), abre uma.
    let view = page.mode === 'live' ? await instanceQr(db, auth, page.link.instanceId, live) : null;
    if (!view || (view.qrCode === null && view.instance.status !== 'connected')) {
      view = await connectInstance(db, auth, page.link.instanceId, undefined, live);
    }
    return done(view.qrCode, await settle(c, await reread(c, page), view.instance));
  });

  app.post('/:token/pairing-code', async (c) => {
    const page = await findLink(c);
    const body = await readJson(c.req.raw);
    const state = await beforeProvider(c, page);
    const done = (code: string | null, s: Snapshot): Response =>
      send(c, {
        status: s.status,
        pairing_code: s.status === 'connected' ? null : code,
        refresh_in: CONNECT_PAIRING_REFRESH_SECONDS,
        connected_phone_masked:
          s.status === 'connected' ? maskPhone(s.instance.connectedPhone) : null,
      } satisfies ConnectPairingBody);
    if (state.status === 'connected') return done(null, state);

    if (typeof body.phone !== 'string' || body.phone.trim() === '') {
      throw new ApiError('validation_failed', {
        detail: 'O campo `phone` é obrigatório.',
        hint: 'Envie o número do WhatsApp que vai ser conectado, com DDD, ex.: "11 98765-4321".',
      });
    }
    const phone = normalizePhone(body.phone);
    const view = await connectInstance(
      c.get('db'),
      authOf(page),
      page.link.instanceId,
      phone,
      liveFor(c, page),
    );
    return done(view.pairingCode, await settle(c, await reread(c, page), view.instance));
  });

  app.get('/:token/live', async (c) => {
    const namespace = c.env?.LIVE_INSPECTOR as LiveNamespace | undefined;
    if (!namespace) {
      throw new ApiError('not_found', {
        detail: `A rota ${c.req.method} ${c.req.path} não existe.`,
        hint: 'Acompanhe o status pela rota GET /connect/{token}.',
      });
    }
    if (c.req.header('Upgrade')?.toLowerCase() !== 'websocket') {
      throw new ApiError('invalid_request', {
        detail: 'Esta rota só aceita conexão WebSocket.',
        hint: 'Conecte com `new WebSocket(url)` a partir da página de conexão.',
      });
    }
    const page = await open(c);
    const state = await snapshot(c, page);
    const upstream = await openConnectSocket(
      namespace,
      page.tenantId,
      page.link.id,
      statusMessage(state.status, state.instance.connectedPhone),
    );
    if (upstream.status !== 101 || !upstream.webSocket) {
      await upstream.body?.cancel();
      throw new Error(`LiveInspector recusou a conexão da página (${upstream.status})`);
    }
    return new Response(null, { status: 101, webSocket: upstream.webSocket });
  });

  return app;
}

function send(c: Context<ConnectEnv>, body: unknown): Response {
  c.header('Cache-Control', 'no-store');
  return c.json(body, 200);
}

async function readJson(request: Request): Promise<Record<string, unknown>> {
  const body: unknown = await request.json().catch(() => undefined);
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw new ApiError('invalid_request', {
      detail: 'O corpo da requisição precisa ser um objeto JSON.',
      hint: 'Envie `Content-Type: application/json` com {"phone": "11 98765-4321"}.',
    });
  }
  return body as Record<string, unknown>;
}

/** SHA-256 em hex: o IP não entra cru no nome do balde. */
async function sha256(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  let hex = '';
  for (const byte of new Uint8Array(digest)) hex += byte.toString(16).padStart(2, '0');
  return hex;
}
