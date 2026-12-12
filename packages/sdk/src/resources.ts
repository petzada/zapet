// Camada à mão sobre as operações geradas da OpenAPI: nomes amigáveis, auto-paginação e
// opções de idempotência/dedupe. Cada método aponta para um `operationId`; um teste confere
// que toda operação da OpenAPI tem método aqui (`RESOURCE_OPERATIONS`).
import type { HttpClient, RequestOptions } from './core.js';
import type {
  Agent,
  AgentCreateRequest,
  AgentUpdateRequest,
  ChatPicture,
  ChatPresenceRequest,
  ExportChatDataQuery,
  InboxChat,
  InboxChatDeletion,
  InboxChatExport,
  InboxContact,
  InboxMessage,
  InboxSettings,
  InboxSettingsUpdateRequest,
  Instance,
  InstanceConnect,
  InstanceConnectRequest,
  InstanceCreateRequest,
  InstanceQr,
  InstanceSettings,
  InstanceSettingsPatch,
  InstanceUpdateRequest,
  ListAgentsQuery,
  ListChatsQuery,
  ListContactsQuery,
  ListInstancesQuery,
  ListMessagesQuery,
  Media as MediaFile,
  MediaType,
  Message,
  MessageEdit,
  MessageSendRequest,
  NumberCheckList,
  NumberCheckRequest,
  OperationId,
} from './generated/openapi.js';
import { type Page, PagePromise } from './pagination.js';

export class Instances {
  constructor(private readonly http: HttpClient) {}

  /**
   * Instâncias do projeto da key, da mais nova para a mais antiga. `await` traz uma página;
   * `for await` percorre todas.
   */
  list(
    params: ListInstancesQuery = {},
    options?: RequestOptions,
  ): PagePromise<Instance, ListInstancesQuery> {
    return new PagePromise(
      (query) => this.http.call<Page<Instance>>('listInstances', { query, options }),
      params,
    );
  }

  /** Cria uma instância. Com `zp_test_`, nasce conectada no sandbox (D-26). */
  create(body: InstanceCreateRequest = {}, options?: RequestOptions): Promise<Instance> {
    return this.http.call('createInstance', { body, options });
  }

  get(instanceId: string, options?: RequestOptions): Promise<Instance> {
    return this.http.call('getInstance', { path: { instance_id: instanceId }, options });
  }

  /** Renomeia. O id não muda (D-18). */
  update(
    instanceId: string,
    body: InstanceUpdateRequest,
    options?: RequestOptions,
  ): Promise<Instance> {
    return this.http.call('updateInstance', { path: { instance_id: instanceId }, body, options });
  }

  delete(instanceId: string, options?: RequestOptions): Promise<void> {
    return this.http.call('deleteInstance', { path: { instance_id: instanceId }, options });
  }

  /** Abre a conexão e devolve o QR (e o código de pareamento, com `phone`, D-107). */
  connect(
    instanceId: string,
    body: InstanceConnectRequest = {},
    options?: RequestOptions,
  ): Promise<InstanceConnect> {
    return this.http.call('connectInstance', { path: { instance_id: instanceId }, body, options });
  }

  /** QR vigente da conexão aberta (`null` se conectada). */
  qr(instanceId: string, options?: RequestOptions): Promise<InstanceQr> {
    return this.http.call('getInstanceQr', { path: { instance_id: instanceId }, options });
  }

  /** Estado da conexão consultado agora. */
  status(instanceId: string, options?: RequestOptions): Promise<Instance> {
    return this.http.call('getInstanceStatus', { path: { instance_id: instanceId }, options });
  }

  disconnect(instanceId: string, options?: RequestOptions): Promise<Instance> {
    return this.http.call('disconnectInstance', { path: { instance_id: instanceId }, options });
  }

  /** Se a instância guarda mensagens na Inbox ou está no modo "só relay" (D-63). */
  inbox(instanceId: string, options?: RequestOptions): Promise<InboxSettings> {
    return this.http.call('getInboxSettings', { path: { instance_id: instanceId }, options });
  }

  /**
   * Liga ou desliga a Inbox. Desligada, nada é guardado e o log de entregas mascara o `data`;
   * `existing_data: 'delete'` apaga agora o que já estava guardado (sem volta).
   */
  updateInbox(
    instanceId: string,
    body: InboxSettingsUpdateRequest,
    options?: RequestOptions,
  ): Promise<InboxSettings> {
    return this.http.call('updateInboxSettings', {
      path: { instance_id: instanceId },
      body,
      options,
    });
  }

  /** Quais números têm WhatsApp, até 20, na ordem pedida (D-120). */
  checkNumbers(
    instanceId: string,
    body: NumberCheckRequest,
    options?: RequestOptions,
  ): Promise<NumberCheckList> {
    return this.http.call('checkNumbers', { path: { instance_id: instanceId }, body, options });
  }

  /** Opções da instância: recusar ligações, ignorar grupos, sempre online, ler sozinho. */
  settings(instanceId: string, options?: RequestOptions): Promise<InstanceSettings> {
    return this.http.call('getInstanceSettings', { path: { instance_id: instanceId }, options });
  }

