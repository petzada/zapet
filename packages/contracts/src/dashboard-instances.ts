// Rotas do painel para a tela Instâncias (F2-24): contrato interno entre a API
// (`apps/api/src/dashboard`, fatia de backend ainda por fazer) e o painel
// (`apps/dashboard/src/instancias`). Como as outras rotas `/dashboard/*`, não é API pública e não
// está na OpenAPI: quem chama é o painel, com o cookie de sessão (nunca uma API key; a
// `/v1/instances` é da key do projeto e recusa navegador). Mora aqui pela regra 1 do PLANO §1.2.
//
// A instância volta no formato público (`Instance` e `InstanceList` da OpenAPI); só o corpo da
// criação e as configurações são próprios do painel:
//
// - `GET    /dashboard/instances?project_id=&mode=test&limit=` → `InstanceList` (D-50)
// - `POST   /dashboard/instances`                              → `DashboardInstanceCreateRequest`
//                                                                → `Instance`
// - `PATCH  /dashboard/instances/{instance_id}`                → `InstanceUpdateRequest` → `Instance`
// - `DELETE /dashboard/instances/{instance_id}`                → `204`. A de teste some na hora.
// - `GET    /dashboard/instances/{instance_id}/settings`       → `InstanceSettingsBody`
// - `PATCH  /dashboard/instances/{instance_id}/settings`       → `InstanceSettingsUpdateRequest`
//                                                                → `InstanceSettingsBody` inteiro
//
// Campos em inglês e snake_case (D-17). Erros em problem+json (D-21).

/** Prefixo das rotas de instâncias do painel. */
export const DASHBOARD_INSTANCES_PATH = '/dashboard/instances';

export interface DashboardInstanceCreateRequest {
  /** Id público do projeto dono, `proj_...`. A instância nunca muda de projeto (D-105). */
  readonly project_id: string;
  /** Só `test` por enquanto: a de produção nasce pelo checkout (D-86). */
  readonly mode: 'test';
  /** Nome de exibição, de 1 a 100 caracteres. */
  readonly name: string;
}

/** Configurações por instância (instancias.html, quadro 06). */
export interface InstanceSettingsBody {
  /** Guardar conversas para a Inbox. Desligado é "só relay": o webhook entrega e nada fica. */
  readonly store_conversations: boolean;
  /** Deixar agentes de IA enviarem pelo MCP (D-77). Desligado por padrão. */
  readonly mcp_send: boolean;
}

/** Corpo do `PATCH .../settings`: só os campos que mudam. */
export type InstanceSettingsUpdateRequest = Partial<InstanceSettingsBody>;

/** Confere o formato das configurações (teste de contrato da API e leitura no painel). */
export function isInstanceSettingsBody(value: unknown): value is InstanceSettingsBody {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    typeof (value as Record<string, unknown>).store_conversations === 'boolean' &&
    typeof (value as Record<string, unknown>).mcp_send === 'boolean'
  );
}
