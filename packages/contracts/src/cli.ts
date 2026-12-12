// CLI do Zapet (F5-02, D-27, D-94): login por código de confirmação e túnel `zapet listen`.
// Contrato interno entre a API (`apps/api/src/cli-auth`, `apps/api/src/tunnel`), o CLI
// (`packages/cli`) e a página "Autorizar o terminal" do painel (quadro 06 de `ferramentas.html`).
// Não é API pública e não está na OpenAPI. Mora aqui pela regra 1 do PLANO §1.2.
//
// Login (como o `stripe login`, no formato do device flow do OAuth, RFC 8628):
// - `POST /cli/login`        → `CliLoginStartRequest` → `CliLoginStartBody` (201). Sem key.
// - `POST /cli/login/token`  → `CliLoginTokenRequest` → `CliLoginTokenBody`. O CLI pergunta a cada
//                              `interval` segundos; antes disso, `429 rate_limited` com
//                              `Retry-After`. A key sai uma vez só (`approved`); depois, `404`.
// - `POST /cli/logout`       → `204`, com a key do CLI no `Authorization`: revoga a própria key.
// - `GET  /cli/whoami`       → `CliWhoamiBody`, com a key do CLI: confere a key antes do túnel.
//
// Painel (sessão do Better Auth, origem do painel nos POST):
// - `GET  /dashboard/cli-login/{user_code}`          → `CliLoginViewBody`.
// - `POST /dashboard/cli-login/{user_code}/approve`  → `CliLoginApproveRequest` → `CliLoginViewBody`.
// - `POST /dashboard/cli-login/{user_code}/deny`     → `CliLoginViewBody`.
//
// Túnel: `GET /cli/listen` com `Upgrade: websocket` e a key do CLI no `Authorization`. O servidor
// manda `CliListenMessage` (JSON em texto): os eventos do projeto e do modo da key, no mesmo
// envelope do webhook. O CLI manda `CLI_LISTEN_PING` e recebe `CLI_LISTEN_PONG`.
//
// Campos em inglês e snake_case (D-17), datas em ISO 8601 UTC. Erros em problem+json (D-21).
import type { WebhookEvent } from './generated/schemas.js';

export const CLI_LOGIN_PATH = '/cli/login';
export const CLI_LOGIN_TOKEN_PATH = '/cli/login/token';
export const CLI_LOGOUT_PATH = '/cli/logout';
export const CLI_WHOAMI_PATH = '/cli/whoami';
export const CLI_LISTEN_PATH = '/cli/listen';
export const DASHBOARD_CLI_LOGIN_PATH = '/dashboard/cli-login';

/** O pedido de login vale 10 minutos (quadro "Expirado" de `ferramentas.html`). */
export const CLI_LOGIN_TTL_SECONDS = 600;
/** Intervalo mínimo entre duas perguntas do CLI. */
export const CLI_LOGIN_POLL_INTERVAL_SECONDS = 5;
/** Letras do código de confirmação: só consoantes sem ambiguidade (sem vogal, nada de palavra). */
export const CLI_USER_CODE_ALPHABET = 'BCDFGHJKLMNPQRSTVWXZ';
/** Letras do código, sem o hífen do meio (`WDJB-MJHT`). */
export const CLI_USER_CODE_LENGTH = 8;
/** Tamanho máximo do nome do aparelho que o CLI manda (vira o nome da key). */
export const CLI_DEVICE_NAME_MAX_LENGTH = 60;

/** Texto que o CLI manda para manter o túnel; a resposta é `CLI_LISTEN_PONG`. */
export const CLI_LISTEN_PING = 'ping';
export const CLI_LISTEN_PONG = 'pong';
/**
 * O servidor fecha o túnel com este código de tempos em tempos (no máximo a cada 5 min) para a
 * key ser conferida de novo; o CLI reconecta na hora. Key revogada não reconecta.
 */
export const CLI_LISTEN_CLOSE_EXPIRED = 4001;

export type CliMode = 'test' | 'live';

export interface CliLoginStartRequest {
  /** Nome do aparelho (hostname), até 60 caracteres. Aparece na página e no nome da key. */
  readonly device_name?: string;
}

export interface CliLoginStartBody {
  /** Segredo do CLI para perguntar pelo resultado. Nunca aparece na tela nem vai para log. */
  readonly device_code: string;
  /** Código que a pessoa confere no navegador, ex.: `WDJB-MJHT`. */
  readonly user_code: string;
  /** Página do painel onde a pessoa confere o código. */
  readonly verification_uri: string;
  /** A mesma página, com o código já preenchido. */
  readonly verification_uri_complete: string;
  /** Segundos até o pedido vencer. */
  readonly expires_in: number;
  /** Segundos mínimos entre duas perguntas. */
  readonly interval: number;
}

export interface CliLoginTokenRequest {
  readonly device_code: string;
}

/** Autorizado: a key inteira em `api_key`, a única vez que ela sai do Zapet. */
export interface CliLoginApprovedBody {
  readonly status: 'approved';
  readonly api_key: string;
  /** Id público da key, `key_...` (aparece em API keys › Ferramentas de IA). */
  readonly key_id: string;
  readonly project_id: string;
  readonly project_name: string;
  readonly mode: CliMode;
  /** E-mail de quem autorizou, para o "Autorizado como ...". */
  readonly email: string;
}

export type CliLoginTokenBody =
  | { readonly status: 'pending'; readonly interval: number }
  | { readonly status: 'denied' }
  | { readonly status: 'expired' }
  | CliLoginApprovedBody;

/**
 * O pedido visto do painel. `approved` cobre também o pedido já entregue ao CLI ("Já
 * autorizado"); `expired`, o vencido ou invalidado.
 */
export interface CliLoginViewBody {
  readonly status: 'pending' | 'approved' | 'denied' | 'expired';
  readonly user_code: string;
  readonly device_name: string | null;
  readonly created_at: string;
  readonly expires_at: string;
  /**
   * De onde veio o pedido (contra phishing do código): o IP que rodou o `npx zapet login`, o país
   * (ISO 3166-1, ex.: `BR`) e a cidade, quando a Cloudflare sabe. A página mostra isto e pede
   * confirmação explícita antes de autorizar.
   */
  readonly request_ip: string | null;
  readonly request_country: string | null;
  readonly request_city: string | null;
  /**
   * O navegador que está vendo a página tem o mesmo IP do terminal. `false` não prova golpe (rede
   * do celular, VPN), mas a página deve avisar com mais força: "o pedido veio de outra rede".
   */
  readonly same_network: boolean;
}

export interface CliLoginApproveRequest {
  /** Id público do projeto, `proj_...`. Sem ele, o projeto padrão da conta. */
  readonly project_id?: string;
  /** Padrão `test` (D-94: teste vem marcado). */
  readonly mode?: CliMode;
}

/** O projeto e o modo que a key do CLI alcança. */
export interface CliWhoamiBody {
  readonly key_id: string;
  readonly project_id: string;
  readonly project_name: string;
  readonly mode: CliMode;
}

/** Mensagens do túnel, do servidor para o CLI. */
export type CliListenMessage =
  | { readonly type: 'ready'; readonly project_id: string }
  | { readonly type: 'event'; readonly event: WebhookEvent };
