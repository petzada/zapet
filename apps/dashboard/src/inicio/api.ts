// O que o Início precisa do servidor: o andamento do checklist, as instâncias de teste e os
// eventos do sandbox que fazem os passos avançarem. É só o contrato da tela: quem fala com a
// API é `http.ts`; o sandbox em memória dos testes é `testing/fakes.ts`.

/** Os cinco passos, na ordem sugerida (D-32, D-81). */
export const STEP_IDS = [
  'instance',
  'first_message',
  'first_webhook',
  'real_number',
  'production',
] as const;

export type StepId = (typeof STEP_IDS)[number];

/** Por onde o passo foi concluído: pela tela, pela API do app ou por um agente no MCP. */
export type StepVia = 'panel' | 'api' | 'mcp';

export interface StepDone {
  /** Data ISO do evento que concluiu o passo. */
  readonly at: string;
  readonly via?: StepVia;
  /** Nome da ferramenta que agiu pelo MCP, por exemplo "Cursor". */
  readonly agent?: string;
}

export interface TestInstance {
  /** Id público, `inst_...`. */
  readonly id: string;
  readonly name: string;
  /** Número simulado do sandbox, já formatado; `null` enquanto não conecta. */
  readonly phone: string | null;
  readonly connected: boolean;
}

export interface InicioSnapshot {
  /** Data ISO do cadastro: de onde conta o tempo até a 1ª mensagem (D-70). */
  readonly startedAt: string;
  readonly steps: Partial<Record<StepId, StepDone>>;
  readonly instances: readonly TestInstance[];
  /** Teto de instâncias de teste por projeto. */
  readonly instanceLimit: number;
  /** Endereço do webhook de teste do projeto, depois de salvo. */
  readonly webhookUrl: string | null;
  /** Se a 1ª mensagem chegou num WhatsApp de verdade (D-82) ou ficou só no sandbox. */
  readonly firstMessageDelivery?: 'real' | 'simulated';
  /**
   * Segredo do webhook (`whsec_...`): só no retrato que volta do `saveWebhook` que criou o
   * endpoint. É a única vez que ele chega à tela.
   */
  readonly webhookSecret?: string;
}

export interface InicioApi {
  load(projectId: string): Promise<InicioSnapshot>;
  /** Cria a instância de teste, que nasce conectada (D-26). */
  createInstance(projectId: string, name: string): Promise<InicioSnapshot>;
  /** Salva o endereço do webhook de teste e passa a esperar o 1º evento. */
  saveWebhook(projectId: string, url: string): Promise<InicioSnapshot>;
  /** "Simular mensagem recebida" (D-26): o sandbox manda um `message.received` para o webhook. */
  simulateInbound(projectId: string): Promise<InicioSnapshot>;
  /**
   * Eventos do sandbox ao vivo: cada mudança que não nasceu desta tela (envio pela API do app,
   * pelo MCP ou pelo Playground, webhook entregue) chega como um retrato novo.
   */
  subscribe(projectId: string, listener: (snapshot: InicioSnapshot) => void): () => void;
}

export const doneCount = (snapshot: InicioSnapshot): number =>
  STEP_IDS.filter((id) => snapshot.steps[id]).length;
