// O que o Playground precisa do servidor: as instâncias do modo, o WhatsApp do cadastro (o
// destino padrão), a conversa com o destinatário e o envio. É só o contrato da tela: quem fala
// com a API é `http.ts`; o sandbox em memória dos testes é `testing/fakes.ts`.
//
// O envio é a mesma chamada da API pública (`POST /v1/instances/{id}/messages`, F2-07) feita
// pela sessão do painel: o corpo é o `MessageSendRequest` e a resposta volta como veio (status,
// corpo e cabeçalhos), para a tela mostrar exatamente o que o app da pessoa receberia.
import type { MessageSendRequest, MessageStatus } from '@zapet/contracts';

export type PlaygroundMode = 'test' | 'live';

export interface PlaygroundInstance {
  /** Id público, `inst_...`. */
  readonly id: string;
  readonly name: string;
  readonly connected: boolean;
  /** Número conectado (E.164); no sandbox, o número simulado. `null` enquanto não conecta. */
  readonly phone: string | null;
  /** Data ISO da queda, quando a instância está desconectada. */
  readonly disconnectedAt: string | null;
}

export interface PlaygroundSetup {
  readonly instances: readonly PlaygroundInstance[];
  /** WhatsApp do cadastro (E.164), o destino padrão. `null` enquanto não foi confirmado. */
  readonly ownPhone: string | null;
  /** Data ISO da 1ª mensagem da conta; `null` antes dela (quadro 02 e a celebração). */
  readonly firstMessageAt: string | null;
  /** Data ISO do cadastro: de onde conta o tempo até a 1ª mensagem (D-70). */
  readonly startedAt: string;
}

/** Uma bolha da conversa. `text` é o que a bolha mostra (o texto ou um resumo da mídia). */
export interface ChatMessage {
  /** `msg_...`. */
  readonly id: string;
  readonly direction: 'out' | 'in';
  /** Recebida criada por "Simular mensagem recebida" (D-26). */
  readonly simulated: boolean;
  readonly text: string;
  /** Status da enviada (D-78); `null` nas recebidas. */
  readonly status: MessageStatus | null;
  /** Data ISO. */
  readonly at: string;
  /** Motivo curto da falha, em pt-BR, quando `status` é `failed`. */
  readonly failure?: string | null;
}

export interface ChatContact {
  /** Nome no WhatsApp; `null` sem nome (o cabeçalho usa o número). */
  readonly name: string | null;
  /** E.164. */
  readonly phone: string;
}

export interface Conversation {
  readonly contact: ChatContact;
  /** Da mais antiga para a mais nova. */
  readonly messages: readonly ChatMessage[];
}

/** Uma chamada da API como o app receberia: o que a caixa "Resposta da API" mostra. */
export interface ApiExchange {
  /** Caminho público equivalente, `/v1/instances/inst_.../messages`. */
  readonly path: string;
  readonly status: number;
  /** Tempo da ida e volta, em ms. */
  readonly durationMs: number;
  /** Corpo JSON da resposta (mensagem ou problem+json). */
  readonly body: unknown;
  /** `Retry-After`, em segundos, nos `429` e `503`. */
  readonly retryAfter: number | null;
  /** `Zapet-Duplicate-Of`: o envio repetido em menos de 10 s não saiu de novo (D-47). */
  readonly duplicateOf: string | null;
}

/** O que "Simular mensagem recebida" devolve: a bolha e o evento que o webhook recebe. */
export interface SimulatedInbound {
  readonly message: ChatMessage;
  /** O `message.received` como o app recebe. */
  readonly event: unknown;
  /** Status da entrega no webhook do projeto; `null` sem endpoint configurado. */
  readonly deliveryStatus: number | null;
}

export type SendBody = MessageSendRequest;

export interface PlaygroundApi {
  load(projectId: string, mode: PlaygroundMode): Promise<PlaygroundSetup>;
  /** A conversa da instância com `to` (telefone em qualquer formato, D-19). */
  conversation(projectId: string, instanceId: string, to: string): Promise<Conversation>;
  /** Envia como a API pública. Só lança em erro do painel (sessão, rede); erro da API volta. */
  send(projectId: string, instanceId: string, body: SendBody): Promise<ApiExchange>;
  /** Só no modo teste (D-26): o contato "responde" e o webhook recebe `message.received`. */
  simulateInbound(projectId: string, instanceId: string, to: string): Promise<SimulatedInbound>;
}
