// `InstanciasApi` de verdade: rotas de sessão do painel em `/dashboard/instances` e
// `/dashboard/connect-links`, com o cookie de sessão (nunca uma API key: `/v1/instances` é da key
// do projeto e recusa navegador).
//
// O formato das rotas está em `@zapet/contracts` (`dashboard-instances.ts` e `connect.ts`).
// Erros em problem+json (D-21): `hint` e `detail` chegam prontos para a tela.
import {
  type ConnectLinkBody,
  type ConnectLinkCreatedBody,
  type ConnectLinkCreateRequest,
  DASHBOARD_CONNECT_LINKS_PATH,
  DASHBOARD_INSTANCES_PATH,
  type DashboardDeletedInstanceBody,
  type DashboardInstance,
  type DashboardInstanceCreateRequest,
  type DashboardInstancesSummaryBody,
  type InstanceSettingsBody,
  type InstanceSettingsUpdateRequest,
  type InstanceStatus,
  type InstanceUpdateRequest,
  isDashboardDeletedInstanceBody,
  isDashboardInstancesSummaryBody,
  isInstanceSettingsBody,
} from '@zapet/contracts';
import { formatPhone } from '../inicio';
import type {
  ConnectLink,
  ConnectView,
  DeletedInstance,
  InstanceSettings,
  InstanceSettingsPatch,
  InstanciasApi,
  PanelInstance,
  PlanSummary,
} from './api';

export { DASHBOARD_INSTANCES_PATH, type InstanceSettingsBody };
/** Maior página da lista (D-50). */
export const LIST_PAGE_LIMIT = 100;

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

