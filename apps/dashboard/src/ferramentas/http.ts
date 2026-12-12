// `FerramentasApi` de verdade: as rotas `/dashboard/mcp/*` da API (F5-03), com o cookie de sessão
// do painel. A resposta vem em snake_case (`@zapet/contracts`, `dashboard-mcp.ts`); aqui vira o
// formato da tela. A leitura é defensiva: um corpo fora do contrato vira erro.
//
// Nada daqui guarda nada: a query do pedido OAuth vai como veio e a `redirect_url` (que leva o
// código para a ferramenta) só passa para quem chamou, sem cache nem log.
import {
  DASHBOARD_MCP_PATH,
  type McpAuthorizationBody,
  type McpAuthorizeInfoBody,
  type McpAuthorizeRequest,
} from '@zapet/contracts';
import type {
  AuthorizeInfo,
  AuthorizeProject,
  ConnectedTool,
  FerramentasApi,
  ToolMode,
} from './api';

export interface FerramentasApiOptions {
  /** Origem da API, sem barra no fim. */
  readonly baseUrl: string;
  readonly fetch?: typeof fetch;
}

/** Resposta de erro da API (problem+json): `status`, `code` e o texto pronto para a tela. */
export class FerramentasRequestError extends Error {
  readonly status: number;
  readonly code: string | null;
  readonly detail: string | null;
  readonly hint: string | null;

  constructor(status: number, problem: Record<string, unknown> | null) {
    super(`A API de ferramentas de IA respondeu ${status}.`);
    this.name = 'FerramentasRequestError';
    this.status = status;
    this.code = typeof problem?.code === 'string' ? problem.code : null;
    this.detail = typeof problem?.detail === 'string' ? problem.detail : null;
    this.hint = typeof problem?.hint === 'string' ? problem.hint : null;
  }

  /** Sem sessão (ou sessão sem conta): a página manda para a Entrada. */
  get signedOut(): boolean {
    return this.status === 401 || this.code === 'invalid_api_key';
  }
}

type Json = Record<string, unknown>;

const isObject = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const isMode = (value: unknown): value is ToolMode => value === 'test' || value === 'live';
const textOrNull = (value: unknown): string | null => (typeof value === 'string' ? value : null);

/** Corpo de uma autorização da API → ferramenta da tela. `null` fora do formato. */
export function toConnectedTool(body: unknown): ConnectedTool | null {
  if (!isObject(body)) return null;
  const b = body as Partial<Record<keyof McpAuthorizationBody, unknown>>;
  if (
    typeof b.id !== 'string' ||
    typeof b.project_id !== 'string' ||
    typeof b.client_id !== 'string' ||
    typeof b.user_email !== 'string' ||
    typeof b.authorized_at !== 'string' ||
    !isMode(b.mode)
  ) {
    return null;
  }
  const revokedAt = textOrNull(b.revoked_at);
  return {
    id: b.id,
    projectId: b.project_id,
    projectName: typeof b.project_name === 'string' ? b.project_name : '',
    mode: b.mode,
    clientName: textOrNull(b.client_name),
    clientId: b.client_id,
    userEmail: b.user_email,
    status: b.status === 'revoked' || revokedAt !== null ? 'revoked' : 'active',
    authorizedAt: b.authorized_at,
    lastUsedAt: textOrNull(b.last_used_at),
    revokedAt,
  };
}

function toAuthorizeInfo(body: unknown): AuthorizeInfo | null {
  if (!isObject(body)) return null;
  const b = body as Partial<Record<keyof McpAuthorizeInfoBody, unknown>>;
  if (typeof b.client_id !== 'string' || typeof b.user_email !== 'string') return null;
  if (!Array.isArray(b.projects)) return null;
  const projects = b.projects.flatMap((item): AuthorizeProject[] =>
    isObject(item) && typeof item.id === 'string' && typeof item.name === 'string'
      ? [{ id: item.id, name: item.name, isDefault: item.is_default === true }]
      : [],
  );
  return {
    clientId: b.client_id,
    clientName: textOrNull(b.client_name),
    userEmail: b.user_email,
    projects,
    defaultMode: isMode(b.default_mode) ? b.default_mode : 'test',
    accountStatus: b.account_status === 'suspended' ? 'suspended' : 'active',
  };
}

export function createFerramentasApi(options: FerramentasApiOptions): FerramentasApi {
  const baseUrl = options.baseUrl.replace(/\/+$/, '');
  const doFetch = options.fetch ?? ((input, init) => globalThis.fetch(input, init));

  async function call(method: 'GET' | 'POST', path: string, body?: unknown): Promise<unknown> {
    const response = await doFetch(`${baseUrl}${DASHBOARD_MCP_PATH}${path}`, {
      method,
      credentials: 'include',
      // A resposta de autorizar traz o endereço com o código da ferramenta: nada de cache.
      cache: 'no-store',
      headers: {
        Accept: 'application/json',
        ...(body !== undefined && { 'Content-Type': 'application/json' }),
      },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });
    const parsed: unknown = await response.json().catch(() => null);
    if (!response.ok) {
      throw new FerramentasRequestError(response.status, isObject(parsed) ? parsed : null);
    }
    return parsed;
  }

  return {
    async list(projectId) {
      const query = projectId ? `?${new URLSearchParams({ project_id: projectId })}` : '';
      const body = await call('GET', `/authorizations${query}`);
      if (!isObject(body) || !Array.isArray(body.data)) {
        throw new FerramentasRequestError(200, null);
      }
      return body.data.flatMap((item) => toConnectedTool(item) ?? []);
    },
    async revoke(id) {
      const body = await call('POST', `/authorizations/${encodeURIComponent(id)}/revoke`);
      const tool = toConnectedTool(body);
      if (!tool) throw new FerramentasRequestError(200, null);
      return tool;
    },
    async authorizeInfo(oauthQuery) {
      const body = await call('GET', `/authorize?${oauthQuery.replace(/^\?/, '')}`);
      const info = toAuthorizeInfo(body);
      if (!info) throw new FerramentasRequestError(200, null);
      return info;
    },
    async authorize(choice) {
      const request: McpAuthorizeRequest = choice.accept
        ? {
            oauth_query: choice.oauthQuery,
            accept: true,
            project_id: choice.projectId,
            mode: choice.mode,
          }
        : { oauth_query: choice.oauthQuery, accept: false };
      const body = await call('POST', '/authorize', request);
      if (!isObject(body) || typeof body.redirect_url !== 'string') {
        throw new FerramentasRequestError(200, null);
      }
      return {
        redirectUrl: body.redirect_url,
        authorizationId: textOrNull(body.authorization_id),
      };
    },
  };
}
