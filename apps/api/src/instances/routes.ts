// Rotas de instâncias da API pública (F2-05), em `/v1/instances`, pela key do projeto
// (`Authorization: Bearer zp_test_...`, D-18). Contrato em `@zapet/contracts/openapi.yaml`.
//
// - `GET    /v1/instances`      → lista do projeto e do modo da key (paginação D-50).
// - `POST   /v1/instances`      → cria `{ name? }`; de teste, nasce conectada (D-26), até 5.
// - `GET    /v1/instances/:id`  → uma instância (`:id` é o id público `inst_...`).
// - `PATCH  /v1/instances/:id`  → renomeia `{ name }`.
// - `DELETE /v1/instances/:id`  → exclui (a de teste some na hora).
//
// Produção (F3-04), atrás da flag `instances.live` (D-109):
// - `POST   /v1/instances`                 → com `zp_live_`, cria no fornecedor só dentro da
//   franquia; acima dela, `402 quota_exceeded` (D-76).
// - `POST   /v1/instances/:id/connect`     → `{ phone? }`: QR e, com `phone`, código de pareamento.
// - `GET    /v1/instances/:id/qr`          → QR atual (`null` se conectada).
// - `GET    /v1/instances/:id/status`      → estado lido agora no fornecedor.
// - `POST   /v1/instances/:id/disconnect`  → encerra a sessão; a vaga continua. Trocar de número
//   (D-34) é desconectar e conectar o outro na mesma instância, sem custo.
// No sandbox, as mesmas rotas respondem na hora (sem QR; `connect` reconecta).
//
// Opções e verificação de números (F3-11, D-120), produção atrás da flag `instances.operations`:
// - `GET    /v1/instances/:id/settings`       → recusar ligações, ignorar grupos, sempre online,
//   ler sozinho (guardadas pelo Zapet: o fornecedor não tem leitura).
// - `PATCH  /v1/instances/:id/settings`       → muda só o que vier; produção vale no WhatsApp.
// - `POST   /v1/instances/:id/numbers/check`  → quais números têm WhatsApp (até 20, uma ficha
//   do limite de envio por número distinto).
//
// Leituras (`GET`) passam pelo rate limit de leitura (F2-09, D-49): 50 req/s por key, com os
// headers `RateLimit-*` em toda resposta depois da key. As escritas não gastam esse balde.
//
// Id de outro projeto ou de outra conta: `404 not_found`. Id de outro modo: `409
// instance_mode_mismatch` (D-93.5). Erros em problem+json pelo `onError` do app (D-21).
import type { ProviderAlert } from '@zapet/provider';
import { type Context, Hono } from 'hono';
import { ApiError } from '../errors.js';
import { fromPublicId, toPublicId } from '../ids.js';
import { type ApiKeyAuthOptions, type ApiKeyEnv, apiKeyAuth } from '../keys/middleware.js';
import { trackFunnel } from '../metrics/track.js';
import { limitSend, type RateLimitOptions, readRateLimit } from '../ratelimit/http.js';
import {
  type LiveEnv,
  type LiveProviderFactory,
  liveInstancesEnabled,
  whatsMiauFromEnv,
} from './live.js';
import { liveOperation, type OperationsOptions } from './operations.js';
import {
  checkCost,
  checkNumbers,
  parseCheckBody,
  parseSettingsBody,
  readSettings,
  settingsTarget,
  updateSettings,
} from './options.js';
import {
  connectInstance,
  createInstance,
  deleteInstance,
  disconnectInstance,
  fakeSandbox,
  getInstance,
  type Instance,
  instanceQr,
  LIVE_DISABLED,
  type LiveContext,
  listInstances,
  refreshInstanceStatus,
  renameInstance,
  type SandboxProviderFactory,
} from './store.js';

