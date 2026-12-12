// Rotas da tela Instâncias do painel (F2-24 no modo teste, F3-20 em produção), em
// `/dashboard/instances`, pela sessão do painel (nunca por API key). Contrato em
// `@zapet/contracts` (`dashboard-instances.ts`).
//
// As regras são as mesmas da API pública (`apps/api/src/instances/store.ts`): o painel chama o
// mesmo store com o projeto e o modo da instância no lugar dos da key, como o Início já faz. Assim
// a franquia (402 `quota_exceeded` acima dela, D-76), a conta suspensa, a flag da F3-04 e o
// fornecedor só por `@zapet/provider` (D-02) valem igual pelos dois caminhos.
//
// O que ainda depende de migration fica de fora, dito em cada rota, sem fingir:
// - excluir instância de produção (Inbox guardada por 7 dias) responde o mesmo `422` da API;
//   por isso "Excluídas recentemente" é sempre vazia e restaurar responde `404`.
// Guardar conversas usa a coluna `instances.inbox_enabled` da F3-08 (só relay quando `false`).
//
// Instância de outra conta: `404 not_found`, igual a um id que não existe. Tudo filtrado por
// `tenant_id`, com a RLS como segunda barreira (D-56, D-121).

import { decideNewInstance, includedInstances, planName } from '@zapet/billing';
import {
  DASHBOARD_INSTANCES_PATH,
  type DashboardDeletedInstanceList,
  type DashboardInstance,
  type DashboardInstanceConnectBody,
  type DashboardInstanceList,
  type DashboardInstanceQrBody,
  type DashboardInstancesSummaryBody,
  type DashboardNextInstance,
  type DashboardSuspensionReason,
  type InstanceSettingsBody,
} from '@zapet/contracts';
import { type Db, isUuid, loadPlan } from '@zapet/db';
import { BASE_RETENTION_DAYS } from '@zapet/pricing';
import type { ProviderAlert } from '@zapet/provider';
import { type Context, Hono } from 'hono';
import { ApiError } from '../errors.js';
import { fromPublicId } from '../ids.js';
import { getInboxSettings, updateInboxSettings } from '../inbox/lgpd.js';
import {
  type LiveEnv,
  type LiveProviderFactory,
  liveInstancesEnabled,
  whatsMiauFromEnv,
} from '../instances/live.js';
import { instanceBody } from '../instances/routes.js';
import {
  connectInstance,
  createInstance,
  deleteInstance,
  disconnectInstance,
  fakeSandbox,
  type Instance,
  instanceQr,
  LIST_LIMIT_DEFAULT,
  LIST_LIMIT_MAX,
  LIVE_DISABLED,
  type LiveContext,
  renameInstance,
  type SandboxProviderFactory,
  sandboxPhone,
} from '../instances/store.js';
import type { ApiKeyAuth } from '../keys/middleware.js';
import { getProject } from '../projects/store.js';
import { type DashboardEnv, dashboardSession } from './session.js';

export { DASHBOARD_INSTANCES_PATH };

export interface DashboardInstancesRoutesOptions {
  /** Provider do sandbox na criação da instância de teste. Padrão: o mesmo da API. */
  readonly sandbox?: SandboxProviderFactory;
  /** Provider de produção. Padrão: `WhatsMiauProvider` pelos secrets `WHATSMIAU_*`. */
  readonly live?: LiveProviderFactory;
  /** Alerta crítico do fornecedor (conta suspensa, credencial recusada). Só metadados. */
  readonly onProviderAlert?: (alert: ProviderAlert) => void;
}

type Mode = 'test' | 'live';

interface Target {
  readonly auth: ApiKeyAuth;
  readonly uuid: string;
}

