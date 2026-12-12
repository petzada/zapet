// Rotas públicas do link de conexão (`@zapet/contracts`, connect.ts). Sem cookie e sem sessão: o
// token no caminho é a credencial. Erros chegam em problem+json (D-21); a tela decide o texto
// pelo `code`, nunca mostra o `detail` cru.
import {
  CONNECT_PATH,
  type ConnectPageBody,
  type ConnectPairingBody,
  type ConnectPairingRequest,
  type ConnectQrBody,
} from '@zapet/contracts';

export type { ConnectPageBody, ConnectPairingBody, ConnectQrBody };

export interface ConnectApiOptions {
  /** Origem da API, sem barra no fim. */
  readonly baseUrl: string;
  readonly fetch?: typeof fetch;
}

/** Resposta de erro da API, ou falha de rede (`status` 0). */
export class ConnectRequestError extends Error {
  readonly status: number;
  readonly code: string | null;
  /** Segundos do `Retry-After` (429), ou `null`. */
  readonly retryAfter: number | null;

  constructor(status: number, code: string | null, retryAfter: number | null = null) {
    super(status === 0 ? 'Sem resposta da API.' : `A API respondeu ${status}.`);
    this.name = 'ConnectRequestError';
    this.status = status;
    this.code = code;
    this.retryAfter = retryAfter;
  }

  /** Problema do link (troca o cartão inteiro): vencido, cancelado ou inexistente. */
  get linkProblem(): 'expired' | 'revoked' | 'not_found' | null {
    if (this.code === 'connect_link_expired') return 'expired';
    if (this.code === 'connect_link_revoked') return 'revoked';
    if (this.status === 404) return 'not_found';
    return null;
  }
}

export interface ConnectApi {
  page(token: string): Promise<ConnectPageBody>;
  qr(token: string): Promise<ConnectQrBody>;
  pairingCode(token: string, phone: string): Promise<ConnectPairingBody>;
  /** Endereço do WebSocket de status ao vivo (`ws://` ou `wss://`). */
  liveUrl(token: string): string;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function retryAfterSeconds(header: string | null): number | null {
  if (header === null) return null;
  const seconds = Number(header);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.ceil(seconds);
  const date = Date.parse(header);
  return Number.isNaN(date) ? null : Math.max(0, Math.ceil((date - Date.now()) / 1000));
}

export function createConnectApi(options: ConnectApiOptions): ConnectApi {
  const base = options.baseUrl.replace(/\/+$/, '');
  const doFetch = options.fetch ?? globalThis.fetch.bind(globalThis);
  const path = (token: string, rest = '') =>
    `${base}${CONNECT_PATH}/${encodeURIComponent(token)}${rest}`;

  async function request<T>(url: string, init: RequestInit): Promise<T> {
    let response: Response;
    try {
      response = await doFetch(url, {
        ...init,
        credentials: 'omit',
        headers: { Accept: 'application/json', ...init.headers },
      });
    } catch {
      throw new ConnectRequestError(0, null);
    }
    let body: unknown = null;
    try {
      body = await response.json();
    } catch {
      body = null;
    }
    if (!response.ok) {
      const code = isObject(body) && typeof body.code === 'string' ? body.code : null;
      throw new ConnectRequestError(
        response.status,
        code,
        retryAfterSeconds(response.headers.get('Retry-After')),
      );
    }
    if (!isObject(body)) throw new ConnectRequestError(response.status, null);
    return body as T;
  }

  return {
    page: (token) => request<ConnectPageBody>(path(token), { method: 'GET' }),
    qr: (token) => request<ConnectQrBody>(path(token, '/qr'), { method: 'POST' }),
    pairingCode: (token, phone) => {
      const body: ConnectPairingRequest = { phone };
      return request<ConnectPairingBody>(path(token, '/pairing-code'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
    },
    liveUrl: (token) => path(token, '/live').replace(/^http/, 'ws'),
  };
}

/** Token do caminho (`/<token>`), ou `null` se a página foi aberta sem token. */
export function tokenFromPath(pathname: string): string | null {
  const token = pathname.replace(/^\/+|\/+$/g, '');
  return /^[A-Za-z0-9_-]{8,128}$/.test(token) ? token : null;
}
