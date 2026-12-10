// A instância do envio, no tenant da key (PLANO §1.2 regra 3): `tenant_id` em toda consulta,
// dentro da transação do tenant (RLS como segunda barreira, D-56, D-121). Mesmas respostas da
// rota de instâncias (D-76, D-93.5): outro projeto ou inexistente = `404`, outro modo = `409`.
import { type Db, isUuid } from '@zapet/db';
import { ApiError } from '../errors.js';
import { toPublicId } from '../ids.js';
import type { InstanceMode, InstanceStatus } from '../instances/store.js';
import { type ApiKeyAuth, assertSameProject } from '../keys/middleware.js';

export interface SendTarget {
  readonly id: string;
  readonly projectId: string;
  readonly mode: InstanceMode;
  readonly status: InstanceStatus;
  /** Referência opaca no fornecedor (instância de produção), ou `null` no sandbox. */
  readonly providerRef: string | null;
}

type Row = {
  id: string;
  project_id: string;
  mode: InstanceMode;
  status: InstanceStatus;
  provider_instance_name: string | null;
};

export async function findInstanceForSend(
  db: Db,
  auth: ApiKeyAuth,
  instanceId: string,
): Promise<SendTarget> {
  if (!isUuid(instanceId)) notInThisProject(auth);
  const [row] = await db.withTenant(auth.tenantId, (tx) =>
    tx.query<Row>(
      `SELECT id, project_id, mode, status, provider_instance_name FROM instances
        WHERE tenant_id = $1 AND id = $2`,
      [auth.tenantId, instanceId],
    ),
  );
  if (!row) notInThisProject(auth);
  assertSameProject(auth, String(row.project_id));
  if (row.mode !== auth.mode) throw modeMismatch(String(row.id), row.mode);
  return {
    id: String(row.id),
    projectId: String(row.project_id),
    mode: row.mode,
    status: row.status,
    providerRef: row.provider_instance_name,
  };
}

function notInThisProject(auth: ApiKeyAuth): never {
  assertSameProject(auth, '');
  throw new Error('messages: assertSameProject deveria ter lançado');
}

function modeMismatch(instanceId: string, mode: InstanceMode): ApiError {
  const id = toPublicId('inst', instanceId);
  if (mode === 'test') {
    return new ApiError('instance_mode_mismatch', {
      detail: `A instância ${id} é de teste e a key é de produção (zp_live_).`,
      hint: 'Use uma key zp_test_ com esta instância, ou troque ZAPET_INSTANCE_ID pelo id de uma instância de produção.',
    });
  }
  return new ApiError('instance_mode_mismatch', {
    detail: `A instância ${id} é de produção e a key é de teste (zp_test_).`,
    hint: 'Use uma key zp_live_ com esta instância, ou troque ZAPET_INSTANCE_ID pelo id de uma instância de teste.',
  });
}
