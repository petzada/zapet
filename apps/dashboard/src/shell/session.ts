// Sessão do painel: `GET /auth/me` e sair (apps/api/src/auth). O `fetch` é injetável:
// nos testes entra um falso, e nada chama produção.

export interface Me {
  readonly user: {
    readonly id: string;
    readonly email: string;
    readonly name: string;
    readonly email_verified: boolean;
  };
  /** `null` enquanto a conta não existe (falta o aceite dos termos). */
  readonly account: {
    readonly tenant_id: string;
    readonly user_id: string;
    readonly role: string;
    readonly tenant_status: string;
    readonly default_project_id: string | null;
  } | null;
  readonly terms: {
    readonly current_version: string;
    readonly accepted_version: string | null;
    readonly accepted_at: string | null;
    readonly needs_acceptance: boolean;
  };
}

export interface SessionApi {
  /** Quem está logado, ou `null` sem sessão (ausente ou expirada). */
  me(): Promise<Me | null>;
  signOut(): Promise<void>;
}

export interface SessionApiOptions {
  /** Origem da API, sem barra no fim. */
  readonly baseUrl: string;
  readonly fetch?: typeof fetch;
}

export class SessionRequestError extends Error {
  readonly status: number;

  constructor(status: number) {
    super(`A API de sessão respondeu ${status}.`);
    this.name = 'SessionRequestError';
    this.status = status;
  }
}

export function createSessionApi(options: SessionApiOptions): SessionApi {
  const baseUrl = options.baseUrl.replace(/\/+$/, '');
  const request = (path: string, init: RequestInit): Promise<Response> =>
    (options.fetch ?? globalThis.fetch)(`${baseUrl}${path}`, { credentials: 'include', ...init });

  return {
    async me() {
      const response = await request('/auth/me', { headers: { Accept: 'application/json' } });
      if (response.status === 401) return null;
      if (!response.ok) throw new SessionRequestError(response.status);
      return (await response.json()) as Me;
    },
    async signOut() {
      const response = await request('/auth/sign-out', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      });
      // Sem sessão já é o resultado que a pessoa queria.
      if (!response.ok && response.status !== 401) throw new SessionRequestError(response.status);
    },
  };
}
