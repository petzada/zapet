// Links de conexão (F3-05, D-14, D-107, D-128), migration 0013. Tudo dentro da transação do
// tenant (`withTenant`), com filtro por `tenant_id` em toda consulta e a RLS como segunda barreira
// (PLANO §1.2 regra 3).
//
// - O token em claro existe só na resposta da criação; o banco guarda o SHA-256 (como as keys).
// - Vale 24 h e uma conexão. Gerar outro link para a mesma instância cancela os anteriores que
//   ainda valiam. Cancelar é idempotente; link já usado ou vencido não muda.
// - A página pública chega só com o token: `app.resolve_connect_link` devolve o tenant, e o resto é
//   lido na transação dele.
import { CONNECT_LINK_TTL_SECONDS, type ConnectLinkStatus } from '@zapet/contracts';
import { type Db, isUuid, type TenantTx } from '@zapet/db';
import { ApiError } from '../errors.js';
import { fromPublicId } from '../ids.js';
import { hashApiKey, randomBase62 } from '../keys/token.js';

/** Caracteres do token, em base62: ~190 bits, como o segredo das API keys. */
export const CONNECT_TOKEN_LENGTH = 32;
const TOKEN_RE = /^[0-9A-Za-z]{32}$/;
/** Mesmo limite do `CHECK` de `connect_links.inviter_name`. */
export const MAX_INVITER_NAME_LENGTH = 100;
/** Links devolvidos na lista do painel (os mais novos). */
export const CONNECT_LINK_LIST_LIMIT = 20;

export interface ConnectLink {
  id: string;
  instanceId: string;
  projectId: string;
  inviterName: string | null;
  expiresAt: Date;
  openedAt: Date | null;
  connectedAt: Date | null;
  revokedAt: Date | null;
  createdAt: Date;
}

type LinkRow = {
  id: string;
  instance_id: string;
  project_id: string;
  inviter_name: string | null;
  expires_at: Date | string;
  opened_at: Date | string | null;
  connected_at: Date | string | null;
  revoked_at: Date | string | null;
  created_at: Date | string;
};

const LINK_COLUMNS = `l.id, l.instance_id, i.project_id, l.inviter_name, l.expires_at, l.opened_at,
  l.connected_at, l.revoked_at, l.created_at`;

/** Situação do link agora. Usado vence cancelado: o link usado nunca é cancelado depois. */
export function linkStatus(link: ConnectLink, now: Date = new Date()): ConnectLinkStatus {
  if (link.connectedAt) return 'connected';
  if (link.revokedAt) return 'revoked';
  if (link.expiresAt.getTime() <= now.getTime()) return 'expired';
  return 'pending';
}

/** Token novo e o hash que vai para o banco. */
export async function generateConnectToken(): Promise<{ token: string; hash: string }> {
  const token = randomBase62(CONNECT_TOKEN_LENGTH);
  return { token, hash: await hashConnectToken(token) };
}

/** SHA-256 (hex) do token. Mesmo formato do hash das API keys. */
export function hashConnectToken(token: string): Promise<string> {
  return hashApiKey(token);
}

/** O texto tem o formato de um token? Fora dele, a rota responde `404` sem abrir o banco. */
export function isConnectToken(raw: string): boolean {
  return TOKEN_RE.test(raw);
}

export interface CreateConnectLinkInput {
  readonly instanceId: unknown;
  readonly projectId?: unknown;
  readonly inviterName?: unknown;
}

export interface CreatedConnectLink {
  readonly link: ConnectLink;
  /** Token em claro: mostre uma vez e descarte. */
  readonly token: string;
  /** Links que valiam e foram cancelados por este (a página aberta deles recebe `revoked`). */
  readonly revokedIds: readonly string[];
}

/**
 * Cria o link de uma instância da conta. Instância já conectada não ganha link (a página nunca
 * mostra QR por cima de uma conexão aberta, `conexao.html`).
 */
