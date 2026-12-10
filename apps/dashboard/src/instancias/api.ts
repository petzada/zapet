// O que a tela Instâncias precisa do servidor, no modo teste (F2-24): listar, criar, renomear,
// ler e mudar as configurações, e excluir. É só o contrato da tela: quem fala com a API é
// `http.ts`; o servidor em memória dos testes é `testing/fakes.ts`.
import type { InstanceStatus } from '@zapet/contracts';

/** Mesmo teto do servidor (`MAX_TEST_INSTANCES_PER_PROJECT` em apps/api/src/instances/store.ts). */
export const TEST_INSTANCE_LIMIT = 5;

export interface TestInstance {
  /** Id público, `inst_...`. Nunca muda (D-18). */
  readonly id: string;
  /** Id público do projeto dono, `proj_...`. Nunca muda (D-105). */
  readonly projectId: string;
  readonly name: string;
  /** Número simulado do sandbox, já formatado; `null` sem número conectado. */
  readonly phone: string | null;
  /** Estado da conexão. A de teste nasce `connected` (D-26). */
  readonly status: InstanceStatus;
  /** Data ISO da criação. */
  readonly createdAt: string;
}

/** Configurações por instância (instancias.html, quadro 06). */
export interface InstanceSettings {
  /** Guardar conversas para a Inbox. Desligado é "só relay": o webhook entrega e nada fica. */
  readonly storeConversations: boolean;
  /** Deixar agentes de IA enviarem pelo MCP (D-77). No modo teste não há limite. */
  readonly mcpSend: boolean;
}

export type InstanceSettingsPatch = Partial<InstanceSettings>;

export interface InstanciasApi {
  /** Instâncias de teste do projeto, da mais nova para a mais antiga. */
  list(projectId: string): Promise<readonly TestInstance[]>;
  /** Cria a instância de teste, que nasce conectada (D-26). */
  create(projectId: string, name: string): Promise<TestInstance>;
  /** Muda o nome de exibição. O id continua o mesmo. */
  rename(instanceId: string, name: string): Promise<TestInstance>;
  settings(instanceId: string): Promise<InstanceSettings>;
  saveSettings(instanceId: string, patch: InstanceSettingsPatch): Promise<InstanceSettings>;
  /** Exclui. A de teste some na hora, sem os 7 dias de "Excluídas recentemente". */
  remove(instanceId: string): Promise<void>;
}

/** Instância pedindo atenção: é o que o filtro "Só com problema" mostra. */
export const hasProblem = (instance: TestInstance): boolean => instance.status !== 'connected';