export function dashboardInstancesRoutes(
  options: DashboardInstancesRoutesOptions = {},
): Hono<DashboardEnv> {
  const app = new Hono<DashboardEnv>();
  const sandbox = options.sandbox ?? fakeSandbox;
  const liveFactory = options.live ?? whatsMiauFromEnv;
  const onAlert = options.onProviderAlert ?? (() => {});

  /** Fornecedor real só para instância de produção, com a flag da F3-04 olhada para a conta. */
  const live = (c: Context<DashboardEnv>, mode: Mode): LiveContext => {
    if (mode !== 'live') return LIVE_DISABLED;
    const env = (c.env ?? {}) as LiveEnv;
    return {
      enabled: liveInstancesEnabled(env, c.get('tenantId')),
      provider: liveFactory(env, onAlert),
    };
  };

  /** A instância do path, na conta da sessão, como o store espera (projeto e modo dela). */
  const target = async (c: Context<DashboardEnv>): Promise<Target> => {
    const uuid = fromPublicId('inst', c.req.param('id')) ?? '';
    const tenantId = c.get('tenantId');
    const [row] = isUuid(uuid)
      ? await c.get('db').withTenant(tenantId, (tx) =>
          tx.query<{ project_id: string; mode: Mode; tenant_status: 'active' | 'suspended' }>(
            `SELECT i.project_id, i.mode, t.status AS tenant_status
               FROM instances i JOIN tenants t ON t.id = i.tenant_id
              WHERE i.tenant_id = $1 AND i.id = $2`,
            [tenantId, uuid],
          ),
        )
      : [];
    if (!row) throw instanceNotFound();
    return {
      uuid,
      auth: {
        keyId: '',
        tenantId,
        projectId: String(row.project_id),
        mode: row.mode,
        tenantStatus: row.tenant_status,
      },
    };
  };

  app.use(dashboardSession({ originHint: 'Gerencie as instâncias pelo painel.' }));

  app.get('/', async (c) => {
    const tenantId = c.get('tenantId');
    const db = c.get('db');
    const project = await getProject(
      db,
      tenantId,
      fromPublicId('proj', c.req.query('project_id') ?? '') ?? '',
    );
    const mode = modeParam(c.req.query('mode'));
    const limit = limitParam(c.req.query('limit'));
    const rows = await db.withTenant(tenantId, (tx) =>
      tx.query<DashboardRow>(
        `SELECT ${COLUMNS} FROM instances
          WHERE tenant_id = $1 AND project_id = $2 AND mode = $3
          ORDER BY created_at DESC, id DESC
          LIMIT $4`,
        [tenantId, project.id, mode, limit + 1],
      ),
    );
    return send(c, {
      data: rows.slice(0, limit).map(dashboardBody),
      has_more: rows.length > limit,
    } satisfies DashboardInstanceList);
  });

  app.get('/summary', async (c) => {
    return send(c, await summary(c.get('db'), c.get('tenantId')));
  });

  // Sem migration para guardar a instância excluída, a exclusão de produção ainda é recusada
  // (`deleteInstance`): não há o que listar.
  app.get('/deleted', (c) =>
    send(c, { data: [], has_more: false } satisfies DashboardDeletedInstanceList),
  );

  app.post('/', async (c) => {
    const body = await readJson(c.req.raw, false);
    const tenantId = c.get('tenantId');
    const db = c.get('db');
    const mode = modeParam(body.mode);
    const project = await getProject(
      db,
      tenantId,
      fromPublicId('proj', typeof body.project_id === 'string' ? body.project_id : '') ?? '',
    );
    const [tenant] = await db.withTenant(tenantId, (tx) =>
      tx.query<{ status: 'active' | 'suspended' }>('SELECT status FROM tenants WHERE id = $1', [
        tenantId,
      ]),
    );
    const auth: ApiKeyAuth = {
      keyId: '',
      tenantId,
      projectId: project.id,
      mode,
      tenantStatus: tenant?.status ?? 'active',
    };
    const created = await createInstance(db, auth, body.name, sandbox, live(c, mode));
    return send(c, await reload(db, tenantId, created), 201);
  });

  app.patch('/:id', async (c) => {
    const body = await readJson(c.req.raw, false);
    const { auth, uuid } = await target(c);
    const renamed = await renameInstance(c.get('db'), auth, uuid, body.name);
    return send(c, await reload(c.get('db'), auth.tenantId, renamed));
  });

  app.delete('/:id', async (c) => {
    const { auth, uuid } = await target(c);
    await deleteInstance(c.get('db'), auth, uuid);
    c.header('Cache-Control', 'no-store');
    return c.body(null, 204);
  });

  // Nada fica em "Excluídas recentemente" enquanto a exclusão de produção não existe.
  app.post('/:id/restore', async (c) => {
    await target(c);
    throw new ApiError('not_found', {
      detail: 'Esta instância não está em Excluídas recentemente.',
      hint: 'Atualize a tela Instâncias: só dá para restaurar nos 7 dias depois de excluir.',
    });
  });

  app.post('/:id/connect', async (c) => {
    const body = await readJson(c.req.raw, true);
    const { auth, uuid } = await target(c);
    const result = await connectInstance(c.get('db'), auth, uuid, body.phone, live(c, auth.mode));
    return send(c, {
      instance: await reload(c.get('db'), auth.tenantId, result.instance),
      qr_code: result.qrCode,
      pairing_code: result.pairingCode,
    } satisfies DashboardInstanceConnectBody);
  });

  app.get('/:id/qr', async (c) => {
    const { auth, uuid } = await target(c);
    const result = await instanceQr(c.get('db'), auth, uuid, live(c, auth.mode));
    return send(c, {
      instance: await reload(c.get('db'), auth.tenantId, result.instance),
      qr_code: result.qrCode,
    } satisfies DashboardInstanceQrBody);
  });

  app.post('/:id/disconnect', async (c) => {
    const { auth, uuid } = await target(c);
    const instance = await disconnectInstance(c.get('db'), auth, uuid, live(c, auth.mode));
    return send(c, await reload(c.get('db'), auth.tenantId, instance));
  });

  app.get('/:id/settings', async (c) => {
    const { auth, uuid } = await target(c);
    return send(c, await settings(c.get('db'), auth.tenantId, uuid));
  });

  app.patch('/:id/settings', async (c) => {
    const body = await readJson(c.req.raw, false);
    const { auth, uuid } = await target(c);
    const store = body.store_conversations;
    if (store !== undefined && typeof store !== 'boolean') {
      throw new ApiError('validation_failed', {
        detail: '`store_conversations` precisa ser true ou false.',
        hint: 'Envie {"store_conversations": false} para parar de guardar conversas.',
      });
    }
    if (store !== undefined) {
      // "Só relay" da F3-08 (`instances.inbox_enabled`): o que já está guardado expira no prazo
      // da conta, como diz a confirmação do painel. Apagar agora fica na rota da Inbox.
      await updateInboxSettings(
        c.get('db'),
        { tenantId: auth.tenantId, instanceId: uuid },
        { enabled: store, existingData: 'expire' },
      );
    }
    return send(c, await settings(c.get('db'), auth.tenantId, uuid));
  });

  return app;
}