export async function createConnectLink(
  db: Db,
  tenantId: string,
  input: CreateConnectLinkInput,
): Promise<CreatedConnectLink> {
  const instanceId = instanceIdOf(input.instanceId);
  const projectId =
    input.projectId === undefined || input.projectId === null ? null : projectIdOf(input.projectId);
  const inviterName = readInviterName(input.inviterName);
  const { token, hash } = await generateConnectToken();
  return db.withTenant(tenantId, async (tx) => {
    // Trava a instância: dois "gerar link" juntos deixam um só link valendo.
    const [instance] = await tx.query<{ project_id: string; status: string }>(
      'SELECT project_id, status FROM instances WHERE tenant_id = $1 AND id = $2 FOR UPDATE',
      [tenantId, instanceId],
    );
    if (!instance || (projectId !== null && String(instance.project_id) !== projectId)) {
      throw instanceNotFound();
    }
    if (instance.status === 'connected') {
      throw new ApiError('validation_failed', {
        detail: 'Esta instância já está conectada a um WhatsApp.',
        hint: 'Para conectar outro número, desconecte a instância antes e gere o link de novo.',
      });
    }
    const revoked = await tx.query<{ id: string }>(
      `UPDATE connect_links SET revoked_at = now()
        WHERE tenant_id = $1 AND instance_id = $2
          AND revoked_at IS NULL AND connected_at IS NULL AND expires_at > now()
        RETURNING id`,
      [tenantId, instanceId],
    );
    const [row] = await tx.query<{ id: string }>(
      `INSERT INTO connect_links (tenant_id, instance_id, token_hash, inviter_name, expires_at)
       VALUES ($1, $2, $3, $4, now() + make_interval(secs => $5))
       RETURNING id`,
      [tenantId, instanceId, hash, inviterName, CONNECT_LINK_TTL_SECONDS],
    );
    if (!row) throw new Error('connect_links: INSERT sem retorno');
    return {
      link: await findLink(tx, tenantId, String(row.id)),
      token,
      revokedIds: revoked.map((r) => String(r.id)),
    };
  });
}

/** Links de uma instância da conta, do mais novo para o mais antigo. */
export async function listConnectLinks(
  db: Db,
  tenantId: string,
  rawInstanceId: unknown,
): Promise<ConnectLink[]> {
  const instanceId = instanceIdOf(rawInstanceId);
  return db.withTenant(tenantId, async (tx) => {
    const [instance] = await tx.query('SELECT id FROM instances WHERE tenant_id = $1 AND id = $2', [
      tenantId,
      instanceId,
    ]);
    if (!instance) throw instanceNotFound();
    const rows = await tx.query<LinkRow>(
      `SELECT ${LINK_COLUMNS} FROM connect_links l
         JOIN instances i ON i.tenant_id = l.tenant_id AND i.id = l.instance_id
        WHERE l.tenant_id = $1 AND l.instance_id = $2
        ORDER BY l.created_at DESC, l.id DESC
        LIMIT $3`,
      [tenantId, instanceId, CONNECT_LINK_LIST_LIMIT],
    );
    return rows.map(toLink);
  });
}

/** Um link da conta (`linkId` é o uuid interno; malformado responde `404`). */
export async function getConnectLink(
  db: Db,
  tenantId: string,
  linkId: string,
): Promise<ConnectLink> {
  return db.withTenant(tenantId, (tx) => findLink(tx, tenantId, linkId));
}

/**
 * Cancela o link. Idempotente. Link já usado ou vencido fica como está. `revoked` diz se este
 * pedido cancelou agora (aí a página aberta recebe o aviso).
 */
export async function revokeConnectLink(
  db: Db,
  tenantId: string,
  linkId: string,
): Promise<{ link: ConnectLink; revoked: boolean }> {
  return db.withTenant(tenantId, async (tx) => {
    await findLink(tx, tenantId, linkId);
    const changed = await tx.query(
      `UPDATE connect_links SET revoked_at = now()
        WHERE tenant_id = $1 AND id = $2
          AND revoked_at IS NULL AND connected_at IS NULL AND expires_at > now()
        RETURNING id`,
      [tenantId, linkId],
    );
    return { link: await findLink(tx, tenantId, linkId), revoked: changed.length > 0 };
  });
}

// ---- Página pública ----

/** Link aberto pela página, com o que ela mostra da instância. */
export interface PublicLink {
  readonly tenantId: string;
  readonly tenantStatus: 'active' | 'suspended';
  readonly link: ConnectLink;
  readonly instanceName: string;
  readonly mode: 'test' | 'live';
}

/** Link pelo token. Token que não existe: `404 not_found`, igual a um token malformado. */
export async function findPublicLink(db: Db, token: string): Promise<PublicLink> {
  if (!isConnectToken(token)) throw linkNotFound();
  const resolved = await db.resolveConnectLink(await hashConnectToken(token));
  if (!resolved) throw linkNotFound();
  return db.withTenant(resolved.tenantId, async (tx) => {
    const [row] = await tx.query<LinkRow & { instance_name: string; mode: 'test' | 'live' }>(
      `SELECT ${LINK_COLUMNS}, i.name AS instance_name, i.mode
         FROM connect_links l
         JOIN instances i ON i.tenant_id = l.tenant_id AND i.id = l.instance_id
        WHERE l.tenant_id = $1 AND l.id = $2`,
      [resolved.tenantId, resolved.linkId],
    );
    if (!row) throw linkNotFound();
    return {
      tenantId: resolved.tenantId,
      tenantStatus: resolved.tenantStatus,
      link: toLink(row),
      instanceName: row.instance_name,
      mode: row.mode,
    };
  });
}

