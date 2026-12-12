// Rotas do painel para a tela Instâncias: contrato interno entre a API (`apps/api/src/dashboard`)
// e o painel (`apps/dashboard/src/instancias`). Como as outras rotas `/dashboard/*`, não é API
// pública e não está na OpenAPI: quem chama é o painel, com o cookie de sessão (nunca uma API key;
// a `/v1/instances` é da key do projeto e recusa navegador). Mora aqui pela regra 1 do PLANO §1.2.
//
// Modo teste (F2-24) e produção (F3-20). A instância volta no formato público (`Instance` da
// OpenAPI) mais `down_since`, que só o painel usa ("caiu às 14h30"):
//
// - `GET    /dashboard/instances?project_id=&mode=&limit=` → `DashboardInstanceList` (D-50)
// - `GET    /dashboard/instances/summary`                  → `DashboardInstancesSummaryBody`:
//                                                            plano, franquia e situação da conta
// - `GET    /dashboard/instances/deleted`                  → `DashboardDeletedInstanceList`
// - `POST   /dashboard/instances`                          → `DashboardInstanceCreateRequest`
//                                                            → `DashboardInstance`. Produção só
//                                                            dentro da franquia: acima dela,
//                                                            `402 quota_exceeded` (o extra é pago
//                                                            antes de criar, D-86, pela tela Plano)
// - `PATCH  /dashboard/instances/{instance_id}`            → `InstanceUpdateRequest`
// - `DELETE /dashboard/instances/{instance_id}`            → `204`. A de teste some na hora.
// - `POST   /dashboard/instances/{instance_id}/restore`    → `DashboardInstance`
// - `POST   /dashboard/instances/{instance_id}/connect`    → `DashboardInstanceConnectRequest`
//                                                            → `DashboardInstanceConnectBody`
// - `GET    /dashboard/instances/{instance_id}/qr`         → `DashboardInstanceQrBody`
// - `POST   /dashboard/instances/{instance_id}/disconnect` → `DashboardInstance`. A vaga fica;
//                                                            trocar de número é desconectar e
//                                                            conectar outro (D-34)
// - `GET    /dashboard/instances/{instance_id}/settings`   → `InstanceSettingsBody`
// - `PATCH  /dashboard/instances/{instance_id}/settings`   → `InstanceSettingsUpdateRequest`
//                                                            → `InstanceSettingsBody` inteiro
//
// Campos em inglês e snake_case (D-17). Erros em problem+json (D-21).
import type { Instance } from './generated/schemas.js';

/** Prefixo das rotas de instâncias do painel. */
export const DASHBOARD_INSTANCES_PATH = '/dashboard/instances';

/** Dias que uma instância de produção excluída espera em "Excluídas recentemente". */
export const DELETED_INSTANCE_GRACE_DAYS = 7;

export type DashboardInstanceMode = 'test' | 'live';

/** Instância como o painel recebe: a pública mais o início da queda atual. */
export type DashboardInstance = Instance & {
  /**
   * Quando a instância de produção caiu sem ninguém pedir (episódio da F3-10), ISO 8601; `null`
   * fora de uma queda. A tela diz "caiu às 14h30" a partir daqui.
   */
  readonly down_since: string | null;
};

export interface DashboardInstanceList {
  readonly data: readonly DashboardInstance[];
  readonly has_more: boolean;
}

export interface DashboardInstanceCreateRequest {
  /** Id público do projeto dono, `proj_...`. A instância nunca muda de projeto (D-105). */
  readonly project_id: string;
  /** `test` nasce conectada (D-26); `live` só dentro da franquia (D-76, D-86). */
  readonly mode: DashboardInstanceMode;
  /** Nome de exibição, de 1 a 100 caracteres. */
  readonly name: string;
}

/**
 * Próximo passo para criar uma instância de produção, já decidido pelo servidor:
 * - `included`: cabe na franquia mais os extras pagos;
 * - `extra_required`: só com um número extra, pago antes de criar (D-86, D-134);
 * - `extras_limit_reached`: a conta chegou ao teto de extras sem análise (D-86);
 * - `contact_sales`: Agência acima do contrato;
 * - `no_plan`: a conta ainda não tem plano.
 */
export type DashboardNextInstance =
  | 'included'
  | 'extra_required'
  | 'extras_limit_reached'
  | 'contact_sales'
  | 'no_plan';

export interface DashboardInstancesPlanBody {
  /** Id do plano em `@zapet/pricing` (`api`, `agents_1`, `agents_3`, `agents_10`) ou `agency`. */
  readonly id: string;
  /** Nome para a tela ("Agentes 10"). */
  readonly name: string;
  /** Números incluídos no plano, sem extras (no API, a quantidade contratada). */
  readonly included: number;
  /** Extras pagos e ativos. */
  readonly extras: number;
  /** Teto de extras que a conta compra sozinha (D-86). */
  readonly extras_limit: number;
  /** Dias de histórico para todos os números da conta (D-140). */
  readonly retention_days: number;
}

/**
 * Por que a conta está suspensa: `payment` (falta de pagamento, quadro 04) ou `abuse` (pausa do
 * kill-switch da F6-05, com uma linha aberta em `abuse_pauses`). `null` com a conta ativa.
 */
