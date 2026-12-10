// Rotas de API keys do painel (F2-03, D-57, D-80): contrato interno entre a API
// (`apps/api/src/keys/routes.ts`) e o painel (`apps/dashboard/src/keys`). Como as outras rotas
// `/dashboard/*`, não é API pública e não está na OpenAPI: quem chama é o painel, com o cookie de
// sessão do Better Auth (nunca outra key). Mora aqui pela regra 1 do PLANO §1.2.
//
// - `GET  /dashboard/keys?project_id=&mode=` → `ApiKeyListBody`.
// - `POST /dashboard/keys`                   → `CreateApiKeyRequest` → `ApiKeyCreatedBody` (201).
// - `GET  /dashboard/keys/{id}`              → `ApiKeyBody`.
// - `POST /dashboard/keys/{id}/revoke`       → `ApiKeyBody` (idempotente).
//
// Campos em inglês e snake_case (D-17), datas em ISO 8601 UTC. Erros em problem+json (D-21).
// Renomear, trocar (24 h) e os avisos da linha (IPs, origem, chamadas bloqueadas) ainda não
// existem na API; entram aqui quando a rota nascer.

/** Prefixo das rotas de keys do painel. */
export const DASHBOARD_KEYS_PATH = '/dashboard/keys';

export type ApiKeyMode = 'test' | 'live';

/** Uma key na lista: só o prefixo visível, nunca o hash nem a key inteira. */
export interface ApiKeyBody {
  /** Id público, `key_...`. */
  readonly id: string;
  /** Id público do projeto, `proj_...`. */
  readonly project_id: string;
  readonly mode: ApiKeyMode;
  readonly name: string | null;
  /** Começo visível da key, por exemplo `zp_live_7Kx2`. */
  readonly prefix: string;
  readonly status: 'active' | 'revoked';
  readonly last_used_at: string | null;
  readonly revoked_at: string | null;
  readonly created_at: string;
}

export interface ApiKeyListBody {
  readonly data: readonly ApiKeyBody[];
  readonly has_more: boolean;
}

/** Resposta de criar: a key inteira em `key`, a única vez que ela sai do Zapet. */
export interface ApiKeyCreatedBody extends ApiKeyBody {
  readonly key: string;
}

export interface CreateApiKeyRequest {
  readonly mode: ApiKeyMode;
  /** Sem ele, o projeto padrão da conta (D-80). */
  readonly project_id?: string;
  /** De 1 a 100 caracteres. */
  readonly name?: string;
}
