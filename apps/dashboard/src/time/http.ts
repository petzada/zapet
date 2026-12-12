// `TimeApi` de verdade: as rotas `/dashboard/team`, `/dashboard/team-invites` e `/dashboard/brand`
// da API (F7-02), com o cookie de sessão do painel. Erro vira `TimeRequestError` com o texto do
// problem+json pronto para a tela.
import {
  type BrandBody,
  type BrandSubdomainCheckBody,
  DASHBOARD_BRAND_PATH,
  DASHBOARD_TEAM_INVITES_PATH,
  DASHBOARD_TEAM_PATH,
  type TeamBody,
  type TeamInvite,
  type TeamInviteCreatedBody,
  type TeamInvitePreviewBody,
  type TeamMember,
} from '@zapet/contracts';
import type { TeamInviteLinkApi, TimeApi } from './api';

export interface TimeApiOptions {
  /** Origem da API, sem barra no fim. */
  readonly baseUrl: string;
  readonly fetch?: typeof fetch;
}

export class TimeRequestError extends Error {
  readonly status: number;
  readonly code: string | null;
  readonly detail: string | null;
  readonly hint: string | null;

  constructor(status: number, problem: Record<string, unknown> | null) {
    super(`A API respondeu ${status}.`);
    this.name = 'TimeRequestError';
    this.status = status;
    this.code = typeof problem?.code === 'string' ? problem.code : null;
    this.detail = typeof problem?.detail === 'string' ? problem.detail : null;
    this.hint = typeof problem?.hint === 'string' ? problem.hint : null;
  }
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function client(options: TimeApiOptions) {
  const baseUrl = options.baseUrl.replace(/\/+$/, '');
  const doFetch = options.fetch ?? ((input, init) => globalThis.fetch(input, init));
  return {
    baseUrl,
    async call<T>(
      method: string,
      path: string,
      body?: unknown,
      raw?: { bytes: Blob; type: string },
    ): Promise<T> {
      const response = await doFetch(`${baseUrl}${path}`, {
        method,
        credentials: 'include',
        cache: 'no-store',
        headers: {
          Accept: 'application/json',
          ...(body !== undefined && { 'Content-Type': 'application/json' }),
          ...(raw && { 'Content-Type': raw.type }),
        },
        ...(body !== undefined && { body: JSON.stringify(body) }),
        ...(raw && { body: raw.bytes }),
      });
      if (response.status === 204) return undefined as T;
      const parsed: unknown = await response.json().catch(() => null);
      if (!response.ok) {
        throw new TimeRequestError(response.status, isObject(parsed) ? parsed : null);
      }
      if (!isObject(parsed)) throw new TimeRequestError(response.status, null);
      return parsed as T;
    },
  };
}

export function createTimeApi(options: TimeApiOptions): TimeApi {
  const { baseUrl, call } = client(options);
  const id = (value: string) => encodeURIComponent(value);
  return {
    team: () => call<TeamBody>('GET', DASHBOARD_TEAM_PATH),
    invite: (email, role) =>
      call<TeamInviteCreatedBody>('POST', `${DASHBOARD_TEAM_PATH}/invites`, { email, role }),
    revokeInvite: (inviteId) =>
      call<TeamInvite>('POST', `${DASHBOARD_TEAM_PATH}/invites/${id(inviteId)}/revoke`),
    updateRole: (memberId, role) =>
      call<TeamMember>('PATCH', `${DASHBOARD_TEAM_PATH}/members/${id(memberId)}`, { role }),
    remove: (memberId) => call<void>('DELETE', `${DASHBOARD_TEAM_PATH}/members/${id(memberId)}`),
    brand: () => call<BrandBody>('GET', DASHBOARD_BRAND_PATH),
    updateBrand: (update) => call<BrandBody>('PATCH', DASHBOARD_BRAND_PATH, update),
    uploadLogo: (file, type) =>
      call<BrandBody>('PUT', `${DASHBOARD_BRAND_PATH}/logo`, undefined, { bytes: file, type }),
    removeLogo: () => call<BrandBody>('DELETE', `${DASHBOARD_BRAND_PATH}/logo`),
    logoUrl: (brand) =>
      brand.logo
        ? `${baseUrl}${DASHBOARD_BRAND_PATH}/logo?v=${encodeURIComponent(brand.logo.updated_at)}`
        : null,
    checkSubdomain: (slug) =>
      call<BrandSubdomainCheckBody>(
        'GET',
        `${DASHBOARD_BRAND_PATH}/subdomain/check?slug=${encodeURIComponent(slug)}`,
      ),
    setSubdomain: (slug) => call<BrandBody>('PUT', `${DASHBOARD_BRAND_PATH}/subdomain`, { slug }),
    removeSubdomain: () => call<BrandBody>('DELETE', `${DASHBOARD_BRAND_PATH}/subdomain`),
  };
}

export function createTeamInviteLinkApi(options: TimeApiOptions): TeamInviteLinkApi {
  const { call } = client(options);
  return {
    async preview(token) {
      try {
        return await call<TeamInvitePreviewBody>(
          'GET',
          `${DASHBOARD_TEAM_INVITES_PATH}/${encodeURIComponent(token)}`,
        );
      } catch (error) {
        if (error instanceof TimeRequestError && error.status === 404) return null;
        throw error;
      }
    },
    async accept(token, termsVersion) {
      await call('POST', `${DASHBOARD_TEAM_INVITES_PATH}/accept`, {
        token,
        terms_accepted: true,
        terms_version: termsVersion,
      });
    },
  };
}
