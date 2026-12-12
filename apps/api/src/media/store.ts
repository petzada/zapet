// Linhas da mídia (`media`, migration 0015). Toda consulta filtra por `tenant_id` (e, na leitura
// pela key, por projeto e modo); a RLS é a segunda barreira (PLANO §1.2 regra 3).
import type { Media, MediaType } from '@zapet/contracts';
import type { Db, TenantTx } from '@zapet/db';
import { toPublicId } from '../ids.js';
import type { ApiKeyAuth } from '../keys/middleware.js';
import { DAY_MS, DEFAULT_RECEIVED_MEDIA_RETENTION_DAYS } from './limits.js';

export type MediaRow = {
  readonly id: string;
  readonly instance_id: string | null;
  readonly direction: 'upload' | 'received';
  readonly kind: MediaType;
  readonly r2_key: string;
  readonly mime_type: string | null;
  readonly size_bytes: string | number | null;
  readonly filename: string | null;
  readonly created_at: Date | string;
  readonly expires_at: Date | string;
};

const COLUMNS = `id, instance_id, direction, kind, r2_key, mime_type, size_bytes, filename,
  created_at, expires_at`;

/** Prefixo dos uploads no R2 (24 h). A mídia recebida fica em `inbound-media/` (ingress). */
export const UPLOAD_PREFIX = 'uploads/';

export interface UploadInput {
  readonly id: string;
  readonly kind: MediaType;
  readonly key: string;
  readonly mimeType: string;
  readonly sizeBytes: number;
  readonly filename: string | null;
  readonly expiresAt: Date;
}

/** Grava a linha de um upload já guardado no R2. */
export async function insertUpload(
  db: Db,
  auth: ApiKeyAuth,
  input: UploadInput,
): Promise<MediaRow> {
  const [row] = await db.withTenant(auth.tenantId, (tx) =>
    tx.query<MediaRow>(
      `INSERT INTO media (id, tenant_id, project_id, mode, direction, kind, r2_key, mime_type,
                          size_bytes, filename, expires_at)
       VALUES ($1, $2, $3, $4, 'upload', $5, $6, $7, $8, $9, $10)
       RETURNING ${COLUMNS}`,
      [
        input.id,
        auth.tenantId,
        auth.projectId,
        auth.mode,
        input.kind,
        input.key,
        input.mimeType,
        input.sizeBytes,
        input.filename,
        input.expiresAt.toISOString(),
      ],
    ),
  );
  if (!row) throw new Error('media: INSERT sem linha');
  return row;
}

/** Mídia do projeto e do modo da key, ainda no prazo. Outro tenant, projeto ou modo: `null`. */
export async function findMedia(db: Db, auth: ApiKeyAuth, id: string): Promise<MediaRow | null> {
  const [row] = await db.withTenant(auth.tenantId, (tx) =>
    tx.query<MediaRow>(
      `SELECT ${COLUMNS} FROM media
        WHERE tenant_id = $1 AND project_id = $2 AND mode = $3 AND id = $4
          AND expires_at > now()`,
      [auth.tenantId, auth.projectId, auth.mode, id],
    ),
  );
  return row ?? null;
}

export interface ReceivedMediaScope {
  readonly tenantId: string;
  readonly projectId: string;
  readonly instanceId: string;
  readonly mode: 'live' | 'test';
}

export interface ReceivedMediaInput {
  /** Chave no R2 que o ingress anunciou (`inbound-media/...`); a cópia pode ainda não existir. */
  readonly key: string;
  readonly kind: MediaType;
  readonly mimeType: string | null;
  readonly filename: string | null;
  /** Data da mensagem (ISO 8601): o prazo conta a partir dela. */
  readonly receivedAt: string;
  /**
   * Retenção em dias (D-140: 7, 30 ou 90). Sem ela, a da instância (`instances.retention_days`,
   * F8-02): a mídia segue a retenção do texto.
   */
  readonly retentionDays?: number;
  /** Conversa da mensagem (`chat_...`): apagar os dados do contato apaga a mídia (F3-08). */
  readonly chatId?: string | null;
  /** Em grupo, quem mandou (`chat_...`). */
  readonly senderChatId?: string | null;
}

/**
 * Registra a mídia de uma mensagem recebida e devolve o `med_...` público, ou `null` se ela já
 * nasceu fora do prazo. Idempotente: o id deriva da chave do R2, então reprocessar a mesma
 * entrega devolve o mesmo id (a fila é at-least-once). Roda dentro da transação do tenant.
 */
export async function registerReceivedMedia(
  tx: TenantTx,
  scope: ReceivedMediaScope,
  input: ReceivedMediaInput,
  now: Date = new Date(),
): Promise<string | null> {
  const days = input.retentionDays ?? (await instanceRetentionDays(tx, scope));
  const parsed = Date.parse(input.receivedAt);
  const createdAt = Number.isNaN(parsed) ? now.getTime() : Math.min(parsed, now.getTime());
  const expiresAt = createdAt + days * DAY_MS;
  if (expiresAt <= now.getTime()) return null;
  const id = await uuidFromSeed(`media:${input.key}`);
  await tx.query(
    `INSERT INTO media (id, tenant_id, project_id, mode, instance_id, direction, kind, r2_key,
                        mime_type, filename, created_at, expires_at, chat_id, sender_chat_id)
     VALUES ($1, $2, $3, $4, $5, 'received', $6, $7, $8, $9, $10, $11, $12, $13)
     ON CONFLICT (r2_key) DO NOTHING`,
    [
      id,
      scope.tenantId,
      scope.projectId,
      scope.mode,
      scope.instanceId,
      input.kind,
      input.key,
      input.mimeType?.slice(0, 255) ?? null,
      cleanFilename(input.filename),
      new Date(createdAt).toISOString(),
      new Date(expiresAt).toISOString(),
      input.chatId ?? null,
      input.senderChatId ?? null,
    ],
  );
  return toPublicId('med', id);
}