type DashboardRow = {
  id: string;
  project_id: string;
  name: string;
  mode: Mode;
  status: Instance['status'];
  connected_phone: string | null;
  created_at: Date | string;
  updated_at: Date | string;
  down_since: Date | string | null;
};

const COLUMNS =
  'id, project_id, name, mode, status, connected_phone, created_at, updated_at, down_since';

function dashboardBody(row: DashboardRow): DashboardInstance {
  const id = String(row.id);
  const connected = row.status === 'connected';
  const instance: Instance = {
    id,
    projectId: String(row.project_id),
    name: row.name,
    mode: row.mode,
    status: row.status,
    // No sandbox o número é simulado e sai do id; em produção, o que o fornecedor informou.
    connectedPhone: connected
      ? row.mode === 'test'
        ? sandboxPhone(id)
        : row.connected_phone
      : null,
    createdAt: new Date(row.created_at),
    updatedAt: new Date(row.updated_at),
  };
  return {
    ...instanceBody(instance),
    down_since: row.down_since === null ? null : new Date(row.down_since).toISOString(),
  } as DashboardInstance;
}

/** Relê a instância depois da mudança, para a resposta já sair com `down_since`. */
async function reload(db: Db, tenantId: string, instance: Instance): Promise<DashboardInstance> {
  const [row] = await db.withTenant(tenantId, (tx) =>
    tx.query<DashboardRow>(`SELECT ${COLUMNS} FROM instances WHERE tenant_id = $1 AND id = $2`, [
      tenantId,
      instance.id,
    ]),
  );
  if (!row) throw instanceNotFound();
  return dashboardBody(row);
}