/** Primeira abertura da página (o painel mostra "Aberto às 14h02"). */
export async function markOpened(db: Db, tenantId: string, linkId: string): Promise<void> {
  await db.withTenant(tenantId, (tx) =>
    tx.query(
      'UPDATE connect_links SET opened_at = now() WHERE tenant_id = $1 AND id = $2 AND opened_at IS NULL',
      [tenantId, linkId],
    ),
  );
}

/**
 * O WhatsApp conectou: os links que ainda valiam para a instância viram usados (uma conexão por
 * link). Devolve os ids que mudaram agora, para avisar as páginas abertas.
 */
export async function markInstanceConnected(
  tx: TenantTx,
  tenantId: string,
  instanceId: string,
): Promise<string[]> {
  const rows = await tx.query<{ id: string }>(
    `UPDATE connect_links SET connected_at = now()
      WHERE tenant_id = $1 AND instance_id = $2
        AND connected_at IS NULL AND revoked_at IS NULL AND expires_at > now()
      RETURNING id`,
    [tenantId, instanceId],
  );
  return rows.map((r) => String(r.id));
}

// ---- Erros e leitura ----

/** O link (de qualquer jeito) não vale mais: `410` com o `code` do motivo. */
export function linkExpired(used = false): ApiError {
  return new ApiError('connect_link_expired', {
    detail: used ? 'Este link de conexão já foi usado.' : 'Este link de conexão expirou.',
    hint: 'Peça um link novo para quem te enviou este.',
  });
}

export function linkRevoked(): ApiError {
  return new ApiError('connect_link_revoked', {
    detail: 'Este link de conexão foi cancelado.',
    hint: 'Peça um link novo para quem te enviou este.',
  });
}

export function linkNotFound(): ApiError {
  return new ApiError('not_found', {
    detail: 'Link de conexão não encontrado.',
    hint: 'Confira se o link veio inteiro na mensagem. Se continuar, peça um novo para quem te enviou.',
  });
}

function instanceNotFound(): ApiError {
  return new ApiError('not_found', {
    detail: 'Instância não encontrada.',
    hint: 'Use o id `inst_...` de uma instância da sua conta.',
  });
}

async function findLink(tx: TenantTx, tenantId: string, linkId: string): Promise<ConnectLink> {
  if (!isUuid(linkId)) throw notFoundLink();
  const [row] = await tx.query<LinkRow>(
    `SELECT ${LINK_COLUMNS} FROM connect_links l
       JOIN instances i ON i.tenant_id = l.tenant_id AND i.id = l.instance_id
      WHERE l.tenant_id = $1 AND l.id = $2`,
    [tenantId, linkId],
  );
  if (!row) throw notFoundLink();
  return toLink(row);
}

function notFoundLink(): ApiError {
  return new ApiError('not_found', {
    detail: 'Link de conexão não encontrado.',
    hint: 'Use o id `clink_...` de um link da sua conta.',
  });
}

function instanceIdOf(raw: unknown): string {
  const id = typeof raw === 'string' ? fromPublicId('inst', raw.trim()) : null;
  if (!id) {
    if (raw === undefined || raw === null || raw === '') {
      throw new ApiError('validation_failed', {
        detail: 'O campo `instance_id` é obrigatório.',
        hint: 'Envie o id `inst_...` da instância que vai ser conectada.',
      });
    }
    throw instanceNotFound();
  }
  return id;
}

function projectIdOf(raw: unknown): string {
  const id = typeof raw === 'string' ? fromPublicId('proj', raw.trim()) : null;
  if (!id) throw instanceNotFound();
  return id;
}

function readInviterName(raw: unknown): string | null {
  if (raw === undefined || raw === null) return null;
  const name = typeof raw === 'string' ? raw.trim().replace(/\s+/g, ' ') : '';
  if (!name || [...name].length > MAX_INVITER_NAME_LENGTH) {
    throw new ApiError('validation_failed', {
      detail: `\`inviter_name\` precisa ter de 1 a ${MAX_INVITER_NAME_LENGTH} caracteres.`,
      hint: 'Envie o nome que a página mostra em "<nome> pediu para conectar", ou omita o campo.',
    });
  }
  return name;
}

function toLink(row: LinkRow): ConnectLink {
  return {
    id: String(row.id),
    instanceId: String(row.instance_id),
    projectId: String(row.project_id),
    inviterName: row.inviter_name,
    expiresAt: new Date(row.expires_at),
    openedAt: row.opened_at === null ? null : new Date(row.opened_at),
    connectedAt: row.connected_at === null ? null : new Date(row.connected_at),
    revokedAt: row.revoked_at === null ? null : new Date(row.revoked_at),
    createdAt: new Date(row.created_at),
  };
}