/**
 * Retenção da instância em dias (D-140, F8-02). Mudar o add-on do plano muda a da instância e,
 * por gatilho no banco (migration 0022), o `expires_at` da mídia recebida dela. Sem a instância,
 * a base (`DEFAULT_RECEIVED_MEDIA_RETENTION_DAYS`).
 */
async function instanceRetentionDays(
  tx: TenantTx,
  scope: { readonly tenantId: string; readonly instanceId: string },
): Promise<number> {
  const [row] = await tx.query<{ retention_days: number }>(
    'SELECT retention_days FROM instances WHERE tenant_id = $1 AND id = $2',
    [scope.tenantId, scope.instanceId],
  );
  const days = Number(row?.retention_days);
  return days === 7 || days === 30 || days === 90 ? days : DEFAULT_RECEIVED_MEDIA_RETENTION_DAYS;
}

/** Apaga as linhas já expurgadas do R2. Só as vencidas: uma renovada no meio fica. */
export async function deleteExpiredRows(
  db: Db,
  tenantId: string,
  ids: readonly string[],
): Promise<number> {
  if (ids.length === 0) return 0;
  const rows = await db.withTenant(tenantId, (tx) =>
    tx.query(
      `DELETE FROM media WHERE tenant_id = $1 AND id = ANY($2::uuid[]) AND expires_at <= now()
       RETURNING id`,
      [tenantId, ids],
    ),
  );
  return rows.length;
}

/** Mídia vencida na hora, à espera do objeto sair do R2 (`removeExpiredMedia`). */
export interface ExpiredMedia {
  readonly mediaId: string;
  readonly r2Key: string;
}

/**
 * Vence agora a mídia recebida de uma família de conversas da instância (LGPD, F3-08): a da
 * conversa, a que o contato mandou em grupo e a que as mensagens da Inbox citam por `media_id`.
 * Com `chatIds` nulo, toda a mídia recebida da instância. Roda dentro da transação do tenant,
 * antes de as mensagens saírem; a API já responde 404 para ela (`expires_at`).
 */
export async function expireReceivedMedia(
  tx: TenantTx,
  scope: { readonly tenantId: string; readonly instanceId: string },
  chatIds: readonly string[] | null,
): Promise<ExpiredMedia[]> {
  const rows = await tx.query<{ id: string; r2_key: string }>(
    `UPDATE media
        SET expires_at = greatest(now(), created_at + interval '1 millisecond')
      WHERE tenant_id = $1 AND instance_id = $2 AND direction = 'received'
        AND ($3::text[] IS NULL
             OR chat_id = ANY($3::text[])
             OR sender_chat_id = ANY($3::text[])
             OR id IN (
               SELECT app.uuid_from_public_id('med', m.content->(m.content->>'type')->>'media_id')
                 FROM inbox_messages m
                WHERE m.tenant_id = $1 AND m.instance_id = $2
                  AND (m.chat_id = ANY($3::text[]) OR m.sender_chat_id = ANY($3::text[]))
                  AND m.content IS NOT NULL))
      RETURNING id, r2_key`,
    [scope.tenantId, scope.instanceId, chatIds === null ? null : [...chatIds]],
  );
  return rows.map((row) => ({ mediaId: row.id, r2Key: row.r2_key }));
}

/** Corpo público (schema `Media`), com a URL assinada já pronta. */
export function mediaBody(
  row: MediaRow,
  signed: { url: string; expiresAt: number },
  sizeBytes: number | null,
): Media {
  return {
    id: toPublicId('med', row.id),
    type: row.kind,
    source: row.direction,
    ...(row.instance_id !== null && { instance_id: toPublicId('inst', row.instance_id) }),
    mime_type: row.mime_type,
    size_bytes: sizeBytes,
    filename: row.filename,
    url: signed.url,
    url_expires_at: new Date(signed.expiresAt).toISOString(),
    expires_at: iso(row.expires_at),
    created_at: iso(row.created_at),
  };
}

export function rowSize(row: MediaRow): number | null {
  return row.size_bytes === null ? null : Number(row.size_bytes);
}

export function expiresAtMs(row: MediaRow): number {
  return new Date(row.expires_at).getTime();
}

/** Nome do arquivo sem caminho, com até 255 caracteres; vazio vira `null`. */
export function cleanFilename(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') return null;
  const base = raw.split(/[\\/]/).pop()?.trim() ?? '';
  if (base === '') return null;
  return [...base].slice(0, 255).join('');
}

function iso(value: Date | string): string {
  return new Date(value).toISOString();
}

/** Uuid (formato v4, conteúdo do SHA-256) de uma semente: mesma semente, mesmo id. */
async function uuidFromSeed(seed: string): Promise<string> {
  const digest = new Uint8Array(
    await crypto.subtle.digest('SHA-256', new TextEncoder().encode(seed)),
  ).slice(0, 16);
  digest[6] = ((digest[6] ?? 0) & 0x0f) | 0x40;
  digest[8] = ((digest[8] ?? 0) & 0x3f) | 0x80;
  const hex = Array.from(digest, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
