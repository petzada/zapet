// Interface `Provider` (D-02): o único contrato entre o Zapet e o fornecedor de WhatsApp.
//
// Nada aqui tem nome, rota, estado ou erro do fornecedor. Quem implementa (o `FakeProvider`
// agora, o adapter real na F3-01) traduz tudo para estes tipos. O resto do monorepo só
// conhece esta interface (PLANO.md §1.2, regra 2).

/**
 * Estado normalizado da conexão de uma instância.
 *
 * - `disconnected`: sem sessão do WhatsApp; `connect` inicia uma.
 * - `connecting`: abrindo a sessão, ainda sem QR.
 * - `awaiting_scan`: QR ou código de pareamento disponível, esperando o celular.
 * - `connected`: sessão aberta, pronta para enviar.
 */
export type InstanceState = 'disconnected' | 'connecting' | 'awaiting_scan' | 'connected';

export const INSTANCE_STATES: readonly InstanceState[] = [
  'disconnected',
  'connecting',
  'awaiting_scan',
  'connected',
];

/** Instância recém-criada no fornecedor. */
export interface CreatedInstance {
  /**
   * Referência opaca da instância no fornecedor. Fica guardada no banco ao lado do
   * `inst_...` público (D-18) e nunca é exposta ao cliente.
   */
  readonly ref: string;
  readonly state: InstanceState;
}

export interface InstanceStatus {
  readonly state: InstanceState;
  /** Número conectado em E.164 (`+5511999999999`), ou `null` fora de `connected`. */
  readonly phone: string | null;
}

/** QR Code de conexão. */
export interface QrCode {
  /** Imagem PNG como data URI (`data:image/png;base64,...`). Servir só pelo backend. */
  readonly image: string;
}

export interface ConnectOptions {
  /**
   * Número em E.164 que vai receber o código de pareamento (D-107). Sem ele, só QR.
   */
  readonly phone?: string;
}

export interface ConnectResult {
  readonly state: InstanceState;
  /** QR atual, ou `null` se a instância já está conectada. */
  readonly qr: QrCode | null;
  /** Código de pareamento (ex.: `ABCD-1234`), quando pedido com `phone` e disponível. */
  readonly pairingCode: string | null;
}

/**
 * Destino de um envio, já resolvido pela API (a normalização do `to` é da F2-07, D-19).
 *
 * - `phone`: número em E.164.
 * - `address`: endereço opaco de um chat (grupo ou contato por LID) que o próprio provider
 *   entregou num evento. Quem chama nunca monta um `address` à mão.
 */
export type Recipient = { readonly phone: string } | { readonly address: string };

/** Mídia de saída: URL assinada servida pelo Zapet (D-23). */
export interface MediaSource {
  readonly url: string;
  readonly mimeType?: string;
}

/** Conteúdo de saída (D-22). `buttons`, `list` e `poll` entram depois (D-120). */
export type OutgoingContent =
  | { readonly type: 'text'; readonly text: string; readonly linkPreview?: boolean }
  | { readonly type: 'image'; readonly media: MediaSource; readonly caption?: string }
  | { readonly type: 'video'; readonly media: MediaSource; readonly caption?: string }
  | { readonly type: 'audio'; readonly media: MediaSource; readonly voice?: boolean }
  | {
      readonly type: 'document';
      readonly media: MediaSource;
      readonly filename: string;
      readonly caption?: string;
    }
  | { readonly type: 'sticker'; readonly media: MediaSource }
  | {
      readonly type: 'location';
      readonly latitude: number;
      readonly longitude: number;
      readonly name?: string;
      readonly address?: string;
    }
  | { readonly type: 'contact'; readonly name: string; readonly phone: string }
  | {
      readonly type: 'reaction';
      /** `providerMessageId` da mensagem que recebe a reação. */
      readonly messageId: string;
      /** Emoji da reação; string vazia remove a reação. */
      readonly emoji: string;
    };

export type OutgoingContentType = OutgoingContent['type'];

export interface OutgoingMessage {
  readonly to: Recipient;
  readonly content: OutgoingContent;
  /** `providerMessageId` da mensagem citada (resposta). */
  readonly quotedMessageId?: string;
}

/**
 * O fornecedor aceitou o envio (2xx). Ainda não é `sent` público: o `sent` só vale com o
 * eco `fromMe` (D-122.3), tratado em `apps/api/events`.
 */
export interface SendResult {
  /** Id da mensagem no fornecedor. Opaco; serve para casar o eco e os status. */
  readonly providerMessageId: string;
  /** Quando o fornecedor aceitou (ISO 8601, UTC). */
  readonly acceptedAt: string;
}

/** Operações da interface, para injeção de falha e telemetria. */
export type ProviderOperation =
  | 'create'
  | 'connect'
  | 'qr'
  | 'status'
  | 'send'
  | 'disconnect'
  | 'delete'
  /** Grupos e comunidades (`GroupProvider`, F8-06). */
  | 'groups';

/**
 * Sinal operacional que a implementação levanta sem interromper a chamada, para a API disparar o
 * alerta crítico (D-122.5). Já vem normalizado: nenhum estado ou texto do fornecedor (D-02).
 *
 * - `account_suspended`: a conta mestre no fornecedor está suspensa; nada funciona até alguém
 *   resolver no painel do fornecedor. `reason` diz se é cobrança ou decisão administrativa.
 * - `credentials_rejected`: o fornecedor recusou a credencial do Zapet (revogada ou errada).
 */
export type ProviderAlert =
  | {
      readonly kind: 'account_suspended';
      readonly operation: ProviderOperation;
      readonly reason: 'billing' | 'administrative' | 'unknown';
    }
  | { readonly kind: 'credentials_rejected'; readonly operation: ProviderOperation };

/**
 * Fornecedor de WhatsApp.
 *
 * Regras que toda implementação cumpre (verificadas pela suíte de contrato):
 * - Toda falha é um `ProviderError` com `code` do catálogo de `@zapet/contracts`.
 * - Ref desconhecida (ou apagada) dá `not_found`, exceto em `delete`, que é idempotente.
 * - `send` fora de `connected` dá `instance_disconnected`; número fora de E.164 dá
 *   `invalid_phone` sem chamar o fornecedor.
 * - `send` nunca reenvia sozinho (D-122.3): o fornecedor não tem idempotência.
 * - Conteúdo de mensagem nunca vai para log nem para a mensagem de erro (D-40).
 */
export interface Provider {
  /** Nome curto da implementação, para métricas e logs (ex.: `fake`). */
  readonly name: string;

  /** Cria a instância no fornecedor, desconectada. */
  create(): Promise<CreatedInstance>;

  /** Inicia (ou retoma) a conexão e devolve o QR e, se pedido, o código de pareamento. */
  connect(ref: string, options?: ConnectOptions): Promise<ConnectResult>;

  /** QR atual, ou `null` se a instância já está conectada. */
  qr(ref: string): Promise<QrCode | null>;

  /** Estado atual da conexão. */
  status(ref: string): Promise<InstanceStatus>;

  /** Envia uma mensagem. Exige `connected`. */
  send(ref: string, message: OutgoingMessage): Promise<SendResult>;

  /** Encerra a sessão do WhatsApp e mantém a instância (reconecta com `connect`). Idempotente. */
  disconnect(ref: string): Promise<void>;

  /** Apaga a instância de vez. Idempotente: ref inexistente conta como feito (D-122.6). */
  delete(ref: string): Promise<void>;
}
