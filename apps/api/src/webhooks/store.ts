// Endpoints de webhook (F2-10, D-24, D-80): um por projeto e modo. Tudo dentro da transação do
// tenant (`withTenant`), com filtro por `tenant_id` em toda consulta e a RLS como segunda
// barreira (PLANO §1.2 regra 3, D-56, D-121).
//
// O segredo sai em claro só de `createEndpoint` e `rotateEndpointSecret`; o resto do código vê
// apenas o prefixo. Para assinar, a entrega abre o texto cifrado com `decryptSecret`.
import { type Db, isUuid, type TenantTx } from '@zapet/db';
import { ApiError } from '../errors.js';
import { toPublicId } from '../ids.js';
import { projectForNewInstance, resolveProjectScope } from '../projects/store.js';
import { encryptSecret, generateSecret, secretPrefix } from './crypto.js';
import { checkWebhookUrl, rejectionDetail } from './url.js';

export type EndpointMode = 'test' | 'live';
export type EndpointStatus = 'active' | 'paused';
export type PauseReason = 'failing' | 'manual';

export interface WebhookEndpoint {
  id: string;
  tenantId: string;
  projectId: string;
  mode: EndpointMode;
  url: string;
  secretPrefix: string;
  status: EndpointStatus;
  pausedAt: Date | null;
  pauseReason: PauseReason | null;
  lastSuccessAt: Date | null;
  lastFailureAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface CreatedEndpoint {
  endpoint: WebhookEndpoint;
  /** Segredo em claro: a única vez que ele sai do Zapet. */
  secret: string;
}

export interface CreateEndpointInput {
  projectId?: unknown;
  mode?: unknown;
  url?: unknown;
}

export interface UpdateEndpointInput {
  url?: unknown;
  status?: unknown;
}

export type EndpointRow = {
  id: string;
  tenant_id: string;
  project_id: string;
  mode: EndpointMode;
  url: string;
  secret_ciphertext: string;
  secret_prefix: string;
  status: EndpointStatus;
  paused_at: Date | string | null;
  pause_reason: PauseReason | null;
  last_success_at: Date | string | null;
  last_failure_at: Date | string | null;
  created_at: Date | string;
  updated_at: Date | string;
};

export const ENDPOINT_COLUMNS =
  'id, tenant_id, project_id, mode, url, secret_ciphertext, secret_prefix, status, paused_at, ' +
  'pause_reason, last_success_at, last_failure_at, created_at, updated_at';

/** Endpoints da conta, filtrados pelo seletor de projeto (D-80) e pelo modo. */
export async function listEndpoints(
  db: Db,
  tenantId: string,
  filters: { projectId?: string | null; mode?: string | null } = {},
): Promise<WebhookEndpoint[]> {
  const mode = filters.mode?.trim() ? requireMode(filters.mode.trim()) : null;
  return db.withTenant(tenantId, async (tx) => {
    const scope = await resolveProjectScope(tx, tenantId, filters.projectId);
    const params: unknown[] = [tenantId];
    const where = ['tenant_id = $1'];
    if (scope.kind === 'project') {
      params.push(scope.projectId);
      where.push(`project_id = $${params.length}`);
    }
    if (mode !== null) {
      params.push(mode);
      where.push(`mode = $${params.length}`);
    }
    const rows = await tx.query<EndpointRow>(
      `SELECT ${ENDPOINT_COLUMNS} FROM webhook_endpoints
        WHERE ${where.join(' AND ')}
        ORDER BY created_at DESC, id DESC`,
      params,
    );
    return rows.map(toEndpoint);
  });
}

export async function getEndpoint(
  db: Db,
  tenantId: string,
  endpointId: string,
): Promise<WebhookEndpoint> {
  return db.withTenant(tenantId, async (tx) =>
    toEndpoint(await findEndpoint(tx, tenantId, endpointId)),
  );
}

/** Cria o endpoint do projeto e modo. Já existe um? `422` com o caminho para editar. */
export async function createEndpoint(
  db: Db,
  tenantId: string,
  masterKey: string,
  input: CreateEndpointInput,
): Promise<CreatedEndpoint> {
  const mode = requireMode(input.mode);
  const url = requireUrl(input.url);
  if (
    input.projectId !== undefined &&
    input.projectId !== null &&
    typeof input.projectId !== 'string'
  ) {
    throw new ApiError('validation_failed', {
      detail: '`project_id` precisa ser o id de um projeto (proj_...).',
    });
  }
  return db.withTenant(tenantId, async (tx) => {
    // Sem `project_id`, o projeto padrão (D-80); com ele, precisa ser da conta (`404`).
    const projectId = await projectForNewInstance(
      tx,
      tenantId,
      (input.projectId as string | null | undefined) ?? null,
    );
    const [existing] = await tx.query<{ id: string }>(
      'SELECT id FROM webhook_endpoints WHERE tenant_id = $1 AND project_id = $2 AND mode = $3',
      [tenantId, projectId, mode],
    );
    if (existing) {
      throw new ApiError('validation_failed', {
        detail: `O projeto já tem um webhook de ${mode === 'test' ? 'teste' : 'produção'} (${toPublicId('wh', String(existing.id))}).`,
        hint: 'Cada projeto tem um webhook por modo. Para trocar a URL, use PATCH no webhook existente.',
      });
    }
    const id = crypto.randomUUID();
    const secret = generateSecret();
    const ciphertext = await encryptSecret(masterKey, secret, { tenantId, endpointId: id });
    const [row] = await tx.query<EndpointRow>(
      `INSERT INTO webhook_endpoints
         (id, tenant_id, project_id, mode, url, secret_ciphertext, secret_prefix)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING ${ENDPOINT_COLUMNS}`,
      [id, tenantId, projectId, mode, url, ciphertext, secretPrefix(secret)],
    );
    if (!row) throw new Error('webhooks: INSERT sem retorno');
    return { endpoint: toEndpoint(row), secret };
  });
}

/**
 * Troca a URL e/ou o status. `status: "active"` reativa um endpoint pausado (D-24); o backlog
 * guardado durante a pausa é escolha da pessoa (F2-11, D-93.9). `status: "paused"` pausa à mão.
 */
export async function updateEndpoint(
  db: Db,
  tenantId: string,
  endpointId: string,
  input: UpdateEndpointInput,
): Promise<WebhookEndpoint> {
  return db.withTenant(tenantId, async (tx) => {
    const current = await findEndpoint(tx, tenantId, endpointId, true);
    if (input.url === undefined && input.status === undefined) {
      throw new ApiError('validation_failed', {
        detail: 'Nada para alterar.',
        hint: 'Envie `url` e/ou `status` ("active" ou "paused").',
      });
    }
    const url = input.url === undefined ? current.url : requireUrl(input.url);
    const status = input.status === undefined ? current.status : requireStatus(input.status);
    const pausing = status === 'paused' && current.status !== 'paused';
    const resuming = status === 'active' && current.status === 'paused';
    const [row] = await tx.query<EndpointRow>(
      `UPDATE webhook_endpoints
          SET url = $3,
              status = $4,
              paused_at = CASE WHEN $5 THEN now() WHEN $6 THEN NULL ELSE paused_at END,
              pause_reason = CASE WHEN $5 THEN 'manual' WHEN $6 THEN NULL ELSE pause_reason END,
              updated_at = now()
        WHERE tenant_id = $1 AND id = $2
        RETURNING ${ENDPOINT_COLUMNS}`,
      [tenantId, current.id, url, status, pausing, resuming],
    );
    if (!row) throw new Error('webhooks: UPDATE sem retorno');
    return toEndpoint(row);
  });
}

/** Segredo novo; o anterior para de valer na hora. */
export async function rotateEndpointSecret(
  db: Db,
  tenantId: string,
  masterKey: string,
  endpointId: string,
): Promise<CreatedEndpoint> {
  return db.withTenant(tenantId, async (tx) => {
    const current = await findEndpoint(tx, tenantId, endpointId, true);
    const secret = generateSecret();
    const ciphertext = await encryptSecret(masterKey, secret, {
      tenantId,
      endpointId: current.id,
    });
    const [row] = await tx.query<EndpointRow>(
      `UPDATE webhook_endpoints
          SET secret_ciphertext = $3, secret_prefix = $4, updated_at = now()
        WHERE tenant_id = $1 AND id = $2
        RETURNING ${ENDPOINT_COLUMNS}`,
      [tenantId, current.id, ciphertext, secretPrefix(secret)],
    );
    if (!row) throw new Error('webhooks: UPDATE sem retorno');
    return { endpoint: toEndpoint(row), secret };
  });
}

/** Exclui o endpoint e as entregas dele (as que estiverem na fila viram no-op). */
export async function deleteEndpoint(db: Db, tenantId: string, endpointId: string): Promise<void> {
  await db.withTenant(tenantId, async (tx) => {
    const current = await findEndpoint(tx, tenantId, endpointId, true);
    await tx.query('DELETE FROM webhook_endpoints WHERE tenant_id = $1 AND id = $2', [
      tenantId,
      current.id,
    ]);
  });
}

async function findEndpoint(
  tx: TenantTx,
  tenantId: string,
  endpointId: string,
  forUpdate = false,
): Promise<EndpointRow> {
  const [row] = isUuid(endpointId)
    ? await tx.query<EndpointRow>(
        `SELECT ${ENDPOINT_COLUMNS} FROM webhook_endpoints
          WHERE tenant_id = $1 AND id = $2${forUpdate ? ' FOR UPDATE' : ''}`,
        [tenantId, endpointId],
      )
    : [];
  if (!row) {
    throw new ApiError('not_found', {
      detail: 'Webhook não encontrado nesta conta.',
      hint: 'Confira o id (wh_...) na lista de webhooks do painel.',
    });
  }
  return row;
}

function requireMode(raw: unknown): EndpointMode {
  if (raw === 'test' || raw === 'live') return raw;
  throw new ApiError('validation_failed', {
    detail: '`mode` precisa ser "test" ou "live".',
    hint: 'Use "test" para o webhook do sandbox (zp_test_) e "live" para o de produção (zp_live_).',
  });
}

function requireStatus(raw: unknown): EndpointStatus {
  if (raw === 'active' || raw === 'paused') return raw;
  throw new ApiError('validation_failed', {
    detail: '`status` precisa ser "active" ou "paused".',
    hint: 'Use "active" para reativar um webhook pausado.',
  });
}

function requireUrl(raw: unknown): string {
  const check = checkWebhookUrl(raw);
  if (check.ok) return check.url;
  throw new ApiError('validation_failed', {
    detail: rejectionDetail(check.reason),
    hint: 'Use a URL pública https do seu endpoint, ex.: https://<ref>.supabase.co/functions/v1/zapet-webhook. Para testar no seu computador, use `npx zapet listen`.',
  });
}

export function toEndpoint(row: EndpointRow): WebhookEndpoint {
  return {
    id: String(row.id),
    tenantId: String(row.tenant_id),
    projectId: String(row.project_id),
    mode: row.mode,
    url: row.url,
    secretPrefix: row.secret_prefix,
    status: row.status,
    pausedAt: dateOrNull(row.paused_at),
    pauseReason: row.pause_reason,
    lastSuccessAt: dateOrNull(row.last_success_at),
    lastFailureAt: dateOrNull(row.last_failure_at),
    createdAt: new Date(row.created_at),
    updatedAt: new Date(row.updated_at),
  };
}

function dateOrNull(value: Date | string | null): Date | null {
  return value === null ? null : new Date(value);
}
