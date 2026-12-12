// API keys do projeto (D-13, D-57, D-76, D-80): criar, listar com o prefixo visível e revogar.
// Tudo dentro da transação do tenant (`withTenant`), com o filtro por `tenant_id` em toda
// consulta e a RLS como segunda barreira (PLANO §1.2 regra 3, D-56, D-121).
//
// Ids: o store trabalha com uuids internos; a rota converte para `key_...` e `proj_...` (D-18).
// A key em claro só existe no retorno de `createApiKey` (uma única vez); o banco guarda o hash.
import { type Db, isUuid, type TenantTx } from '@zapet/db';
import { ApiError } from '../errors.js';
import { toPublicId } from '../ids.js';
import { projectForNewInstance, resolveProjectScope } from '../projects/store.js';
import { type ApiKeyMode, generateApiKey, isApiKeyMode } from './token.js';

/** Teto antiabuso de keys ativas por projeto, somando os dois modos (constante no código, D-110). */
export const MAX_ACTIVE_KEYS_PER_PROJECT = 20;
/** Tamanho máximo do nome da key. */
export const MAX_KEY_NAME_LENGTH = 100;
/** Key revogada continua na lista, em cinza, por 30 dias (tela de keys). */
export const REVOKED_VISIBLE_DAYS = 30;
/** Teto da lista do painel (todas as keys ativas de 100 projetos cabem com folga). */
export const MAX_LISTED_KEYS = 500;

export interface ApiKey {
  id: string;
  projectId: string;
  mode: ApiKeyMode;
  name: string | null;
  prefix: string;
  lastUsedAt: Date | null;
  revokedAt: Date | null;
  createdAt: Date;
}

export interface CreatedApiKey {
  apiKey: ApiKey;
  /** A key em claro. Vai só na resposta da criação; nunca para log, Sentry ou banco. */
  secret: string;
}

export interface CreateApiKeyInput {
  /** Id público `proj_...`. Ausente = projeto padrão da conta. */
  projectId?: unknown;
  mode: unknown;
  name?: unknown;
  /** Quem cria: o painel (padrão) ou o login do CLI (F5-02, coluna `api_keys.source`). */
  source?: ApiKeySource;
  /**
   * Membro da conta que criou a key (`public.users.id`, F7-02). Ao remover o membro do time, as
   * keys de origem `cli` dele são revogadas; as do painel ficam (são da integração da conta).
   */
  createdBy?: string;
}

/** Origem da key: o painel ou o `npx zapet login` (F5-02). */
export type ApiKeySource = 'dashboard' | 'cli';

export interface ListApiKeysFilter {
  /** `?project_id=`: id público, `all` ou ausente (seletor global, D-80). */
  projectId?: string | null;
  /** `?mode=`: `test`, `live` ou ausente (os dois). */
  mode?: string | null;
}

type ApiKeyRow = {
  id: string;
  project_id: string;
  mode: string;
  name: string | null;
  prefix: string;
  last_used_at: Date | string | null;
  revoked_at: Date | string | null;
  created_at: Date | string;
};

const SELECT_KEY = `
  SELECT id, project_id, mode, name, prefix, last_used_at, revoked_at, created_at
    FROM api_keys`;

