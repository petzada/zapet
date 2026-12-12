// O que a tela Instâncias precisa do servidor: no modo teste (F2-24), listar, criar, renomear,
// configurações e excluir; em produção (F3-20), também o plano e a franquia, conectar por QR,
// link de conexão, desconectar (trocar de número, D-34), excluídas recentemente e restaurar.
// É só o contrato da tela: quem fala com a API é `http.ts`; o servidor em memória dos testes é
// `testing/fakes.ts`.
import type { DashboardNextInstance, InstanceStatus } from '@zapet/contracts';

/** Mesmo teto do servidor (`MAX_TEST_INSTANCES_PER_PROJECT` em apps/api/src/instances/store.ts). */
export const TEST_INSTANCE_LIMIT = 5;

export type InstanceMode = 'test' | 'live';

export interface PanelInstance {
  /** Id público, `inst_...`. Nunca muda (D-18). */
  readonly id: string;
  /** Id público do projeto dono, `proj_...`. Nunca muda (D-105). */
  readonly projectId: string;
  readonly name: string;
  readonly mode: InstanceMode;
  /** Número conectado, já formatado; `null` sem número conectado. */
  readonly phone: string | null;
  /** Estado da conexão. A de teste nasce `connected` (D-26). */
  readonly status: InstanceStatus;
  /** Data ISO da criação. */
  readonly createdAt: string;
  /** Quando caiu sem ninguém pedir (ISO), ou `null` fora de uma queda. */
  readonly downSince: string | null;
}

/** Nome antigo, do modo teste (F2-24). */
export type TestInstance = PanelInstance;

/** Configurações por instância (instancias.html, quadro 06). */
export interface InstanceSettings {
  /** Guardar conversas para a Inbox. Desligado é "só relay": o webhook entrega e nada fica. */
  readonly storeConversations: boolean;
  /** Dias de histórico (D-140): o mesmo para todos os números da conta. */
  readonly retentionDays: number;
}

export type InstanceSettingsPatch = Partial<Pick<InstanceSettings, 'storeConversations'>>;

export interface PlanInfo {
  /** Id em `@zapet/pricing` (`api`, `agents_1`, ...) ou `agency`. */
  readonly id: string;
  readonly name: string;
  readonly included: number;
  readonly extras: number;
  readonly extrasLimit: number;
  readonly retentionDays: number;
}

/** Plano e uso da franquia de produção, para o cabeçalho e para "Nova instância". */
export interface PlanSummary {
  readonly tenantStatus: 'active' | 'suspended';
  /** Por que a conta está suspensa (pagamento ou pausa de segurança); `null` se ativa. */
  readonly suspensionReason: 'payment' | 'abuse' | null;
  readonly plan: PlanInfo | null;
  readonly liveInstances: number;
  readonly next: DashboardNextInstance;
}

export interface ConnectView {
  readonly instance: PanelInstance;
  /** QR como data URI, ou `null` se já conectada. */
  readonly qrCode: string | null;
}

/** Instância de produção excluída, à espera dos 7 dias (quadro 08). */
export interface DeletedInstance {
  readonly id: string;
  readonly projectId: string;
  readonly name: string;
  readonly phone: string | null;
  readonly deletedBy: string | null;
  readonly deletedAt: string;
  readonly purgeAt: string;
  readonly conversations: number;
}

/** Link de conexão da instância (D-14). A URL só existe na resposta de quem gerou. */
export interface ConnectLink {
  readonly id: string;
  readonly status: 'pending' | 'connected' | 'revoked' | 'expired';
  readonly createdAt: string;
  readonly expiresAt: string;
  readonly openedAt: string | null;
  readonly url: string | null;
}

export interface InstanciasApi {
  /** Instâncias do projeto no modo pedido (padrão: teste), da mais nova para a mais antiga. */
  list(projectId: string, mode?: InstanceMode): Promise<readonly PanelInstance[]>;
  /** Cria. A de teste nasce conectada (D-26); a de produção, só dentro da franquia (D-86). */
  create(projectId: string, name: string, mode?: InstanceMode): Promise<PanelInstance>;
  /** Muda o nome de exibição. O id continua o mesmo. */
  rename(instanceId: string, name: string): Promise<PanelInstance>;
  settings(instanceId: string): Promise<InstanceSettings>;
  saveSettings(instanceId: string, patch: InstanceSettingsPatch): Promise<InstanceSettings>;
  /** Exclui. A de teste some na hora; a de produção vai para "Excluídas recentemente". */
  remove(instanceId: string): Promise<void>;
  /** Plano, franquia e situação da conta. */
  summary(): Promise<PlanSummary>;
  /** Abre (ou retoma) a conexão e devolve o QR. */
  connect(instanceId: string): Promise<ConnectView>;
  /** QR atual e o estado lido agora; `qrCode` `null` quando conectou. */
  qr(instanceId: string): Promise<ConnectView>;
  /** Tira o número; a vaga, as conversas e as configurações ficam. */
  disconnect(instanceId: string): Promise<PanelInstance>;
  /** Excluídas recentemente, da mais nova para a mais antiga. */
  deleted(): Promise<readonly DeletedInstance[]>;
  restore(instanceId: string): Promise<PanelInstance>;
  /** Link de conexão mais recente da instância, ou `null`. */
  latestLink(instanceId: string): Promise<ConnectLink | null>;
  /** Gera um link novo (cancela o anterior). A URL vem só aqui. */
  createLink(instanceId: string): Promise<ConnectLink>;
}

/** Instância pedindo atenção: é o que o filtro "Só com problema" mostra. */
export const hasProblem = (instance: PanelInstance): boolean => instance.status !== 'connected';