export interface InstancesRoutesOptions extends ApiKeyAuthOptions {
  /** Provider do sandbox para as instâncias de teste. Padrão: `FakeProvider` com `autoConnect`. */
  readonly sandbox?: SandboxProviderFactory;
  /** Provider de produção. Padrão: `WhatsMiauProvider` pelos secrets `WHATSMIAU_*`. */
  readonly live?: LiveProviderFactory;
  /** Alerta crítico do fornecedor (conta suspensa, credencial recusada). Só metadados. */
  readonly onProviderAlert?: (alert: ProviderAlert) => void;
  /** Rate limit de leitura (D-49). Padrão: o binding `RATE_LIMIT`; sem ele, não limita. */
  readonly rateLimit?: RateLimitOptions;
  /**
   * Operações além do envio (F3-11): opções e verificação de números. Padrão: o mesmo provider
   * de `live` e a flag `instances.operations`.
   */
  readonly operations?: OperationsOptions;
}

export function instancesRoutes(options: InstancesRoutesOptions = {}): Hono<ApiKeyEnv> {
  const app = new Hono<ApiKeyEnv>();
  const sandbox = options.sandbox ?? fakeSandbox;
  const liveFactory = options.live ?? whatsMiauFromEnv;
  const onAlert = options.onProviderAlert ?? (() => {});

  /** Fornecedor real só para key de produção, com a flag da F3-04 olhada para a conta. */
  const live = (c: Context<ApiKeyEnv>): LiveContext => {
    const auth = c.get('apiKey');
    if (auth.mode !== 'live') return LIVE_DISABLED;
    const env = (c.env ?? {}) as LiveEnv;
    return {
      enabled: liveInstancesEnabled(env, auth.tenantId),
      provider: liveFactory(env, onAlert),
    };
  };

  app.use(apiKeyAuth(options));
  const readLimit = readRateLimit(options.rateLimit);
  app.use((c, next) => (c.req.method === 'GET' ? readLimit(c, next) : next()));

  app.get('/', async (c) => {
    const page = await listInstances(c.get('db'), c.get('apiKey'), {
      limit: c.req.query('limit') ?? null,
      startingAfter: c.req.query('starting_after') ?? null,
      endingBefore: c.req.query('ending_before') ?? null,
      since: c.req.query('since') ?? null,
    });
    return send(c, { data: page.data.map(instanceBody), has_more: page.hasMore });
  });

  app.post('/', async (c) => {
    const body = await readJson(c.req.raw, true);
    const instance = await createInstance(
      c.get('db'),
      c.get('apiKey'),
      body.name,
      sandbox,
      live(c),
    );
    const { tenantId, projectId } = c.get('apiKey'); // Funil (F2-13): 1ª instância de teste.
    if (instance.mode === 'test')
      await trackFunnel(c, { tenantId, projectId, step: 'test_instance', via: 'api' });
    return send(c, instanceBody(instance), 201);
  });

  app.get('/:id', async (c) => {
    const instance = await getInstance(c.get('db'), c.get('apiKey'), instanceIdParam(c));
    return send(c, instanceBody(instance));
  });

  app.patch('/:id', async (c) => {
    const body = await readJson(c.req.raw, false);
    const instance = await renameInstance(
      c.get('db'),
      c.get('apiKey'),
      instanceIdParam(c),
      body.name,
    );
    return send(c, instanceBody(instance));
  });

  app.post('/:id/connect', async (c) => {
    const body = await readJson(c.req.raw, true);
    const result = await connectInstance(
      c.get('db'),
      c.get('apiKey'),
      instanceIdParam(c),
      body.phone,
      live(c),
    );
    return send(c, {
      instance: instanceBody(result.instance),
      qr_code: result.qrCode,
      pairing_code: result.pairingCode,
    });
  });

  app.get('/:id/qr', async (c) => {
    const result = await instanceQr(c.get('db'), c.get('apiKey'), instanceIdParam(c), live(c));
    return send(c, { instance: instanceBody(result.instance), qr_code: result.qrCode });
  });

  app.get('/:id/status', async (c) => {
    const instance = await refreshInstanceStatus(
      c.get('db'),
      c.get('apiKey'),
      instanceIdParam(c),
      live(c),
    );
    return send(c, instanceBody(instance));
  });

  app.post('/:id/disconnect', async (c) => {
    const instance = await disconnectInstance(
      c.get('db'),
      c.get('apiKey'),
      instanceIdParam(c),
      live(c),
    );
    return send(c, instanceBody(instance));
  });

  // ---- Opções e verificação de números (F3-11, D-120) ----

  const operations: OperationsOptions = {
    provider: liveFactory,
    onProviderAlert: onAlert,
    ...options.operations,
  };
  const liveOp = (c: Context<ApiKeyEnv>, providerRef: string | null) =>
    liveOperation(operations, c.env as LiveEnv | undefined, c.get('apiKey'), providerRef);

  app.get('/:id/settings', async (c) => {
    const auth = c.get('apiKey');
    const instance = await settingsTarget(c.get('db'), auth, instanceIdParam(c));
    return send(c, await readSettings(c.get('db'), auth, instance));
  });

  app.patch('/:id/settings', async (c) => {
    const auth = c.get('apiKey');
    const instance = await settingsTarget(c.get('db'), auth, instanceIdParam(c));
    const changes = parseSettingsBody(await readJson(c.req.raw, false));
    const live = instance.mode === 'live' ? liveOp(c, instance.providerRef) : null;
    return send(c, await updateSettings(c.get('db'), auth, instance, changes, live));
  });

  app.post('/:id/numbers/check', async (c) => {
    const auth = c.get('apiKey');
    const instance = await settingsTarget(c.get('db'), auth, instanceIdParam(c));
    const items = parseCheckBody(await readJson(c.req.raw, false));
    const live = instance.mode === 'live' ? liveOp(c, instance.providerRef) : null;
    if (live) {
      // Consulta ao WhatsApp: uma ficha do limite de envio por número distinto (D-49). Contar por
      // chamada deixaria varrer 20× mais números que mensagens.
      const limited = await limitSend(c, instance.id, options.rateLimit, checkCost(items));
      if (limited) return limited;
    }
    return send(c, { data: await checkNumbers(items, live) });
  });

  app.delete('/:id', async (c) => {
    await deleteInstance(c.get('db'), c.get('apiKey'), instanceIdParam(c));
    c.header('Cache-Control', 'no-store');
    return c.body(null, 204);
  });

  return app;
}