  /** Muda só as opções enviadas e devolve todas. */
  updateSettings(
    instanceId: string,
    body: InstanceSettingsPatch,
    options?: RequestOptions,
  ): Promise<InstanceSettings> {
    return this.http.call('updateInstanceSettings', {
      path: { instance_id: instanceId },
      body,
      options,
    });
  }
}

export interface SendMessageOptions extends RequestOptions {
  /**
   * `false` desliga o dedupe de 10 s (D-47, header `Zapet-Dedupe: off`), para repetir
   * de propósito a mesma mensagem. Com `Idempotency-Key` (o padrão do SDK) o dedupe já
   * não se aplica.
   */
  dedupe?: boolean | undefined;
}

export class Messages {
  constructor(private readonly http: HttpClient) {}

  /**
   * Envia uma mensagem (D-22). Mande `to` e exatamente uma chave de tipo (`text`, `image`...).
   * O SDK manda `Idempotency-Key` e repete com a mesma key em timeout, 429 e 5xx (D-93.4).
   */
  send(
    instanceId: string,
    body: MessageSendRequest,
    options: SendMessageOptions = {},
  ): Promise<Message> {
    const { dedupe, ...rest } = options;
    const headers: Record<string, string> = dedupe === false ? { 'Zapet-Dedupe': 'off' } : {};
    return this.http.call('sendMessage', {
      path: { instance_id: instanceId },
      body,
      headers,
      options: rest,
    });
  }

  /** Troca o texto de uma mensagem de texto enviada, até 15 min depois do envio (D-120). */
  edit(
    instanceId: string,
    messageId: string,
    text: string,
    options?: RequestOptions,
  ): Promise<MessageEdit> {
    return this.http.call('editMessage', {
      path: { instance_id: instanceId, message_id: messageId },
      body: { text },
      options,
    });
  }

  /** Apaga para todos (D-120). Repetir é seguro. */
  delete(instanceId: string, messageId: string, options?: RequestOptions): Promise<void> {
    return this.http.call('deleteMessage', {
      path: { instance_id: instanceId, message_id: messageId },
      options,
    });
  }

  /**
   * Mensagens guardadas na Inbox (D-15, 90 dias), da mais nova para a mais antiga. `chat_id`
   * filtra por conversa; `since` traz só a partir de um instante. `for await` percorre todas.
   */
  list(
    instanceId: string,
    params: ListMessagesQuery = {},
    options?: RequestOptions,
  ): PagePromise<InboxMessage, ListMessagesQuery> {
    return new PagePromise(
      (query) =>
        this.http.call<Page<InboxMessage>>('listMessages', {
          path: { instance_id: instanceId },
          query,
          options,
        }),
      params,
    );
  }
}

export class Chats {
  constructor(private readonly http: HttpClient) {}

  /** Marca como lidas as mensagens recebidas na conversa (D-120). */
  markRead(instanceId: string, chatId: string, options?: RequestOptions): Promise<void> {
    return this.http.call('markChatRead', {
      path: { instance_id: instanceId, chat_id: chatId },
      options,
    });
  }

  /** Mostra "digitando…" (`typing`) ou "gravando áudio…" (`recording`) na conversa. */
  presence(
    instanceId: string,
    chatId: string,
    body: ChatPresenceRequest,
    options?: RequestOptions,
  ): Promise<void> {
    return this.http.call('sendChatPresence', {
      path: { instance_id: instanceId, chat_id: chatId },
      body,
      options,
    });
  }

  /** Foto de perfil do contato ou grupo (`url: null` sem foto). A URL expira: baixe na hora. */
  picture(instanceId: string, chatId: string, options?: RequestOptions): Promise<ChatPicture> {
    return this.http.call('getChatPicture', {
      path: { instance_id: instanceId, chat_id: chatId },
      options,
    });
  }

  /** Conversas com mensagem nos 90 dias da Inbox, da última mensagem para a mais antiga. */
  list(
    instanceId: string,
    params: ListChatsQuery = {},
    options?: RequestOptions,
  ): PagePromise<InboxChat, ListChatsQuery> {
    return new PagePromise(
      (query) =>
        this.http.call<Page<InboxChat>>('listChats', {
          path: { instance_id: instanceId },
          query,
          options,
        }),
      params,
    );
  }

  /** Tudo o que a Inbox guarda de uma conversa (LGPD, D-63), em JSON. */
  exportData(
    instanceId: string,
    chatId: string,
    options?: RequestOptions,
  ): Promise<InboxChatExport> {
    const query: ExportChatDataQuery = { format: 'json' };
    return this.http.call('exportChatData', {
      path: { instance_id: instanceId, chat_id: chatId },
      query,
      options,
    });
  }

  /** Apaga de vez os dados de uma conversa (LGPD, D-63). Não tem volta. */
  deleteData(
    instanceId: string,
    chatId: string,
    options?: RequestOptions,
  ): Promise<InboxChatDeletion> {
    return this.http.call('deleteChatData', {
      path: { instance_id: instanceId, chat_id: chatId },
      options,
    });
  }
}

