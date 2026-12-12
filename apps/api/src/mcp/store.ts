// Autorizações das ferramentas de IA no MCP (F5-03, D-94): cada uma vale para um projeto e um
// modo e aparece em API keys › Ferramentas de IA, com desconexão imediata. Tudo dentro da
// transação do tenant (`withTenant`), com filtro por `tenant_id` em toda consulta e a RLS como
// segunda barreira (PLANO §1.2 regra 3).
//
// Ciclo de vida:
//   1. Página de autorização: a pessoa escolhe projeto e modo → linha pendente, presa à sessão do
//      painel (`auth_session_id`), que vale por 10 minutos.
//   2. O Better Auth pergunta o `referenceId` do consentimento → a pendente da sessão. O código
//      OAuth e os tokens saem com esse id.
//   3. Primeiro token emitido → `authorized_at`. A linha deixa de ser pendente e passa a aparecer
//      na lista; a próxima autorização da mesma sessão pede projeto e modo de novo.
//   4. Desconectar → `revoked_at` e os tokens e consentimentos dela apagados. O MCP confere a
//      linha a cada chamada, então o access token que já saiu para de valer na hora.
import type { Db, TenantTx } from '@zapet/db';
import { isUuid } from '@zapet/db';
import { ApiError } from '../errors.js';
import { PENDING_AUTHORIZATION_TTL_SECONDS } from './config.js';

export type McpMode = 'test' | 'live';

export interface McpAuthorization {
  id: string;
  projectId: string;
  projectName: string;
  userId: string;
  userEmail: string;
  mode: McpMode;
  clientId: string;
  clientName: string | null;
  createdAt: Date;
  authorizedAt: Date | null;
  lastUsedAt: Date | null;
  revokedAt: Date | null;
}

/** Último uso gravado no máximo uma vez por minuto: chamada de tool não vira escrita. */
export const LAST_USED_RESOLUTION_SECONDS = 60;
/** Teto da lista (antiabuso; uma conta normal tem poucas ferramentas). */
export const AUTHORIZATION_LIST_LIMIT = 100;
export const MAX_CLIENT_NAME_LENGTH = 100;

type Row = {
  id: string;
  project_id: string;
  project_name: string;
  user_id: string;
  user_email: string;
  mode: McpMode;
  client_id: string;
  client_name: string | null;
  created_at: Date | string;
  authorized_at: Date | string | null;
  last_used_at: Date | string | null;
  revoked_at: Date | string | null;
};

const SELECT = `
  SELECT a.id, a.project_id, p.name AS project_name, a.user_id, u.email AS user_email, a.mode, a.client_id,
         a.client_name, a.created_at, a.authorized_at, a.last_used_at, a.revoked_at
    FROM mcp_authorizations a
    JOIN projects p ON p.tenant_id = a.tenant_id AND p.id = a.project_id
    JOIN users u ON u.tenant_id = a.tenant_id AND u.id = a.user_id`;

export interface PendingInput {
  readonly userId: string;
  readonly authSessionId: string;
  readonly projectId: string;
  readonly mode: McpMode;
  readonly clientId: string;
  readonly clientName: string | null;
}

/**
 * Grava a escolha da página de autorização. A escolha anterior ainda pendente da mesma sessão
 * deixa de valer: a sessão tem no máximo uma pendente.
 */
export async function createPendingAuthorization(
  db: Db,
  tenantId: string,
  input: PendingInput,
): Promise<McpAuthorization> {
  return db.withTenant(tenantId, async (tx) => {
    await tx.query(
      `UPDATE mcp_authorizations SET revoked_at = now()
        WHERE tenant_id = $1 AND auth_session_id = $2
          AND authorized_at IS NULL AND revoked_at IS NULL`,
      [tenantId, input.authSessionId],
    );
    const [row] = await tx.query<{ id: string }>(
      `INSERT INTO mcp_authorizations
         (tenant_id, project_id, user_id, mode, auth_session_id, client_id, client_name)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING id`,
      [
        tenantId,
        input.projectId,
        input.userId,
        input.mode,
        input.authSessionId,
        input.clientId,
        clientNameOf(input.clientName),
      ],
    );
    if (!row) throw new Error('mcp_authorizations: INSERT sem retorno');
    return find(tx, tenantId, String(row.id));
  });
}