export type DashboardSuspensionReason = 'payment' | 'abuse';

/** Plano e uso da franquia de instâncias de produção, para o cabeçalho da tela. */
export interface DashboardInstancesSummaryBody {
  /** `suspended`: os números foram desligados (o motivo vem em `suspension_reason`). */
  readonly tenant_status: 'active' | 'suspended';
  /** Motivo da suspensão; `null` com a conta ativa. */
  readonly suspension_reason: DashboardSuspensionReason | null;
  /** `null`: a conta ainda não tem plano. */
  readonly plan: DashboardInstancesPlanBody | null;
  /** Instâncias de produção em uso (as de teste não contam na franquia). */
  readonly live_instances: number;
  readonly next: DashboardNextInstance;
}

/** Instância de produção excluída, à espera dos 7 dias (quadro 08). */
export interface DashboardDeletedInstanceBody {
  /** Id público, `inst_...`: volta o mesmo ao restaurar. */
  readonly id: string;
  readonly project_id: string;
  readonly name: string;
  /** Último número conectado, em E.164, ou `null`. */
  readonly phone: string | null;
  /** Quem excluiu (nome de quem estava logado), ou `null`. */
  readonly deleted_by: string | null;
  readonly deleted_at: string;
  /** Quando conversas e configurações somem de vez. */
  readonly purge_at: string;
  /** Conversas guardadas que voltam ao restaurar. */
  readonly conversations: number;
}

export interface DashboardDeletedInstanceList {
  readonly data: readonly DashboardDeletedInstanceBody[];
  readonly has_more: false;
}

export interface DashboardInstanceConnectRequest {
  /** Número do celular, em E.164, para receber também o código de pareamento (D-107). */
  readonly phone?: string;
}

export interface DashboardInstanceConnectBody {
  readonly instance: DashboardInstance;
  /** QR como data URI PNG, ou `null` se já conectada. */
  readonly qr_code: string | null;
  /** Código de pareamento, quando pedido com `phone`. */
  readonly pairing_code: string | null;
}

export interface DashboardInstanceQrBody {
  readonly instance: DashboardInstance;
  /** QR atual como data URI PNG; `null` quando conectada ou sem conexão aberta. */
  readonly qr_code: string | null;
}

/** De quanto em quanto tempo a tela pede um QR novo (o mesmo da página de conexão). */
export const DASHBOARD_QR_REFRESH_SECONDS = 20;

/** Configurações por instância (instancias.html, quadro 06). */
export interface InstanceSettingsBody {
  /** Guardar conversas para a Inbox. Desligado é "só relay": o webhook entrega e nada fica. */
  readonly store_conversations: boolean;
  /** Dias de histórico desta instância (D-140): o mesmo para todos os números da conta. */
  readonly retention_days: number;
}

/** Corpo do `PATCH .../settings`: só o que muda. A retenção muda pelo plano, não aqui. */
export type InstanceSettingsUpdateRequest = Partial<
  Pick<InstanceSettingsBody, 'store_conversations'>
>;

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** Confere o formato das configurações (teste de contrato da API e leitura no painel). */
export function isInstanceSettingsBody(value: unknown): value is InstanceSettingsBody {
  return (
    isObject(value) &&
    typeof value.store_conversations === 'boolean' &&
    typeof value.retention_days === 'number' &&
    Number.isInteger(value.retention_days)
  );
}

/** Confere o resumo do plano (teste de contrato da API e leitura no painel). */
export function isDashboardInstancesSummaryBody(
  value: unknown,
): value is DashboardInstancesSummaryBody {
  if (!isObject(value)) return false;
  if (value.tenant_status !== 'active' && value.tenant_status !== 'suspended') return false;
  if (
    value.suspension_reason !== null &&
    value.suspension_reason !== 'payment' &&
    value.suspension_reason !== 'abuse'
  ) {
    return false;
  }
  if (typeof value.live_instances !== 'number') return false;
  if (
    !['included', 'extra_required', 'extras_limit_reached', 'contact_sales', 'no_plan'].includes(
      value.next as string,
    )
  ) {
    return false;
  }
  if (value.plan === null) return true;
  const plan = value.plan;
  return (
    isObject(plan) &&
    typeof plan.id === 'string' &&
    typeof plan.name === 'string' &&
    typeof plan.included === 'number' &&
    typeof plan.extras === 'number' &&
    typeof plan.extras_limit === 'number' &&
    typeof plan.retention_days === 'number'
  );
}

/** Confere uma instância excluída. */
export function isDashboardDeletedInstanceBody(
  value: unknown,
): value is DashboardDeletedInstanceBody {
  return (
    isObject(value) &&
    typeof value.id === 'string' &&
    typeof value.project_id === 'string' &&
    typeof value.name === 'string' &&
    (value.phone === null || typeof value.phone === 'string') &&
    (value.deleted_by === null || typeof value.deleted_by === 'string') &&
    typeof value.deleted_at === 'string' &&
    typeof value.purge_at === 'string' &&
    typeof value.conversations === 'number'
  );
}
