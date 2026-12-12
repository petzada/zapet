// Rotas do painel para o Início (F2-15, D-03, D-32): contrato interno entre a API
// (`apps/api/src/dashboard`) e o painel (`apps/dashboard/src/inicio`). Não é API pública e não
// está na OpenAPI, como as outras rotas `/dashboard/*`: quem chama é o painel, com o cookie de
// sessão do Better Auth (nunca uma API key). Mora aqui pela regra 1 do PLANO §1.2: o formato
// nasce no pacote de contratos, e o produtor e o consumidor importam daqui.
//
// Todas as rotas respondem o retrato do checklist (`InicioSnapshotBody`), já com a mudança:
//
// - `GET  /dashboard/inicio/{project_id}`                    → retrato atual.
// - `POST /dashboard/inicio/{project_id}/instances`          → `{ name? }`: cria a instância de
//                                                              teste (nasce conectada, D-26).
// - `PUT  /dashboard/inicio/{project_id}/webhook`            → `{ url }`: salva o webhook de
//                                                              teste do projeto (F2-10).
// - `POST /dashboard/inicio/{project_id}/simulate-inbound`   → o sandbox gera um
//                                                              `message.received` e a fila entrega
//                                                              no webhook salvo; o passo
//                                                              `first_webhook` conclui quando o app
//                                                              responde 2xx.
// - `POST /dashboard/inicio/{project_id}/live-key`           → cria a key `zp_live_` do projeto
//                                                              (passo 5, D-81); a resposta traz a
//                                                              key em claro em `live_key`, a única
//                                                              vez que ela aparece.
// - `POST /dashboard/inicio/{project_id}/live-webhook`       → copia a URL do webhook de teste
//                                                              para o webhook de produção do
//                                                              projeto; ao criar, o segredo novo
//                                                              vem uma vez em
//                                                              `live_webhook_secret`.
//
// O passo `production` só conclui com a 1ª chamada real com `zp_live_` (o 1º envio por instância
// de produção, F2-13), nunca pela tela.
//
// Campos em inglês e snake_case (D-17), datas em ISO 8601 UTC. Erros em problem+json (D-21).

/** Prefixo das rotas do Início. */
export const DASHBOARD_INICIO_PATH = '/dashboard/inicio';

/** Os cinco passos do checklist, na ordem da tela (D-32, D-81). */
export const INICIO_STEP_IDS = [
  'instance',
  'first_message',
  'first_webhook',
  'real_number',
  'production',
] as const;

export type InicioStepId = (typeof INICIO_STEP_IDS)[number];

/** Por onde o passo foi concluído: tela do painel, API do app ou agente pelo MCP. */
export type InicioStepVia = 'panel' | 'api' | 'mcp';

export interface InicioStepBody {
  /** Quando o passo foi concluído (ISO 8601). */
  readonly at: string;
  readonly via?: InicioStepVia;
  /** Nome da ferramenta que agiu pelo MCP (ex.: "Cursor"). Só com `via: "mcp"`. */
  readonly agent?: string;
}

export interface InicioInstanceBody {
  /** Id público, `inst_...`. */
  readonly id: string;
  readonly name: string;
  /** Número simulado do sandbox em E.164; `null` enquanto não conecta. */
  readonly phone: string | null;
  readonly connected: boolean;
}

/** O que o passo 5 ("Levar seu app para produção", D-81) precisa saber do projeto. */
export interface InicioProductionBody {
  /** Instância de produção do projeto (`inst_...`), a conectada mais nova; `null` sem nenhuma. */
  readonly instance_id: string | null;
  /** Prefixo visível da key `zp_live_` ativa mais nova do projeto; `null` sem nenhuma. */
  readonly key_prefix: string | null;
  /** URL do webhook de produção do projeto; `null` enquanto não existe. */
  readonly webhook_url: string | null;
}