/**
 * Descarta uma escolha ainda pendente (o consentimento falhou: pedido OAuth expirado ou
 * adulterado). Não toca autorização que já vale.
 */
export async function discardPendingAuthorization(
  db: Db,
  tenantId: string,
  authorizationId: string,
): Promise<void> {
  if (!isUuid(authorizationId)) return;
  await db.withTenant(tenantId, (tx) =>
    tx.query(
      `UPDATE mcp_authorizations SET revoked_at = now(), auth_session_id = NULL
        WHERE tenant_id = $1 AND id = $2 AND authorized_at IS NULL AND revoked_at IS NULL`,
      [tenantId, authorizationId],
    ),
  );
}

/** Escolha pendente da sessão do painel, dentro dos 10 minutos. `null` se não há. */
export async function findPendingAuthorization(
  db: Db,
  tenantId: string,
  authSessionId: string,
): Promise<{ id: string } | null> {
  if (!isUuid(authSessionId)) return null;
  return db.withTenant(tenantId, async (tx) => {
    const [row] = await tx.query<{ id: string }>(
      `SELECT id FROM mcp_authorizations
        WHERE tenant_id = $1 AND auth_session_id = $2
          AND authorized_at IS NULL AND revoked_at IS NULL
          AND created_at > now() - make_interval(secs => $3)
        ORDER BY created_at DESC LIMIT 1`,
      [tenantId, authSessionId, PENDING_AUTHORIZATION_TTL_SECONDS],
    );
    return row ? { id: String(row.id) } : null;
  });
}

/**
 * Primeiro token emitido: a autorização passa a valer. Idempotente (o refresh chama de novo).
 * Devolve `false` se a autorização não existe, é de outra pessoa ou foi desconectada: aí nenhum
 * token pode sair com ela.
 */
export async function markAuthorized(
  db: Db,
  tenantId: string,
  userId: string,
  authorizationId: string,
): Promise<boolean> {
  if (!isUuid(authorizationId)) return false;
  return db.withTenant(tenantId, async (tx) => {
    const rows = await tx.query<{ id: string }>(
      `UPDATE mcp_authorizations
          SET authorized_at = coalesce(authorized_at, now()), auth_session_id = NULL
        WHERE tenant_id = $1 AND id = $2 AND user_id = $3 AND revoked_at IS NULL
        RETURNING id`,
      [tenantId, authorizationId, userId],
    );
    return rows.length > 0;
  });
}

/**
 * Autorização que vale agora para uma chamada do MCP: da pessoa, já autorizada e não
 * desconectada. `null` em qualquer outro caso (o MCP responde 401 e a ferramenta reautoriza).
 */
export async function activeAuthorization(
  db: Db,
  tenantId: string,
  userId: string,
  authorizationId: string,
): Promise<McpAuthorization | null> {
  if (!isUuid(authorizationId)) return null;
  return db.withTenant(tenantId, async (tx) => {
    const [row] = await tx.query<Row>(
      `${SELECT}
        WHERE a.tenant_id = $1 AND a.id = $2 AND a.user_id = $3
          AND a.authorized_at IS NOT NULL AND a.revoked_at IS NULL`,
      [tenantId, authorizationId, userId],
    );
    return row ? toAuthorization(row) : null;
  });
}

/** Grava o último uso, no máximo uma vez por minuto por autorização. */
export async function touchAuthorization(
  db: Db,
  tenantId: string,
  authorizationId: string,
): Promise<void> {
  await db.withTenant(tenantId, (tx) =>
    tx.query(
      `UPDATE mcp_authorizations SET last_used_at = now()
        WHERE tenant_id = $1 AND id = $2 AND revoked_at IS NULL
          AND (last_used_at IS NULL
               OR last_used_at < now() - make_interval(secs => $3::int))`,
      [tenantId, authorizationId, LAST_USED_RESOLUTION_SECONDS],
    ),
  );
}

export interface ListFilters {
  /** Uuid interno do projeto; `null` lista todos os projetos da conta. */
  readonly projectId: string | null;
  /** Membro (não dono) vê só as próprias. `null` vê todas. */
  readonly userId: string | null;
}