export class Contacts {
  constructor(private readonly http: HttpClient) {}

  /** Contatos (pessoas) que a instância conheceu, do mais novo para o mais antigo. */
  list(
    instanceId: string,
    params: ListContactsQuery = {},
    options?: RequestOptions,
  ): PagePromise<InboxContact, ListContactsQuery> {
    return new PagePromise(
      (query) =>
        this.http.call<Page<InboxContact>>('listContacts', {
          path: { instance_id: instanceId },
          query,
          options,
        }),
      params,
    );
  }
}

export interface UploadMediaOptions extends RequestOptions {
  /** Nome do arquivo (o de um `File` é usado se não vier). */
  filename?: string | undefined;
  /** Tipo da mídia; sem ele, sai do tipo do arquivo (o que não é imagem, vídeo ou áudio é documento). */
  type?: MediaType | undefined;
}

export class Media {
  constructor(private readonly http: HttpClient) {}

  /**
   * Sobe um arquivo (D-23) e devolve o `id` para usar como `media_id` no envio. Fica 24 h.
   * Até 16 MB para foto, vídeo e áudio; até 100 MB para documento (D-129).
   */
  upload(file: Blob, options: UploadMediaOptions = {}): Promise<MediaFile> {
    const { filename, type, ...rest } = options;
    const form = new FormData();
    const name = filename ?? (file as Blob & { name?: string }).name ?? 'arquivo';
    form.set('file', file, name);
    if (type !== undefined) form.set('type', type);
    return this.http.call('uploadMedia', { body: form, options: rest });
  }

  /** Dados da mídia e uma URL assinada nova (24 h), enquanto ela estiver guardada. */
  get(mediaId: string, options?: RequestOptions): Promise<MediaFile> {
    return this.http.call('getMedia', { path: { media_id: mediaId }, options });
  }
}

export class Agents {
  constructor(private readonly http: HttpClient) {}

  /** Agentes do projeto da key, do mais novo para o mais antigo. `instance_id` filtra por número. */
  list(
    params: ListAgentsQuery = {},
    options?: RequestOptions,
  ): PagePromise<Agent, ListAgentsQuery> {
    return new PagePromise(
      (query) => this.http.call<Page<Agent>>('listAgents', { query, options }),
      params,
    );
  }

  /** Cria um agente num número, a partir de um modelo. Nasce desligado (`draft`). */
  create(body: AgentCreateRequest, options?: RequestOptions): Promise<Agent> {
    return this.http.call('createAgent', { body, options });
  }

  get(agentId: string, options?: RequestOptions): Promise<Agent> {
    return this.http.call('getAgent', { path: { agent_id: agentId }, options });
  }

  /** Ajusta campos; `{ enabled: true }` liga e `{ enabled: false }` desliga. */
  update(agentId: string, body: AgentUpdateRequest, options?: RequestOptions): Promise<Agent> {
    return this.http.call('updateAgent', { path: { agent_id: agentId }, body, options });
  }

  /** Exclui o agente. As conversas continuam na Inbox. */
  delete(agentId: string, options?: RequestOptions): Promise<void> {
    return this.http.call('deleteAgent', { path: { agent_id: agentId }, options });
  }
}

/** Método do SDK para cada operação da OpenAPI. Um teste exige que cubra todas. */
export const RESOURCE_OPERATIONS = {
  getHealth: 'zapet.health()',
  listInstances: 'zapet.instances.list()',
  createInstance: 'zapet.instances.create()',
  getInstance: 'zapet.instances.get()',
  updateInstance: 'zapet.instances.update()',
  deleteInstance: 'zapet.instances.delete()',
  connectInstance: 'zapet.instances.connect()',
  getInstanceQr: 'zapet.instances.qr()',
  getInstanceStatus: 'zapet.instances.status()',
  disconnectInstance: 'zapet.instances.disconnect()',
  sendMessage: 'zapet.messages.send()',
  editMessage: 'zapet.messages.edit()',
  deleteMessage: 'zapet.messages.delete()',
  listMessages: 'zapet.messages.list()',
  listChats: 'zapet.chats.list()',
  markChatRead: 'zapet.chats.markRead()',
  sendChatPresence: 'zapet.chats.presence()',
  getChatPicture: 'zapet.chats.picture()',
  checkNumbers: 'zapet.instances.checkNumbers()',
  getInstanceSettings: 'zapet.instances.settings()',
  updateInstanceSettings: 'zapet.instances.updateSettings()',
  listContacts: 'zapet.contacts.list()',
  exportChatData: 'zapet.chats.exportData()',
  deleteChatData: 'zapet.chats.deleteData()',
  getInboxSettings: 'zapet.instances.inbox()',
  updateInboxSettings: 'zapet.instances.updateInbox()',
  uploadMedia: 'zapet.media.upload()',
  getMedia: 'zapet.media.get()',
  listAgents: 'zapet.agents.list()',
  createAgent: 'zapet.agents.create()',
  getAgent: 'zapet.agents.get()',
  updateAgent: 'zapet.agents.update()',
  deleteAgent: 'zapet.agents.delete()',
} as const satisfies Record<OperationId, string>;