export interface InicioSnapshotBody {
  /** Id público do projeto, `proj_...`. */
  readonly project_id: string;
  /** Cadastro da conta (ISO 8601): de onde conta o tempo até a 1ª mensagem (D-70). */
  readonly started_at: string;
  /** Passos concluídos. O funil é da conta (F2-13), não do projeto. */
  readonly steps: Partial<Record<InicioStepId, InicioStepBody>>;
  /** Instâncias de teste do projeto, da mais antiga para a mais nova. */
  readonly instances: readonly InicioInstanceBody[];
  /** Teto de instâncias de teste por projeto (D-93.17). */
  readonly instance_limit: number;
  /** URL do webhook de teste do projeto; `null` enquanto não foi salvo. */
  readonly webhook_url: string | null;
  /** Se a 1ª mensagem chegou num WhatsApp de verdade (D-82) ou ficou no sandbox. */
  readonly first_message_delivery: 'real' | 'simulated' | null;
  /**
   * Segredo do webhook (`whsec_...`): só na resposta do `PUT .../webhook` que criou o endpoint,
   * a única vez que ele sai do Zapet. Trocar a URL depois não muda o segredo.
   */
  readonly webhook_secret?: string;
  /** Passo 5: instância, key e webhook de produção do projeto. */
  readonly production: InicioProductionBody;
  /** Key `zp_live_` em claro: só na resposta do `POST .../live-key`, a única vez que ela sai. */
  readonly live_key?: string;
  /**
   * Segredo do webhook de produção (`whsec_...`): só na resposta do `POST .../live-webhook` que
   * criou o endpoint de produção.
   */
  readonly live_webhook_secret?: string;
}

export interface InicioCreateInstanceRequest {
  /** Nome de exibição, de 1 a 100 caracteres. Sem ele, "Instância de teste". */
  readonly name?: string;
}

export interface InicioSaveWebhookRequest {
  /** Endereço https público que recebe os eventos de teste do projeto. */
  readonly url: string;
}

/** Confere o formato de um retrato (testes de contrato da API e leitura no painel). */
export function isInicioSnapshotBody(value: unknown): value is InicioSnapshotBody {
  if (!isObject(value)) return false;
  const v = value;
  if (typeof v.project_id !== 'string' || !v.project_id.startsWith('proj_')) return false;
  if (!isIsoDate(v.started_at)) return false;
  if (!isObject(v.steps)) return false;
  for (const [id, step] of Object.entries(v.steps)) {
    if (!(INICIO_STEP_IDS as readonly string[]).includes(id) || !isStep(step)) return false;
  }
  if (!Array.isArray(v.instances) || !v.instances.every(isInstance)) return false;
  if (typeof v.instance_limit !== 'number' || !Number.isInteger(v.instance_limit)) return false;
  if (v.webhook_url !== null && typeof v.webhook_url !== 'string') return false;
  if (![null, 'real', 'simulated'].includes(v.first_message_delivery as string | null)) {
    return false;
  }
  if (v.webhook_secret !== undefined && typeof v.webhook_secret !== 'string') return false;
  if (!isProduction(v.production)) return false;
  if (v.live_key !== undefined && !(typeof v.live_key === 'string' && isLiveKey(v.live_key))) {
    return false;
  }
  if (v.live_webhook_secret !== undefined && typeof v.live_webhook_secret !== 'string') {
    return false;
  }
  return true;
}

function isProduction(value: unknown): boolean {
  if (!isObject(value)) return false;
  const id = value.instance_id;
  if (id !== null && !(typeof id === 'string' && id.startsWith('inst_'))) return false;
  const prefix = value.key_prefix;
  if (prefix !== null && !(typeof prefix === 'string' && isLiveKey(prefix))) return false;
  return value.webhook_url === null || typeof value.webhook_url === 'string';
}

function isLiveKey(value: string): boolean {
  return value.startsWith('zp_live_');
}

function isStep(value: unknown): boolean {
  if (!isObject(value) || !isIsoDate(value.at)) return false;
  if (value.via !== undefined && !['panel', 'api', 'mcp'].includes(value.via as string)) {
    return false;
  }
  if (value.agent !== undefined && (typeof value.agent !== 'string' || value.via !== 'mcp')) {
    return false;
  }
  return true;
}

function isInstance(value: unknown): boolean {
  return (
    isObject(value) &&
    typeof value.id === 'string' &&
    value.id.startsWith('inst_') &&
    typeof value.name === 'string' &&
    (value.phone === null || typeof value.phone === 'string') &&
    typeof value.connected === 'boolean'
  );
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isIsoDate(value: unknown): boolean {
  return typeof value === 'string' && !Number.isNaN(Date.parse(value)) && value.includes('T');
}