/** Ferramentas conectadas (autorizadas e não desconectadas), da mais nova para a mais antiga. */
export async function listAuthorizations(
  db: Db,
  tenantId: string,
  filters: ListFilters,
): Promise<McpAuthorization[]> {
  return db.withTenant(tenantId, async (tx) => {
    const params: unknown[] = [tenantId];
    const where = ['a.tenant_id = $1', 'a.authorized_at IS NOT NULL', 'a.revoked_at IS NULL'];
    if (filters.projectId !== null) {
      params.push(filters.projectId);
      where.push(`a.project_id = $${params.length}`);
    }
    if (filters.userId !== null) {
      params.push(filters.userId);
      where.push(`a.user_id = $${params.length}`);
    }
    params.push(AUTHORIZATION_LIST_LIMIT);
    const rows = await tx.query<Row>(
      `${SELECT}
        WHERE ${where.join(' AND ')}
        ORDER BY a.authorized_at DESC, a.id DESC
        LIMIT $${params.length}`,
      params,
    );
    return rows.map(toAuthorization);
  });
}

/**
 * Desconecta na hora: marca `revoked_at` e apaga os tokens e consentimentos emitidos com ela
 * (o refresh token para de valer; o access token, o MCP recusa pela linha). Idempotente.
 * `userId` não nulo: só a própria (membro); outra pessoa ou outra conta dá `404`.
 */
export async function revokeAuthorization(
  db: Db,
  tenantId: string,
  authorizationId: string,
  userId: string | null,
): Promise<McpAuthorization> {
  return db.withTenant(tenantId, async (tx) => {
    const current = await find(tx, tenantId, authorizationId, true);
    if (userId !== null && current.userId !== userId) throw notFound();
    if (!current.revokedAt) {
      await tx.query(
        `UPDATE mcp_authorizations SET revoked_at = now(), auth_session_id = NULL
          WHERE tenant_id = $1 AND id = $2`,
        [tenantId, current.id],
      );
    }
    // Tabelas do servidor OAuth (schema `auth`, sem tenant): o `reference_id` é o id desta linha,
    // que só existe dentro deste tenant.
    await tx.query('DELETE FROM auth.oauth_access_tokens WHERE reference_id = $1', [current.id]);
    await tx.query('DELETE FROM auth.oauth_refresh_tokens WHERE reference_id = $1', [current.id]);
    await tx.query('DELETE FROM auth.oauth_consents WHERE reference_id = $1', [current.id]);
    return find(tx, tenantId, current.id);
  });
}

async function find(
  tx: TenantTx,
  tenantId: string,
  authorizationId: string,
  forUpdate = false,
): Promise<McpAuthorization> {
  const [row] = isUuid(authorizationId)
    ? await tx.query<Row>(
        `${SELECT}
          WHERE a.tenant_id = $1 AND a.id = $2${forUpdate ? ' FOR UPDATE OF a' : ''}`,
        [tenantId, authorizationId],
      )
    : [];
  if (!row) throw notFound();
  return toAuthorization(row);
}

function notFound(): ApiError {
  return new ApiError('not_found', {
    detail: 'Ferramenta conectada não encontrada nesta conta.',
    hint: 'Confira o id (mcpa_...) na lista de Ferramentas de IA, em API keys.',
  });
}

function clientNameOf(raw: string | null): string | null {
  const name = raw?.trim().replace(/\s+/g, ' ') ?? '';
  return name ? name.slice(0, MAX_CLIENT_NAME_LENGTH) : null;
}

function toAuthorization(row: Row): McpAuthorization {
  return {
    id: String(row.id),
    projectId: String(row.project_id),
    projectName: row.project_name,
    userId: String(row.user_id),
    userEmail: row.user_email,
    mode: row.mode,
    clientId: row.client_id,
    clientName: row.client_name,
    createdAt: new Date(row.created_at),
    authorizedAt: row.authorized_at ? new Date(row.authorized_at) : null,
    lastUsedAt: row.last_used_at ? new Date(row.last_used_at) : null,
    revokedAt: row.revoked_at ? new Date(row.revoked_at) : null,
  };
}
