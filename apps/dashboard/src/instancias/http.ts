// `InstanciasApi` de verdade: rotas de sessão do painel em `/dashboard/instances`, com o cookie
// de sessão (nunca uma API key: `/v1/instances` é da key do projeto e recusa navegador).
//
// ATENÇÃO: estas rotas ainda não existem na API. O cliente foi escrito contra o contrato da
// instância em `@zapet/contracts` (`Instance`, `InstanceList`, `InstanceUpdateRequest`), no
// mesmo desenho das outras rotas de painel (`/dashboard/keys`: `?project_id=` e `?mode=`):
//
// - `GET    /dashboard/instances?project_id=&mode=test` → `InstanceList`
// - `POST   /dashboard/instances`                       → `{ project_id, mode, name }` → `Instance`
// - `PATCH  /dashboard/instances/{id}`                  → `{ name }` → `Instance`
// - `DELETE /dashboard/instances/{id}`                  → `204`
// - `GET    /dashboard/instances/{id}/settings`         → `InstanceSettingsBody`
// - `PATCH  /dashboard/instances/{id}/settings`         → parte de `InstanceSettingsBody` → o todo
//
// Erros em problem+json (D-21): `hint` e `detail` chegam prontos para a tela.
import type { Instance, InstanceList, InstanceStatus } from '@zapet/contracts';
import { formatPhone } from '../inicio';
import type { InstanceSettings, InstanceSettingsPatch, InstanciasApi, TestInstance } from './api';

export const DASHBOARD_INSTANCES_PATH = '/dashboard/instances';
/** Maior página da lista (D-50). Cabe com folga: são até 5 instâncias de teste por projeto. */
export const LIST_PAGE_LIMIT = 100;

/** Configurações da instância como a API as manda (snake_case, D-17). Ainda sem contrato. */
export interface InstanceSettingsBody {
  readonly store_conversations: boolean;
  readonly mcp_send: boolean;
}

export interface InstanciasApiOptions {
  /** Origem da API, sem barra no fim. */
  readonly baseUrl: string;
  readonly fetch?: typeof fetch;
}

/** Resposta de erro da API (problem+json): `status`, `code` e o texto pronto para a tela. */
export class InstanciasRequestError extends Error {
  readonly status: number;
  readonly code: string | null;
  readonly detail: string | null;
  readonly hint: string | null;

  constructor(status: number, problem: Record<string, unknown> | null) {
    super(`A API de instâncias respondeu ${status}.`);
    this.name = 'InstanciasRequestError';
    this.status = status;
    this.code = typeof problem?.code === 'string' ? problem.code : null;
    this.detail = typeof problem?.detail === 'string' ? problem.detail : null;
    this.hint = typeof problem?.hint === 'string' ? problem.hint : null;
  }
}

const STATUSES: readonly InstanceStatus[] = ['created', 'connecting', 'connected', 'disconnected'];

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function isInstance(value: unknown): value is Instance {
  return (
    isObject(value) &&
    typeof value.id === 'string' &&
    typeof value.project_id === 'string' &&
    typeof value.name === 'string' &&
    typeof value.status === 'string' &&
    (value.connected_phone === null || typeof value.connected_phone === 'string') &&
    typeof value.created_at === 'string'
  );
}

function isInstanceList(value: unknown): value is InstanceList {
  return isObject(value) && Array.isArray(value.data) && value.data.every(isInstance);
}

function isSettings(value: unknown): value is InstanceSettingsBody {
  return (
    isObject(value) &&
    typeof value.store_conversations === 'boolean' &&
    typeof value.mcp_send === 'boolean'
  );
}

/** Instância da API → instância da tela (camelCase, telefone formatado). */
export function toInstance(body: Instance): TestInstance {
  return {
    id: body.id,
    projectId: body.project_id,
    name: body.name,
    phone: body.connected_phone === null ? null : formatPhone(body.connected_phone),
    // Estado que a tela ainda não conhece (D-48): tratado como "sem conexão".
    status: STATUSES.includes(body.status) ? body.status : 'disconnected',
    createdAt: body.created_at,
  };
}

export function toSettings(body: InstanceSettingsBody): InstanceSettings {
  return { storeConversations: body.store_conversations, mcpSend: body.mcp_send };
}

export function createInstanciasApi(options: InstanciasApiOptions): InstanciasApi {
  const baseUrl = options.baseUrl.replace(/\/+$/, '');
  const doFetch = options.fetch ?? ((input, init) => globalThis.fetch(input, init));

  async function call(
    method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
    path: string,
    body?: unknown,
  ): Promise<{ status: number; body: unknown }> {
    const response = await doFetch(`${baseUrl}${DASHBOARD_INSTANCES_PATH}${path}`, {
      method,
      credentials: 'include',
      headers: {
        Accept: 'application/json',
        ...(body !== undefined && { 'Content-Type': 'application/json' }),
      },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });
    const parsed: unknown = await response.json().catch(() => null);
    if (!response.ok) {
      throw new InstanciasRequestError(response.status, isObject(parsed) ? parsed : null);
    }
    return { status: response.status, body: parsed };
  }

  async function instance(
    method: 'POST' | 'PATCH',
    path: string,
    body: unknown,
  ): Promise<TestInstance> {
    const response = await call(method, path, body);
    if (!isInstance(response.body)) throw new InstanciasRequestError(response.status, null);
    return toInstance(response.body);
  }

  async function settings(
    method: 'GET' | 'PATCH',
    instanceId: string,
    body?: unknown,
  ): Promise<InstanceSettings> {
    const response = await call(method, `/${encodeURIComponent(instanceId)}/settings`, body);
    if (!isSettings(response.body)) throw new InstanciasRequestError(response.status, null);
    return toSettings(response.body);
  }

  return {
    async list(projectId) {
      const query = new URLSearchParams({
        project_id: projectId,
        mode: 'test',
        limit: String(LIST_PAGE_LIMIT),
      });
      const response = await call('GET', `?${query}`);
      if (!isInstanceList(response.body)) throw new InstanciasRequestError(response.status, null);
      return response.body.data.map(toInstance);
    },
    create: (projectId, name) =>
      instance('POST', '', { project_id: projectId, mode: 'test', name }),
    rename: (instanceId, name) => instance('PATCH', `/${encodeURIComponent(instanceId)}`, { name }),
    settings: (instanceId) => settings('GET', instanceId),
    saveSettings(instanceId, patch: InstanceSettingsPatch) {
      const body: Partial<InstanceSettingsBody> = {
        ...(patch.storeConversations !== undefined && {
          store_conversations: patch.storeConversations,
        }),
        ...(patch.mcpSend !== undefined && { mcp_send: patch.mcpSend }),
      };
      return settings('PATCH', instanceId, body);
    },
    async remove(instanceId) {
      await call('DELETE', `/${encodeURIComponent(instanceId)}`);
    },
  };
}
