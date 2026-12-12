// Login do terminal (F5-02, D-94): o que a página "Autorizar o terminal" (`/cli`, quadro 06 de
// ferramentas.html) precisa da API. Rotas `/dashboard/cli-login/*`, contrato em
// `@zapet/contracts` (`cli.ts`), com o cookie de sessão do painel.
//
// A página nunca vê a key do CLI: ela só aprova ou recusa; quem busca a key é o próprio terminal.
import {
  type CliLoginApproveRequest,
  type CliLoginViewBody,
  DASHBOARD_CLI_LOGIN_PATH,
} from '@zapet/contracts';
import { FerramentasRequestError } from './http';

export type CliLoginStatus = CliLoginViewBody['status'];

/** O pedido de login visto do painel. */
export interface CliLoginView {
  readonly status: CliLoginStatus;
  /** `WDJB-MJHT`. */
  readonly userCode: string;
  readonly deviceName: string | null;
  readonly createdAt: string;
  readonly expiresAt: string;
  /** De onde veio o pedido, contra phishing do código. */
  readonly requestIp: string | null;
  readonly requestCountry: string | null;
  readonly requestCity: string | null;
  /** O navegador tem o mesmo IP do terminal. */
  readonly sameNetwork: boolean;
}

export interface CliLoginApi {
  view(code: string): Promise<CliLoginView>;
  /** Autoriza o modo teste do projeto (D-94; o quadro 06 só oferece teste). */
  approve(code: string, projectId: string): Promise<CliLoginView>;
  deny(code: string): Promise<CliLoginView>;
}

/** O que a pessoa digitou → `WDJB-MJHT`, ou `null` fora do formato (8 letras, sem vogal). */
export function normalizeCliCode(raw: string | null | undefined): string | null {
  const code = (raw ?? '').toUpperCase().replace(/[\s-]/g, '');
  return /^[BCDFGHJKLMNPQRSTVWXZ]{8}$/.test(code) ? `${code.slice(0, 4)}-${code.slice(4)}` : null;
}

const STATUSES: readonly CliLoginStatus[] = ['pending', 'approved', 'denied', 'expired'];
const textOrNull = (value: unknown): string | null => (typeof value === 'string' ? value : null);

export function toCliLoginView(body: unknown): CliLoginView | null {
  if (typeof body !== 'object' || body === null) return null;
  const b = body as Partial<Record<keyof CliLoginViewBody, unknown>>;
  if (
    !STATUSES.includes(b.status as CliLoginStatus) ||
    typeof b.user_code !== 'string' ||
    typeof b.created_at !== 'string' ||
    typeof b.expires_at !== 'string'
  ) {
    return null;
  }
  return {
    status: b.status as CliLoginStatus,
    userCode: b.user_code,
    deviceName: textOrNull(b.device_name),
    createdAt: b.created_at,
    expiresAt: b.expires_at,
    requestIp: textOrNull(b.request_ip),
    requestCountry: textOrNull(b.request_country),
    requestCity: textOrNull(b.request_city),
    sameNetwork: b.same_network === true,
  };
}

export function createCliLoginApi(options: {
  readonly baseUrl: string;
  readonly fetch?: typeof fetch;
}): CliLoginApi {
  const baseUrl = options.baseUrl.replace(/\/+$/, '');
  const doFetch = options.fetch ?? ((input, init) => globalThis.fetch(input, init));

  async function call(method: 'GET' | 'POST', path: string, body?: unknown): Promise<CliLoginView> {
    const response = await doFetch(`${baseUrl}${DASHBOARD_CLI_LOGIN_PATH}${path}`, {
      method,
      credentials: 'include',
      cache: 'no-store',
      headers: {
        Accept: 'application/json',
        ...(body !== undefined && { 'Content-Type': 'application/json' }),
      },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });
    const parsed: unknown = await response.json().catch(() => null);
    if (!response.ok) {
      throw new FerramentasRequestError(
        response.status,
        typeof parsed === 'object' && parsed !== null ? (parsed as Record<string, unknown>) : null,
      );
    }
    const view = toCliLoginView(parsed);
    if (!view) throw new FerramentasRequestError(response.status, null);
    return view;
  }

  const at = (code: string) => `/${encodeURIComponent(code)}`;
  return {
    view: (code) => call('GET', at(code)),
    approve: (code, projectId) => {
      const request: CliLoginApproveRequest = { project_id: projectId, mode: 'test' };
      return call('POST', `${at(code)}/approve`, request);
    },
    deny: (code) => call('POST', `${at(code)}/deny`),
  };
}