/**
 * Id do path: só `inst_...` (D-18). Malformado ou de outro recurso vira um uuid impossível, e o
 * store responde `404 not_found` como para uma instância de outro projeto.
 */
function instanceIdParam(c: Context<ApiKeyEnv>): string {
  return fromPublicId('inst', c.req.param('id')) ?? '';
}

/** Corpo de uma instância (schema `Instance`): snake_case (D-17), datas em ISO 8601 UTC. */
export function instanceBody(instance: Instance) {
  return {
    id: toPublicId('inst', instance.id),
    project_id: toPublicId('proj', instance.projectId),
    name: instance.name,
    mode: instance.mode,
    status: instance.status,
    connected_phone: instance.connectedPhone,
    created_at: instance.createdAt.toISOString(),
    updated_at: instance.updatedAt.toISOString(),
  };
}

function send(c: Context<ApiKeyEnv>, body: unknown, status: 200 | 201 = 200): Response {
  c.header('Cache-Control', 'no-store');
  return c.json(body, status);
}

/** Corpo JSON como objeto. Com `optional`, corpo vazio vale `{}` (o POST não exige corpo). */
async function readJson(request: Request, optional: boolean): Promise<Record<string, unknown>> {
  const text = await request.text().catch(() => '');
  if (optional && text.trim() === '') return {};
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    body = undefined;
  }
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw new ApiError('invalid_request', {
      detail: 'O corpo da requisição precisa ser um objeto JSON.',
      hint: 'Envie `Content-Type: application/json` com um objeto, ex.: {"name": "Loja"}.',
    });
  }
  return body as Record<string, unknown>;
}
