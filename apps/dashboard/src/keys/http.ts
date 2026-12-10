// `KeysApi` de verdade: as rotas `/dashboard/keys` da API (F2-03), com o cookie de sessão do
// painel. A resposta vem em snake_case (`ApiKeyBody` de `@zapet/contracts`); aqui vira o
// `ApiKeyItem` da tela. A leitura continua defensiva: um corpo fora do contrato vira erro.
//
// A API ainda não tem rota para renomear nem para trocar a key: este cliente não oferece
// `rename` nem `rotate`, e o menu da linha mostra só o que existe.
import {
  type ApiKeyBody,
  type CreateApiKeyRequest,
  DASHBOARD_KEYS_PATH as KEYS_PATH,
} from '@zapet/contracts';
import type { ApiKeyItem, CreatedKey, KeyMode, KeysApi } from './api';

export interface KeysApiOptions {
  /** Origem da API, sem barra no fim. */
  readonly baseUrl: string;
  readonly fetch?: typeof fetch;
}

/** Resposta de erro da API (problem+json): `status`, `code` e o texto pronto para a tela. */
export class KeysRequestError extends Error {
  readonly status: number;
  readonly code: string | null;
  readonly detail: string | null;
  readonly hint: string | null;

  constructor(status: number, problem: Record<string, unknown> | null) {
    super(`A API de keys respondeu ${status}.`);
    this.name = 'KeysRequestError';
    this.status = status;
    this.code = typeof problem?.code === 'string' ? problem.code : null;
    this.detail = typeof problem?.detail === 'string' ? problem.detail : null;
    this.hint = typeof problem?.hint === 'string' ? problem.hint : null;
  }
}

type Json = Record<string, unknown>;

const isObject = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const isMode = (value: unknown): value is KeyMode => value === 'test' || value === 'live';
const textOrNull = (value: unknown): string | null => (typeof value === 'string' ? value : null);

/** Corpo de uma key da API → key da tela. `null` se o corpo não tem o formato esperado. */
export function toApiKeyItem(body: unknown): ApiKeyItem | null {
  if (!isObject(body)) return null;
  const { id, project_id, mode, prefix, created_at } = body as Partial<
    Record<keyof ApiKeyBody, unknown>
  >;
  if (
    typeof id !== 'string' ||
    typeof project_id !== 'string' ||
    !isMode(mode) ||
    typeof prefix !== 'string' ||
    typeof created_at !== 'string'
  ) {
    return null;
  }
  const revokedAt = textOrNull(body.revoked_at);
  return {
    id,
    projectId: project_id,
    mode,
    name: textOrNull(body.name),
    prefix,
    status: body.status === 'revoked' || revokedAt !== null ? 'revoked' : 'active',
    createdAt: created_at,
    lastUsedAt: textOrNull(body.last_used_at),
    revokedAt,
  };
}

export function createKeysApi(options: KeysApiOptions): KeysApi {
  const baseUrl = options.baseUrl.replace(/\/+$/, '');
  const doFetch = options.fetch ?? ((input, init) => globalThis.fetch(input, init));

  async function call(method: 'GET' | 'POST', path: string, body?: unknown): Promise<unknown> {
    const response = await doFetch(`${baseUrl}${KEYS_PATH}${path}`, {
      method,
      credentials: 'include',
      // A resposta de criar traz a key inteira: nada de cache.
      cache: 'no-store',
      headers: {
        Accept: 'application/json',
        ...(body !== undefined && { 'Content-Type': 'application/json' }),
      },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });
    const parsed: unknown = await response.json().catch(() => null);
    if (!response.ok) throw new KeysRequestError(response.status, isObject(parsed) ? parsed : null);
    return parsed;
  }

  function one(status: number, body: unknown): ApiKeyItem {
    const key = toApiKeyItem(body);
    if (!key) throw new KeysRequestError(status, null);
    return key;
  }

  return {
    async list({ projectId, mode }) {
      const query = new URLSearchParams({ project_id: projectId, mode });
      const body = await call('GET', `?${query.toString()}`);
      if (!isObject(body) || !Array.isArray(body.data)) throw new KeysRequestError(200, null);
      return body.data.flatMap((item) => toApiKeyItem(item) ?? []);
    },
    async create({ projectId, mode, name }): Promise<CreatedKey> {
      const request: CreateApiKeyRequest = { project_id: projectId, mode, name };
      const body = await call('POST', '', request);
      const secret = isObject(body) ? body.key : undefined;
      if (typeof secret !== 'string' || secret === '') throw new KeysRequestError(201, null);
      return { key: one(201, body), secret };
    },
    async revoke(id) {
      return one(200, await call('POST', `/${encodeURIComponent(id)}/revoke`));
    },
  };
}