/** Plano, franquia e situação da conta, pelas regras de `@zapet/billing` (D-133, D-134, D-86). */
export async function summary(db: Db, tenantId: string): Promise<DashboardInstancesSummaryBody> {
  const [tenant] = await db.withTenant(tenantId, (tx) =>
    tx.query<{ status: 'active' | 'suspended'; live: number; abuse: boolean }>(
      `SELECT t.status,
              (SELECT count(*)::int FROM instances WHERE tenant_id = $1 AND mode = 'live') AS live,
              EXISTS (SELECT 1 FROM abuse_pauses p
                       WHERE p.tenant_id = $1 AND p.resumed_at IS NULL) AS abuse
         FROM tenants t WHERE t.id = $1`,
      [tenantId],
    ),
  );
  const snapshot = await loadPlan(db, tenantId);
  const tenantStatus = tenant?.status ?? 'active';
  // Pausa aberta do kill-switch (F6-05) é segurança; sem ela, a suspensão é por pagamento.
  const suspensionReason: DashboardSuspensionReason | null =
    tenantStatus === 'suspended' ? (tenant?.abuse ? 'abuse' : 'payment') : null;
  if (!snapshot) {
    return {
      tenant_status: tenantStatus,
      suspension_reason: suspensionReason,
      plan: null,
      live_instances: Number(tenant?.live ?? 0),
      next: 'no_plan',
    };
  }
  const { state, usage } = snapshot;
  const next: DashboardNextInstance = decideNewInstance(state, usage).kind;
  return {
    tenant_status: tenantStatus,
    suspension_reason: suspensionReason,
    plan: {
      id: state.plan,
      name: planName(state.plan),
      included: includedInstances(state),
      extras: state.extras,
      extras_limit: state.extrasLimit,
      retention_days: state.retentionDays ?? BASE_RETENTION_DAYS,
    },
    live_instances: usage.liveInstances,
    next,
  };
}

/** Configurações da instância: guardar conversas (F3-08) e o prazo, que é da conta (D-140). */
async function settings(
  db: Db,
  tenantId: string,
  instanceId: string,
): Promise<InstanceSettingsBody> {
  const inbox = await getInboxSettings(db, { tenantId, instanceId });
  const snapshot = await loadPlan(db, tenantId);
  return {
    store_conversations: inbox.enabled,
    retention_days: snapshot?.state.retentionDays ?? BASE_RETENTION_DAYS,
  };
}

function instanceNotFound(): ApiError {
  return new ApiError('not_found', {
    detail: 'Essa instância não existe nesta conta.',
    hint: 'Confira o ID na tela Instâncias do painel.',
  });
}

function modeParam(raw: unknown): Mode {
  if (raw === 'test' || raw === 'live') return raw;
  throw new ApiError('validation_failed', {
    detail: '`mode` precisa ser "test" ou "live".',
    hint: 'Use "test" para o sandbox e "live" para números de verdade.',
  });
}

function limitParam(raw: string | undefined): number {
  if (raw === undefined || raw.trim() === '') return LIST_LIMIT_DEFAULT;
  const n = /^\d+$/.test(raw) ? Number(raw) : Number.NaN;
  if (!Number.isInteger(n) || n < 1 || n > LIST_LIMIT_MAX) {
    throw new ApiError('validation_failed', {
      detail: `\`limit\` precisa ser um número inteiro de 1 a ${LIST_LIMIT_MAX}.`,
      hint: `Omita \`limit\` para receber ${LIST_LIMIT_DEFAULT} itens.`,
    });
  }
  return n;
}

function send(c: Context<DashboardEnv>, body: unknown, status: 200 | 201 = 200): Response {
  c.header('Cache-Control', 'no-store');
  return c.json(body, status);
}

/** Corpo JSON como objeto. Com `optional`, corpo vazio vale `{}`. */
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
      hint: 'Envie `Content-Type: application/json` com um objeto.',
    });
  }
  return body as Record<string, unknown>;
}