/** Cria uma key. Devolve a key em claro junto: é a única vez que ela existe fora do cliente. */
export async function createApiKey(
  db: Db,
  tenantId: string,
  input: CreateApiKeyInput,
): Promise<CreatedApiKey> {
  const mode = requireMode(input.mode);
  const name = optionalName(input.name);
  const projectId = optionalProjectId(input.projectId);
  const generated = await generateApiKey(mode);

  return db.withTenant(tenantId, async (tx) => {
    // `FOR SHARE` no projeto: segura o projeto até o commit e serializa com a exclusão dele.
    const projectUuid = await projectForNewInstance(tx, tenantId, projectId);
    // Serializa criações no mesmo projeto, para o teto não correr entre duas requisições.
    await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
      `api_keys:${projectUuid}`,
    ]);
    const [count] = await tx.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM api_keys
        WHERE tenant_id = $1 AND project_id = $2 AND revoked_at IS NULL`,
      [tenantId, projectUuid],
    );
    if (Number(count?.n ?? 0) >= MAX_ACTIVE_KEYS_PER_PROJECT) {
      throw new ApiError('validation_failed', {
        detail: `O projeto já tem ${MAX_ACTIVE_KEYS_PER_PROJECT} keys ativas, o máximo permitido.`,
        hint: 'Revogue as keys sem uso deste projeto antes de criar outra.',
      });
    }
    const [row] = await tx.query<ApiKeyRow>(
      `INSERT INTO api_keys (tenant_id, project_id, mode, name, prefix, key_hash, source, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       RETURNING id, project_id, mode, name, prefix, last_used_at, revoked_at, created_at`,
      [
        tenantId,
        projectUuid,
        mode,
        name,
        generated.prefix,
        generated.hash,
        input.source ?? 'dashboard',
        input.createdBy ?? null,
      ],
    );
    if (!row) throw new Error('api_keys: INSERT sem retorno');
    return { apiKey: toApiKey(row), secret: generated.key };
  });
}

/**
 * Keys da conta no escopo do seletor (D-80): ativas e as revogadas nos últimos 30 dias, por
 * projeto, das mais novas para as mais antigas. Nunca devolve hash nem key em claro.
 */
export async function listApiKeys(
  db: Db,
  tenantId: string,
  filter: ListApiKeysFilter = {},
): Promise<ApiKey[]> {
  const mode = optionalModeFilter(filter.mode);
  return db.withTenant(tenantId, async (tx) => {
    const scope = await resolveProjectScope(tx, tenantId, filter.projectId);
    const projectId = scope.kind === 'project' ? scope.projectId : null;
    const rows = await tx.query<ApiKeyRow>(
      `${SELECT_KEY}
        WHERE tenant_id = $1
          AND ($2::uuid IS NULL OR project_id = $2::uuid)
          AND ($3::text IS NULL OR mode = $3::text)
          AND (revoked_at IS NULL OR revoked_at > now() - make_interval(days => $4::int))
        ORDER BY project_id, created_at DESC, id DESC
        LIMIT $5`,
      [tenantId, projectId, mode, REVOKED_VISIBLE_DAYS, MAX_LISTED_KEYS],
    );
    return rows.map(toApiKey);
  });
}

/** Uma key da conta. Id de outro tenant ou malformado dá `404 not_found`. */
export async function getApiKey(db: Db, tenantId: string, keyId: string): Promise<ApiKey> {
  return db.withTenant(tenantId, (tx) => findApiKey(tx, tenantId, keyId));
}

/**
 * Revoga na hora: a partir do commit, a key responde `401 invalid_api_key`. Idempotente: revogar
 * de novo devolve a key como está, com a data da primeira revogação.
 */
export async function revokeApiKey(db: Db, tenantId: string, keyId: string): Promise<ApiKey> {
  return db.withTenant(tenantId, async (tx) => {
    if (!isUuid(keyId)) throw keyNotFound(keyId);
    const [row] = await tx.query<ApiKeyRow>(
      `UPDATE api_keys SET revoked_at = coalesce(revoked_at, now())
        WHERE tenant_id = $1 AND id = $2
        RETURNING id, project_id, mode, name, prefix, last_used_at, revoked_at, created_at`,
      [tenantId, keyId],
    );
    if (!row) throw keyNotFound(keyId);
    return toApiKey(row);
  });
}

async function findApiKey(tx: TenantTx, tenantId: string, keyId: string): Promise<ApiKey> {
  if (!isUuid(keyId)) throw keyNotFound(keyId);
  const [row] = await tx.query<ApiKeyRow>(`${SELECT_KEY} WHERE tenant_id = $1 AND id = $2`, [
    tenantId,
    keyId,
  ]);
  if (!row) throw keyNotFound(keyId);
  return toApiKey(row);
}

function requireMode(raw: unknown): ApiKeyMode {
  if (!isApiKeyMode(raw)) {
    throw new ApiError('validation_failed', {
      detail: 'O modo da key precisa ser `test` ou `live`.',
      hint: 'Envie `mode: "test"` para o sandbox ou `mode: "live"` para produção.',
    });
  }
  return raw;
}

function optionalModeFilter(raw: string | null | undefined): ApiKeyMode | null {
  const value = raw?.trim();
  if (!value) return null;
  if (!isApiKeyMode(value)) {
    throw new ApiError('validation_failed', {
      detail: 'O filtro `mode` precisa ser `test` ou `live`.',
      hint: 'Omita `mode` para listar as keys dos dois modos.',
    });
  }
  return value;
}

function optionalProjectId(raw: unknown): string | null {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== 'string') {
    throw new ApiError('validation_failed', {
      detail: 'O `project_id` precisa ser o id de um projeto (`proj_...`).',
      hint: 'Omita `project_id` para criar a key no projeto padrão.',
    });
  }
  return raw;
}

/** Nome opcional, sem espaços nas pontas, até 100 caracteres. Vazio vira `null`. */
function optionalName(raw: unknown): string | null {
  if (raw === undefined || raw === null) return null;
  const name = typeof raw === 'string' ? raw.trim().replace(/\s+/g, ' ') : null;
  if (name === null || [...name].length > MAX_KEY_NAME_LENGTH) {
    throw new ApiError('validation_failed', {
      detail: `O nome da key precisa ser um texto de até ${MAX_KEY_NAME_LENGTH} caracteres.`,
      hint: 'Use um nome que diga onde a key mora, ex.: "Produção · Vercel".',
    });
  }
  return name || null;
}

function keyNotFound(keyId: string): ApiError {
  // O id volta no `detail` só no formato público e só se for válido: nada de eco de entrada.
  const shown = isUuid(keyId) ? ` ${toPublicId('key', keyId)}` : '';
  return new ApiError('not_found', {
    detail: `A key${shown} não existe nesta conta.`,
    hint: 'Confira o id na lista de API keys do painel.',
  });
}

function toDate(value: Date | string | null): Date | null {
  return value === null ? null : new Date(value);
}

function toApiKey(row: ApiKeyRow): ApiKey {
  return {
    id: String(row.id),
    projectId: String(row.project_id),
    mode: row.mode as ApiKeyMode,
    name: row.name,
    prefix: row.prefix,
    lastUsedAt: toDate(row.last_used_at),
    revokedAt: toDate(row.revoked_at),
    createdAt: new Date(row.created_at),
  };
}
