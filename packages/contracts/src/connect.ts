// Link de conexão (F3-05, D-14, D-107, D-128): contrato entre a API e as duas telas que usam o
// link. Como as rotas `/dashboard/*`, não é API pública e não está na OpenAPI (regra 1 do PLANO
// §1.2: mora aqui para a API e as telas lerem o mesmo tipo).
//
// Painel (sessão do painel, cookie; o tenant sai da sessão):
// - `POST /dashboard/connect-links`             → `ConnectLinkCreateRequest` → 201
//                                                 `ConnectLinkCreatedBody` (token só aqui)
// - `GET  /dashboard/connect-links?instance_id=` → `ConnectLinkListBody` (mais novo primeiro)
// - `GET  /dashboard/connect-links/{id}`         → `ConnectLinkBody`
// - `POST /dashboard/connect-links/{id}/revoke`  → `ConnectLinkBody` (idempotente)
//
// Página pública `conectar.zapet.dev/<token>` (sem login; o token é a credencial, CORS só para
// as origens de `CONNECT_ORIGINS`):
// - `GET  /connect/{token}`              → `ConnectPageBody` (marca o link como aberto)
// - `POST /connect/{token}/qr`           → `ConnectQrBody` (computador; pedir de novo a cada
//                                          `refresh_in` segundos)
// - `POST /connect/{token}/pairing-code` → `ConnectPairingRequest` → `ConnectPairingBody`
//                                          (celular; renovar a cada 60 s, D-128)
// - `GET  /connect/{token}/live`         → WebSocket com `ConnectLiveMessage`
//
// Link vencido: `410 connect_link_expired`; cancelado: `410 connect_link_revoked`; token que não
// existe: `404 not_found`. Campos em inglês e snake_case (D-17); datas em ISO 8601 UTC.
import type { ConnectBrand } from './dashboard-team.js';

/** Prefixo das rotas do painel. */
export const DASHBOARD_CONNECT_LINKS_PATH = '/dashboard/connect-links';
/** Prefixo das rotas da página pública. */
export const CONNECT_PATH = '/connect';
/** Validade do link (D-14). */
export const CONNECT_LINK_TTL_SECONDS = 24 * 60 * 60;
/** De quanto em quanto tempo a página pede um QR novo (`conexao.html`). */
export const CONNECT_QR_REFRESH_SECONDS = 20;
/** De quanto em quanto tempo a página pede um código de pareamento novo, sem contador (D-128). */
export const CONNECT_PAIRING_REFRESH_SECONDS = 60;
/** Texto que a página manda no WebSocket para manter a conexão; a resposta é `pong`. */
export const CONNECT_LIVE_PING = 'ping';
export const CONNECT_LIVE_PONG = 'pong';

// ---- Painel ----

/** Situação do link no painel. "Aberto às 14h02" sai de `opened_at`. */
export type ConnectLinkStatus = 'pending' | 'connected' | 'revoked' | 'expired';

export interface ConnectLinkCreateRequest {
  /** Id público da instância, `inst_...`. Gerar outro link cancela o anterior na hora. */
  readonly instance_id: string;
  /**
   * Nome mostrado em "<nome> pediu para conectar", de 1 a 100 caracteres. Opcional: sem ele, a
   * página usa um texto neutro. O nome da conta nunca vai para a página (pode ser um e-mail).
   */
  readonly inviter_name?: string | null;
}

export interface ConnectLinkBody {
  /** `clink_...`. */
  readonly id: string;
  readonly instance_id: string;
  readonly project_id: string;
  readonly status: ConnectLinkStatus;
  readonly inviter_name: string | null;
  readonly expires_at: string;
  /** Primeira vez que a página foi aberta, ou `null`. */
  readonly opened_at: string | null;
  /** Quando o WhatsApp conectou por este link (o link deixa de valer), ou `null`. */
  readonly connected_at: string | null;
  readonly revoked_at: string | null;
  readonly created_at: string;
}

/** Resposta da criação: a única vez que o token e a URL aparecem (só o hash fica guardado). */
export interface ConnectLinkCreatedBody extends ConnectLinkBody {
  /** Token opaco, 32 caracteres base62 (~190 bits). */
  readonly token: string;
  /** URL pronta para mandar, ex.: `https://conectar.zapet.dev/<token>`. */
  readonly url: string;
}

export interface ConnectLinkListBody {
  readonly data: readonly ConnectLinkBody[];
  readonly has_more: false;
}

// ---- Página pública ----

/**
 * O que a página mostra, já decidido pela API.
 * - `waiting`: esperando o QR ou o código (inclui o celular ainda sincronizando).
 * - `connected`: o WhatsApp conectou (por este link, ou já estava): sem QR, sem código.
 * - `expired` / `revoked`: só no WebSocket, como aviso final; nas rotas HTTP vêm como `410`.
 */
export type ConnectPageStatus = 'waiting' | 'connected' | 'expired' | 'revoked';

export interface ConnectPageBody {
  readonly status: Extract<ConnectPageStatus, 'waiting' | 'connected'>;
  /** Quando o link vence. A página mostra "Link válido por mais 23 h" a partir daqui. */
  readonly expires_at: string;
  /** `null`: quem gerou não informou; use um texto neutro. */
  readonly inviter_name: string | null;
  /** Nome da instância, escolhido por quem gerou (ex.: "Clínica Sorriso"). */
  readonly instance_name: string;
  /** `test`: instância do sandbox, conecta na hora sem QR (D-26). */
  readonly mode: 'test' | 'live';
  /** Número conectado mascarado (`+55 11 •••••-4321`), só em `connected`. */
  readonly connected_phone_masked: string | null;
  /** Quando conectou por este link, ou `null`. */
  readonly connected_at: string | null;
  /**
   * Marca de quem gerou o link (F7-02, D-14): só do Agentes 3 em diante e quando a conta configurou
   * nome, logo ou cor. `null`: a página usa a marca do Zapet.
   */
  readonly brand: ConnectBrand | null;
}

export interface ConnectQrBody {
  readonly status: Extract<ConnectPageStatus, 'waiting' | 'connected'>;
  /** QR como data URI PNG (`data:image/png;base64,...`), ou `null` em `connected`. */
  readonly qr_code: string | null;
  /** Segundos até pedir o próximo QR. */
  readonly refresh_in: number;
  readonly connected_phone_masked: string | null;
}

export interface ConnectPairingRequest {
  /** Número do celular que vai conectar, em qualquer formato com DDD (D-19). Não é guardado. */
  readonly phone: string;
}

export interface ConnectPairingBody {
  readonly status: Extract<ConnectPageStatus, 'waiting' | 'connected'>;
  /** Código de 8 caracteres para digitar no WhatsApp (ex.: `K7QM-2XPA`), ou `null` em `connected`. */
  readonly pairing_code: string | null;
  /** Segundos até pedir o próximo código (D-128). */
  readonly refresh_in: number;
  readonly connected_phone_masked: string | null;
}

/**
 * Mensagem do servidor no WebSocket da página, sempre JSON em texto. A primeira chega logo na
 * abertura, com o estado atual. Depois de `connected`, `expired` ou `revoked`, o servidor fecha
 * a conexão (código 4002).
 */
export interface ConnectLiveMessage {
  readonly type: 'status';
  readonly status: ConnectPageStatus;
  readonly connected_phone_masked: string | null;
  /** Quando o estado foi lido, ISO 8601 UTC. */
  readonly at: string;
}

/** Código de fechamento do WebSocket depois de um estado final. */
export const CONNECT_LIVE_CLOSE_DONE = 4002;