function isInstance(value: unknown): value is DashboardInstance {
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

function isInstanceList(value: unknown): value is { data: DashboardInstance[] } {
  return isObject(value) && Array.isArray(value.data) && value.data.every(isInstance);
}

function isLink(value: unknown): value is ConnectLinkBody {
  return (
    isObject(value) &&
    typeof value.id === 'string' &&
    typeof value.status === 'string' &&
    typeof value.expires_at === 'string' &&
    typeof value.created_at === 'string'
  );
}

/** Instância da API → instância da tela (camelCase, telefone formatado). */
export function toInstance(body: DashboardInstance): PanelInstance {
  return {
    id: body.id,
    projectId: body.project_id,
    name: body.name,
    mode: body.mode === 'live' ? 'live' : 'test',
    phone: body.connected_phone === null ? null : formatPhone(body.connected_phone),
    // Estado que a tela ainda não conhece (D-48): tratado como "sem conexão".
    status: STATUSES.includes(body.status) ? body.status : 'disconnected',
    createdAt: body.created_at,
    downSince: typeof body.down_since === 'string' ? body.down_since : null,
  };
}

export function toSettings(body: InstanceSettingsBody): InstanceSettings {
  return { storeConversations: body.store_conversations, retentionDays: body.retention_days };
}

export function toSummary(body: DashboardInstancesSummaryBody): PlanSummary {
  return {
    tenantStatus: body.tenant_status,
    suspensionReason: body.suspension_reason ?? null,
    plan: body.plan && {
      id: body.plan.id,
      name: body.plan.name,
      included: body.plan.included,
      extras: body.plan.extras,
      extrasLimit: body.plan.extras_limit,
      retentionDays: body.plan.retention_days,
    },
    liveInstances: body.live_instances,
    next: body.next,
  };
}

function toDeleted(body: DashboardDeletedInstanceBody): DeletedInstance {
  return {
    id: body.id,
    projectId: body.project_id,
    name: body.name,
    phone: body.phone === null ? null : formatPhone(body.phone),
    deletedBy: body.deleted_by,
    deletedAt: body.deleted_at,
    purgeAt: body.purge_at,
    conversations: body.conversations,
  };
}

function toLink(body: ConnectLinkBody | ConnectLinkCreatedBody): ConnectLink {
  return {
    id: body.id,
    status: body.status,
    createdAt: body.created_at,
    expiresAt: body.expires_at,
    openedAt: body.opened_at,
    url: 'url' in body && typeof body.url === 'string' ? body.url : null,
  };
}

export function createInstanciasApi(options: InstanciasApiOptions): InstanciasApi {
  const baseUrl = options.baseUrl.replace(/\/+$/, '');
  const doFetch = options.fetch ?? ((input, init) => globalThis.fetch(input, init));

  async function call(
    method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
    path: string,
    body?: unknown,
    prefix: string = DASHBOARD_INSTANCES_PATH,
  ): Promise<{ status: number; body: unknown }> {
    const response = await doFetch(`${baseUrl}${prefix}${path}`, {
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

  const idPath = (instanceId: string, rest = ''): string =>
    `/${encodeURIComponent(instanceId)}${rest}`;

  async function instance(
    method: 'POST' | 'PATCH',
    path: string,
    body?: unknown,
  ): Promise<PanelInstance> {
    const response = await call(method, path, body);
    if (!isInstance(response.body)) throw new InstanciasRequestError(response.status, null);
    return toInstance(response.body);
  }

  async function connectView(method: 'GET' | 'POST', path: string): Promise<ConnectView> {
    const response = await call(method, path, method === 'POST' ? {} : undefined);
    const body = response.body;
    if (!isObject(body) || !isInstance(body.instance)) {
      throw new InstanciasRequestError(response.status, null);
    }
    return {
      instance: toInstance(body.instance),
      qrCode: typeof body.qr_code === 'string' ? body.qr_code : null,
    };
  }

  async function settings(
    method: 'GET' | 'PATCH',
    instanceId: string,
    body?: unknown,
  ): Promise<InstanceSettings> {
    const response = await call(method, idPath(instanceId, '/settings'), body);
    if (!isInstanceSettingsBody(response.body))
      throw new InstanciasRequestError(response.status, null);
    return toSettings(response.body);
  }

  return {
    async list(projectId, mode = 'test') {
      const query = new URLSearchParams({
        project_id: projectId,
        mode,
        limit: String(LIST_PAGE_LIMIT),
      });
      const response = await call('GET', `?${query}`);
      if (!isInstanceList(response.body)) throw new InstanciasRequestError(response.status, null);
      return response.body.data.map(toInstance);
    },
    create(projectId, name, mode = 'test') {
      const body: DashboardInstanceCreateRequest = { project_id: projectId, mode, name };
      return instance('POST', '', body);
    },
    rename(instanceId, name) {
      const body: InstanceUpdateRequest = { name };
      return instance('PATCH', idPath(instanceId), body);
    },
    settings: (instanceId) => settings('GET', instanceId),
    saveSettings(instanceId, patch: InstanceSettingsPatch) {
      const body: InstanceSettingsUpdateRequest = {
        ...(patch.storeConversations !== undefined && {
          store_conversations: patch.storeConversations,
        }),
      };
      return settings('PATCH', instanceId, body);
    },
    async remove(instanceId) {
      await call('DELETE', idPath(instanceId));
    },
    async summary() {
      const response = await call('GET', '/summary');
      if (!isDashboardInstancesSummaryBody(response.body))
        throw new InstanciasRequestError(response.status, null);
      return toSummary(response.body);
    },
    connect: (instanceId) => connectView('POST', idPath(instanceId, '/connect')),
    qr: (instanceId) => connectView('GET', idPath(instanceId, '/qr')),
    disconnect: (instanceId) => instance('POST', idPath(instanceId, '/disconnect')),
    async deleted() {
      const response = await call('GET', '/deleted');
      const body = response.body;
      if (
        !isObject(body) ||
        !Array.isArray(body.data) ||
        !body.data.every(isDashboardDeletedInstanceBody)
      ) {
        throw new InstanciasRequestError(response.status, null);
      }
      return (body.data as DashboardDeletedInstanceBody[]).map(toDeleted);
    },
    restore: (instanceId) => instance('POST', idPath(instanceId, '/restore')),
    async latestLink(instanceId) {
      const query = new URLSearchParams({ instance_id: instanceId });
      const response = await call('GET', `?${query}`, undefined, DASHBOARD_CONNECT_LINKS_PATH);
      const body = response.body;
      if (!isObject(body) || !Array.isArray(body.data) || !body.data.every(isLink)) {
        throw new InstanciasRequestError(response.status, null);
      }
      const [latest] = body.data as ConnectLinkBody[];
      return latest ? toLink(latest) : null;
    },
    async createLink(instanceId) {
      const body: ConnectLinkCreateRequest = { instance_id: instanceId };
      const response = await call('POST', '', body, DASHBOARD_CONNECT_LINKS_PATH);
      if (!isLink(response.body)) throw new InstanciasRequestError(response.status, null);
      return toLink(response.body);
    },
  };
}
