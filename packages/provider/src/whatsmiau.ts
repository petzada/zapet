// `WhatsMiauProvider`: o adapter real da interface `Provider` (F3-01).
//
// Segue `fornecedores/wm-*.md` e `fornecedores/ALINHAMENTO.md` (W1, W2, W13, W17, W18). Tudo que
// sai daqui já está nos tipos de `types.ts`: nenhuma rota, estado, texto ou payload do fornecedor
// atravessa a interface (D-02). As mensagens de erro são internas (log e Sentry) e nunca copiam o
// corpo da resposta do fornecedor nem o conteúdo da mensagem (D-40).
//
// O que a doc do fornecedor não descreve e este adapter assume (a validar na rodada real, D-109):
// - resposta de envio com o id em `key.id` (padrão Evolution);
// - 404 para instância inexistente nas rotas além de `delete`;
// - número conectado em `ownerJid`/`wuid`/`owner`/`number` de `connectionState` ou `fetchInstances`;
// - `connect` de instância já conectada com `connected: true` ou sem `base64`;
// - `?number=` na query de `connect` para o código de pareamento.
// Operações além do envio (F3-11, D-120), sem resposta documentada (`wm-messages-chat.md` §3):
// - `remoteJid`/`participant` como JID completo (a descrição diz JID; um exemplo usa só o número);
// - `whatsappNumbers` devolve uma lista `{ exists, jid, number }` (padrão Evolution);
// - `sendPresence` pode segurar a resposta durante o `delay`: o timeout cresce junto;
// - 2xx sem corpo útil em editar, apagar, ler, presença e opções conta como feito.
import { ProviderError } from './errors.js';
import {
  assertDisappearing,
  assertGroupName,
  assertInviteCode,
  assertMembers,
  assertPicture,
  type CreateGroupInput,
  type DisappearingSeconds,
  type GroupAccess,
  type GroupInfo,
  type GroupInviteInfo,
  type GroupParticipantInfo,
  type GroupPictureInput,
  type GroupProvider,
  type GroupSettingsChange,
  type JoinRequestInfo,
  type ParticipantAction,
} from './groups.js';
import type {
  ConnectOptions,
  ConnectResult,
  CreatedInstance,
  InstanceOptions,
  InstanceState,
  InstanceStatus,
  MessageKey,
  NumberCheck,
  OutgoingMessage,
  Presence,
  Provider,
  ProviderAlert,
  ProviderOperation,
  QrCode,
  Recipient,
  SendResult,
} from './types.js';
import { type RandomBytes, ulid } from './ulid.js';
import {
  assertDeletable,
  assertEditText,
  assertMessageKey,
  assertOptions,
  assertOutgoingMessage,
  assertPhones,
  assertPresence,
  assertReadable,
  assertRecipient,
  isE164,
} from './validation.js';
import {
  groupAddressOf,
  groupInfoOf,
  groupListOf,
  inviteCodeOf,
  inviteInfoOf,
  joinedAddressOf,
  joinRequestsOf,
  participantsOf,
} from './whatsmiau-groups.js';

export const WHATSMIAU_BASE_URL = 'https://api.whatsmiau.dev/v2';
const DEFAULT_TIMEOUT_MS = 15_000;

/**
 * Header com o segredo do `apps/ingress` (D-122.2). O fornecedor não assina webhooks: ele repete
 * este header em toda entrega, e o ingress recusa o que chegar sem ele.
 */
export const INGRESS_SECRET_HEADER = 'x-zapet-ingress-secret';

/** Tamanho mínimo do segredo do ingress (bytes de texto). */
const MIN_INGRESS_SECRET_LENGTH = 32;

/**
 * Lista completa de eventos documentados (`wm-webhooks.md` §4). Sem a lista, o fornecedor não
 * entrega nada (W2), então toda instância nasce com todos (D-122.2).
 */
export const WHATSMIAU_WEBHOOK_EVENTS = [
  'messages.upsert',
  'messages.edited',
  'messages.undecryptable',
  'messages.update',
  'messages.set',
  'connection.update',
  'contacts.upsert',
  'messages.delete',
  'group-participants.update',
  'call',
] as const;

/** `instanceName` que o Zapet cria: `zp_<ulid>`, 29 caracteres (W1, D-122.1). */
const INSTANCE_NAME = /^zp_[0-7][0-9A-HJKMNP-TV-Z]{25}$/;

/** Novas tentativas do `delete` quando o fornecedor responde 502 (D-122.6). */
const DELETE_RETRY_PAUSES_MS = [500, 1_500] as const;

const PNG_DATA_URI = /^data:image\/png;base64,[A-Za-z0-9+/]+=*$/;
const BASE64 = /^[A-Za-z0-9+/]+=*$/;

export interface WhatsMiauOptions {
  /** `WHATSMIAU_API_KEY`: chave da conta mestre. Só do ambiente (D-110). */
  readonly apiKey: string;
  /** `WHATSMIAU_INGRESS_URL`: URL https pública do `apps/ingress`. */
  readonly ingressUrl: string;
  /** `WHATSMIAU_INGRESS_SECRET`: segredo que o ingress confere em `INGRESS_SECRET_HEADER`. */
  readonly ingressSecret: string;
  /** `WHATSMIAU_API_URL`, opcional. Padrão: `WHATSMIAU_BASE_URL`. */
  readonly baseUrl?: string | undefined;
  readonly fetch?: typeof fetch;
  readonly timeoutMs?: number;
  /** Sinal para o alerta crítico (conta suspensa, credencial recusada). Nunca lança. */
  readonly onAlert?: (alert: ProviderAlert) => void;
  /** Para testes. */
  readonly now?: () => number;
  readonly random?: RandomBytes;
  readonly wait?: (ms: number) => Promise<void>;
}

type Method = 'GET' | 'POST' | 'PUT' | 'DELETE';

interface RequestOptions {
  readonly body?: unknown;
  readonly accept?: string;
  /** Status que voltam para quem chamou em vez de virar erro. */
  readonly pass?: readonly number[];
  /** Timeout desta chamada, se diferente do padrão. */
  readonly timeoutMs?: number;
}

type Json = Record<string, unknown>;

export class WhatsMiauProvider implements Provider, GroupProvider {
  readonly name = 'whatsmiau';

  readonly #apiKey: string;
  readonly #ingressUrl: string;
  readonly #ingressSecret: string;
  readonly #baseUrl: string;
  readonly #fetch: typeof fetch;
  readonly #timeoutMs: number;
  readonly #onAlert: ((alert: ProviderAlert) => void) | undefined;
  readonly #now: () => number;
  readonly #random: RandomBytes | undefined;
  readonly #wait: (ms: number) => Promise<void>;

  constructor(options: WhatsMiauOptions) {
    const apiKey = options.apiKey.trim();
    if (!apiKey) throw new TypeError('Chave do fornecedor ausente.');
    if (!/^https:\/\/[^\s/?#@]+(?:\/\S*)?$/i.test(options.ingressUrl)) {
      // O fornecedor só aceita URL https pública (W2) e exige https para mandar headers.
      throw new TypeError('URL do ingress precisa ser https.');
    }
    if (new URL(options.ingressUrl).pathname === '/') {
      // Sem o caminho, o ingress responde 404 e todo evento se perde em silêncio.
      throw new TypeError('URL do ingress precisa do caminho do webhook.');
    }
    if (options.ingressSecret.length < MIN_INGRESS_SECRET_LENGTH) {
      throw new TypeError(
        `Segredo do ingress precisa de ao menos ${MIN_INGRESS_SECRET_LENGTH} caracteres.`,
      );
    }
    this.#apiKey = apiKey;
    this.#ingressUrl = options.ingressUrl;
    this.#ingressSecret = options.ingressSecret;
    this.#baseUrl = (options.baseUrl?.trim() || WHATSMIAU_BASE_URL).replace(/\/+$/, '');
    this.#fetch = options.fetch ?? ((...args) => fetch(...args));
    this.#timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.#onAlert = options.onAlert;
    this.#now = options.now ?? Date.now;
    this.#random = options.random;
    this.#wait = options.wait ?? ((ms) => new Promise((done) => setTimeout(done, ms)));
  }

  async create(): Promise<CreatedInstance> {
    const ref = `zp_${ulid(this.#now(), this.#random)}`;
    const response = await this.#request('create', 'POST', '/instance/create', {
      body: {
        instanceName: ref,
        // Inbox sem histórico anterior (D-118): só pode ser definido aqui (W13).
        syncFullHistory: false,
        webhook: this.#webhook(),
      },
    });
    const body = await readJson(response, 'create');
    const state = mapState(body.state);
    // Recém-criada nunca está conectada: um `open` aqui seria leitura errada da resposta.
    return { ref, state: state === null || state === 'connected' ? 'disconnected' : state };
  }

  async connect(ref: string, options: ConnectOptions = {}): Promise<ConnectResult> {
    if (options.phone !== undefined && !isE164(options.phone)) {
      throw new ProviderError('invalid_phone', 'Número do pareamento fora do formato E.164.');
    }
    const name = instanceName(ref);
    await this.#syncWebhook(name);
    const query = options.phone === undefined ? '' : `?number=${options.phone.slice(1)}`;
    const response = await this.#request('connect', 'GET', `/instance/connect/${name}${query}`);
    const body = await readJson(response, 'connect');
    if (body.connected === true) return connectedResult();

    const qr = pngDataUri(body.base64);
    if (qr === null) {
      // Sem QR e sem `connected`: só aceita se a instância de fato estiver conectada.
      const status = await this.status(ref);
      if (status.state === 'connected') return connectedResult();
      throw new ProviderError('provider_unavailable', 'Conexão iniciada sem QR.', {
        retryAfter: 5,
      });
    }
    const pairingCode = options.phone === undefined ? null : normalizePairingCode(body.pairingCode);
    return { state: 'awaiting_scan', qr: { image: qr }, pairingCode };
  }

  async qr(ref: string): Promise<QrCode | null> {
    const status = await this.status(ref);
    // Só busca a imagem com a conexão aberta esperando leitura: fora disso não há QR, e a
    // chamada não deve abrir uma sessão nova sem `connect`.
    if (status.state !== 'awaiting_scan' && status.state !== 'connecting') return null;
    const response = await this.#request(
      'qr',
      'GET',
      `/instance/connect/${instanceName(ref)}/image`,
      { accept: 'image/png', pass: [204] },
    );
    if (response.status === 204) return null;
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.length === 0) return null;
    return { image: `data:image/png;base64,${toBase64(bytes)}` };
  }

  async status(ref: string): Promise<InstanceStatus> {
    const name = instanceName(ref);
    const response = await this.#request('status', 'GET', `/instance/connectionState/${name}`);
    const body = await readJson(response, 'status');
    if (body.suspended === true) {
      this.#alert({
        kind: 'account_suspended',
        operation: 'status',
        reason: suspensionReason(body.suspension_reason),
      });
      return { state: 'disconnected', phone: null };
    }
    const state = mapState(body.state ?? asJson(body.instance)?.state) ?? 'disconnected';
    if (state !== 'connected') return { state, phone: null };
    const phone = phoneFrom(body) ?? (await this.#phoneFromList(name));
    return { state, phone };
  }

  async send(ref: string, message: OutgoingMessage): Promise<SendResult> {
    assertOutgoingMessage(message);
    const name = instanceName(ref);
    const status = await this.status(ref);
    if (status.state !== 'connected') {
      throw new ProviderError('instance_disconnected', `Instância ${ref} não está conectada.`);
    }
    const { path, body } = sendRequest(message);
    // Uma tentativa só: o fornecedor não tem idempotência e repetir duplicaria a mensagem
    // (D-122.3). Quem decide o que fazer com a falha é a API.
    const response = await this.#request('send', 'POST', `${path}/${name}`, { body });
    const sent = await readJson(response, 'send');
    const providerMessageId = messageIdFrom(sent);
    if (providerMessageId === null) {
      throw new ProviderError(
        'provider_unavailable',
        'Envio aceito sem id de mensagem: resultado incerto, não reenviar.',
      );
    }
    return { providerMessageId, acceptedAt: new Date(this.#now()).toISOString() };
  }

  async disconnect(ref: string): Promise<void> {
    const name = instanceName(ref);
    const status = await this.status(ref);
    if (status.state === 'disconnected') return;
    try {
      await this.#request('disconnect', 'DELETE', `/instance/logout/${name}`);
    } catch (error) {
      // Corrida com uma queda do lado do celular: se já caiu, o objetivo foi atingido.
      if (error instanceof ProviderError && error.code !== 'not_found') {
        const again = await this.status(ref);
        if (again.state === 'disconnected') return;
      }
      throw error;
    }
  }

  async delete(ref: string): Promise<void> {
    // Ref que o Zapet nunca criou não existe no fornecedor: nada a apagar.
    if (!INSTANCE_NAME.test(ref)) return;
    for (let attempt = 0; ; attempt++) {
      const response = await this.#request('delete', 'DELETE', `/instance/delete/${ref}`, {
        // 404: já não existe; 409: exclusão em andamento; 502: o fornecedor guardou o registro
        // para nova tentativa (W17, D-122.6).
        pass: [404, 409, 502],
      });
      if (response.status !== 502) return;
      const pause = DELETE_RETRY_PAUSES_MS[attempt];
      if (pause === undefined) {
        throw new ProviderError('provider_unavailable', 'Exclusão não confirmada; repetir.', {
          retryAfter: 30,
        });
      }
      await this.#wait(pause);
    }
  }

  // ---- Operações além do envio (F3-11, D-120; `wm-messages-chat.md` §3 e `wm-instances.md` §6)

  async editText(ref: string, message: MessageKey, text: string): Promise<void> {
    assertMessageKey(message);
    assertEditText(text);
    if (!message.fromMe) {
      throw new ProviderError('validation_failed', 'Só a mensagem da própria instância é editada.');
    }
    const name = await this.#online(ref);
    await this.#request('edit', 'POST', `/chat/updateMessage/${name}`, {
      body: {
        number: number(message.chat),
        text,
        key: { remoteJid: jid(message.chat), id: message.providerMessageId, fromMe: true },
      },
    });
  }

  async deleteForEveryone(ref: string, message: MessageKey): Promise<void> {
    assertDeletable(message);
    const name = await this.#online(ref);
    // DELETE com corpo JSON (§3.7): o `fetch` manda o corpo no DELETE.
    await this.#request('revoke', 'DELETE', `/chat/deleteMessageForEveryone/${name}`, {
      body: {
        id: message.providerMessageId,
        remoteJid: jid(message.chat),
        fromMe: message.fromMe,
        ...(message.sender === undefined ? {} : { participant: jid(message.sender) }),
      },
    });
  }

  async markRead(ref: string, messages: readonly MessageKey[]): Promise<void> {
    assertReadable(messages);
    const name = await this.#online(ref);
    await this.#request('read', 'POST', `/chat/markMessageAsRead/${name}`, {
      body: {
        readMessages: messages.map((message) => ({
          remoteJid: jid(message.chat),
          id: message.providerMessageId,
          ...(message.sender === undefined ? {} : { sender: jid(message.sender) }),
        })),
      },
    });
  }

  async sendPresence(ref: string, to: Recipient, presence: Presence): Promise<void> {
    assertRecipient(to);
    assertPresence(presence);
    const name = await this.#online(ref);
    // "Gravando" é `composing` com `type: audio` (§3.2).
    await this.#request('presence', 'POST', `/chat/sendPresence/${name}`, {
      body: {
        number: number(to),
        presence: 'composing',
        type: presence.kind === 'recording' ? 'audio' : 'text',
        delay: presence.durationMs,
      },
      timeoutMs: this.#timeoutMs + presence.durationMs,
    });
  }

  async checkNumbers(ref: string, phones: readonly string[]): Promise<NumberCheck[]> {
    assertPhones(phones);
    const name = await this.#online(ref);
    const response = await this.#request('check', 'POST', `/chat/whatsappNumbers/${name}`, {
      body: { numbers: phones.map((phone) => phone.slice(1)) },
    });
    const body: unknown = await response.json().catch(() => null);
    const list = numberListOf(body);
    if (list === null) {
      throw new ProviderError(
        'provider_unavailable',
        `Verificação de números sem lista: ${shapeOf(body)}.`,
      );
    }
    const items = list.map(asJson);
    return phones.map((phone, index) => {
      const digits = phone.slice(1);
      const item =
        items.find((entry) => entry !== null && digitsOf(entry.number) === digits) ??
        (items.length === phones.length ? items[index] : null) ??
        null;
      const exists = item?.exists === true;
      return {
        phone,
        exists,
        whatsappPhone: exists && item ? (phoneFromJid(item.jid) ?? phone) : null,
      };
    });
  }

  async profilePicture(ref: string, to: Recipient): Promise<string | null> {
    assertRecipient(to);
    const name = await this.#online(ref);
    const response = await this.#request(
      'picture',
      'POST',
      `/chat/fetchProfilePictureUrl/${name}`,
      {
        body: { number: 'phone' in to ? to.phone.slice(1) : to.address },
      },
    );
    const body = await readJson(response, 'picture');
    const url = body.profilePictureUrl ?? asJson(body.data)?.profilePictureUrl;
    // Só URL https vai adiante; qualquer outra coisa conta como "sem foto".
    return typeof url === 'string' && /^https:\/\/\S+$/i.test(url) ? url : null;
  }

  async updateOptions(ref: string, options: Partial<InstanceOptions>): Promise<void> {
    assertOptions(options);
    const name = instanceName(ref);
    const body: Json = {
      ...flag('rejectCall', options.rejectCalls),
      ...flag('groupsIgnore', options.ignoreGroups),
      ...flag('alwaysOnline', options.alwaysOnline),
      ...flag('readMessages', options.autoRead),
      // `""` remove a mensagem (§6).
      ...(options.rejectCallMessage === undefined
        ? {}
        : { msgCall: options.rejectCallMessage ?? '' }),
    };
    if (Object.keys(body).length === 0) return;
    await this.#request('settings', 'PUT', `/instance/update/${name}`, { body });
  }

  // ---- Grupos e comunidades (`GroupProvider`, F8-06, wm-outros.md §1 e §2) ----
  //
  // Toda operação confere `connected` antes (como o envio): fora disso, `instance_disconnected`
  // sem chamar a rota de grupo. Nenhuma é repetida sozinha (criar duas vezes cria dois grupos).

  async listGroups(
    ref: string,
    options: { readonly participants?: boolean } = {},
  ): Promise<GroupInfo[]> {
    const name = await this.#online(ref);
    const flag = options.participants === true ? 'true' : 'false';
    return groupListOf(
      await this.#groups('GET', `/group/fetchAllGroups/${name}?getParticipants=${flag}`),
    );
  }

  async createGroup(ref: string, input: CreateGroupInput): Promise<GroupInfo> {
    assertGroupName(input.name);
    assertMembers(input.participants);
    const name = await this.#online(ref);
    const body = await this.#groups('POST', `/group/create/${name}`, {
      subject: input.name.trim(),
      ...(input.description ? { description: input.description } : {}),
      ...(input.participants?.length ? { participants: input.participants.map(member) } : {}),
      ...(input.admins === undefined ? {} : { promoteParticipants: input.admins }),
    });
    return created(groupInfoOf(body, { name: input.name.trim() }));
  }

  async getGroup(ref: string, group: string): Promise<GroupInfo> {
    const jid = groupJid(group);
    const name = await this.#online(ref);
    const info = groupInfoOf(
      await this.#groups(
        'GET',
        `/group/findGroupInfos/${name}?groupJid=${encodeURIComponent(jid)}`,
      ),
      { address: jid },
    );
    if (!info) throw new ProviderError('provider_unavailable', 'Grupo sem metadados na resposta.');
    return info;
  }

  async setGroupName(ref: string, group: string, subject: string): Promise<void> {
    assertGroupName(subject);
    const jid = groupJid(group);
    const name = await this.#online(ref);
    await this.#groups('POST', `/group/updateGroupSubject/${name}`, {
      groupJid: jid,
      subject: subject.trim(),
    });
  }

  async setGroupDescription(ref: string, group: string, description: string): Promise<void> {
    const jid = groupJid(group);
    const name = await this.#online(ref);
    await this.#groups('POST', `/group/updateGroupDescription/${name}`, {
      groupJid: jid,
      description,
    });
  }

  async setGroupPicture(ref: string, group: string, picture: GroupPictureInput): Promise<void> {
    assertPicture(picture);
    const jid = groupJid(group);
    const name = await this.#online(ref);
    await this.#groups('POST', `/group/updateGroupPicture/${name}`, {
      groupJid: jid,
      image: 'url' in picture ? picture.url : picture.base64,
    });
  }

  async setGroupSettings(ref: string, group: string, change: GroupSettingsChange): Promise<void> {
    const jid = groupJid(group);
    const name = await this.#online(ref);
    if (change.sendMessages !== undefined) {
      await this.#groups('POST', `/group/updateSetting/${name}`, {
        groupJid: jid,
        action: change.sendMessages === 'admins' ? 'announcement' : 'not_announcement',
      });
    }
    if (change.editInfo !== undefined) {
      await this.#groups('POST', `/group/updateSetting/${name}`, {
        groupJid: jid,
        action: change.editInfo === 'admins' ? 'locked' : 'unlocked',
      });
    }
    if (change.addMembers !== undefined) {
      await this.#groups('POST', `/group/setMemberAddMode/${name}`, {
        groupJid: jid,
        mode: change.addMembers === 'admins' ? 'admin_add' : 'all_member_add',
      });
    }
  }

  async setDisappearing(ref: string, group: string, seconds: DisappearingSeconds): Promise<void> {
    assertDisappearing(seconds);
    const jid = groupJid(group);
    const name = await this.#online(ref);
    await this.#groups('POST', `/group/toggleEphemeral/${name}`, {
      groupJid: jid,
      expiration: seconds,
    });
  }

  async groupParticipants(ref: string, group: string): Promise<GroupParticipantInfo[]> {
    const jid = groupJid(group);
    const name = await this.#online(ref);
    return participantsOf(
      await this.#groups('GET', `/group/participants/${name}?groupJid=${encodeURIComponent(jid)}`),
    );
  }

  async updateParticipants(
    ref: string,
    group: string,
    action: ParticipantAction,
    participants: readonly Recipient[],
  ): Promise<void> {
    assertMembers(participants);
    if (participants.length === 0) return;
    const jid = groupJid(group);
    const name = await this.#online(ref);
    await this.#groups('POST', `/group/updateParticipant/${name}`, {
      groupJid: jid,
      action,
      participants: participants.map(member),
    });
  }

  async inviteCode(ref: string, group: string): Promise<string> {
    const jid = groupJid(group);
    const name = await this.#online(ref);
    const code = inviteCodeOf(
      await this.#groups('GET', `/group/inviteCode/${name}?groupJid=${encodeURIComponent(jid)}`),
    );
    if (!code) throw new ProviderError('provider_unavailable', 'Convite sem código na resposta.');
    return code;
  }

  async revokeInvite(ref: string, group: string): Promise<string> {
    const jid = groupJid(group);
    const name = await this.#online(ref);
    const code = inviteCodeOf(
      await this.#groups('POST', `/group/revokeInviteCode/${name}`, { groupJid: jid }),
    );
    // A doc diz que gera outro, mas não mostra a resposta: sem código nela, lê o atual.
    return code ?? this.inviteCode(ref, group);
  }

  async inviteInfo(ref: string, code: string): Promise<GroupInviteInfo> {
    assertInviteCode(code);
    const name = await this.#online(ref);
    return inviteInfoOf(await this.#groups('GET', `/group/inviteInfo/${name}?inviteCode=${code}`));
  }

  async acceptInvite(ref: string, code: string): Promise<string> {
    assertInviteCode(code);
    const name = await this.#online(ref);
    // GET com efeito colateral (doc): uma chamada só.
    const joined = joinedAddressOf(
      await this.#groups('GET', `/group/acceptInviteCode/${name}?inviteCode=${code}`),
    );
    if (joined) return joined;
    // Entrou, mas a resposta não disse onde: o convite ainda aponta para o grupo.
    const info = groupInfoOf(
      await this.#groups('GET', `/group/inviteInfo/${name}?inviteCode=${code}`),
    );
    if (!info) throw new ProviderError('provider_unavailable', 'Entrada sem o id do grupo.');
    return info.address;
  }

  async leaveGroup(ref: string, group: string): Promise<void> {
    const jid = groupJid(group);
    const name = await this.#online(ref);
    await this.#groups('DELETE', `/group/leaveGroup/${name}?groupJid=${encodeURIComponent(jid)}`);
  }

  async createCommunity(
    ref: string,
    input: { readonly name: string; readonly description?: string },
  ): Promise<GroupInfo> {
    assertGroupName(input.name);
    const name = await this.#online(ref);
    const body = await this.#groups('POST', `/community/create/${name}`, {
      subject: input.name.trim(),
      ...(input.description ? { description: input.description } : {}),
    });
    const info = created(groupInfoOf(body, { name: input.name.trim(), isCommunity: true }));
    return { ...info, isCommunity: true };
  }

  async createCommunityGroup(
    ref: string,
    community: string,
    input: { readonly name: string; readonly participants?: readonly Recipient[] },
  ): Promise<GroupInfo> {
    assertGroupName(input.name);
    assertMembers(input.participants);
    const parent = groupJid(community);
    const name = await this.#online(ref);
    const body = await this.#groups('POST', `/community/createSubGroup/${name}`, {
      subject: input.name.trim(),
      parentJid: parent,
      ...(input.participants?.length ? { participants: input.participants.map(member) } : {}),
    });
    const info = created(groupInfoOf(body, { name: input.name.trim() }));
    return { ...info, communityAddress: info.communityAddress ?? parent };
  }

  async linkGroup(ref: string, community: string, group: string): Promise<void> {
    const body = { parentJid: groupJid(community), childJid: groupJid(group) };
    const name = await this.#online(ref);
    await this.#groups('POST', `/community/linkGroup/${name}`, body);
  }

  async unlinkGroup(ref: string, community: string, group: string): Promise<void> {
    const body = { parentJid: groupJid(community), childJid: groupJid(group) };
    const name = await this.#online(ref);
    await this.#groups('POST', `/community/unlinkGroup/${name}`, body);
  }

  async communityGroups(ref: string, community: string): Promise<GroupInfo[]> {
    const jid = groupJid(community);
    const name = await this.#online(ref);
    const list = groupListOf(
      await this.#groups(
        'GET',
        `/community/subGroups/${name}?communityJid=${encodeURIComponent(jid)}`,
      ),
    );
    return list.map((info) => ({ ...info, communityAddress: info.communityAddress ?? jid }));
  }

  async setJoinApproval(ref: string, community: string, enabled: boolean): Promise<void> {
    const jid = groupJid(community);
    const name = await this.#online(ref);
    await this.#groups('POST', `/community/setJoinApprovalMode/${name}`, {
      communityJid: jid,
      mode: enabled,
    });
  }

  async setCommunityAddGroups(ref: string, community: string, access: GroupAccess): Promise<void> {
    const jid = groupJid(community);
    const name = await this.#online(ref);
    await this.#groups('POST', `/community/setGroupAddMode/${name}`, {
      communityJid: jid,
      mode: access === 'admins' ? 'admin_add' : 'all_member_add',
    });
  }

  async joinRequests(ref: string, community: string): Promise<JoinRequestInfo[]> {
    const jid = groupJid(community);
    const name = await this.#online(ref);
    return joinRequestsOf(
      await this.#groups(
        'GET',
        `/community/requestParticipants/${name}?communityJid=${encodeURIComponent(jid)}`,
      ),
    );
  }

  async answerJoinRequests(
    ref: string,
    community: string,
    action: 'approve' | 'reject',
    participants?: readonly string[],
  ): Promise<void> {
    const jid = groupJid(community);
    const name = await this.#online(ref);
    await this.#groups('POST', `/community/requestParticipants/update/${name}`, {
      communityJid: jid,
      action,
      ...(participants === undefined ? {} : { participants: [...participants] }),
    });
  }

  /** Nome da instância, conferida `connected` agora. */
  async #online(ref: string): Promise<string> {
    const name = instanceName(ref);
    const status = await this.status(ref);
    if (status.state !== 'connected') {
      throw new ProviderError('instance_disconnected', `Instância ${ref} não está conectada.`);
    }
    return name;
  }

  /** Chamada de grupo: corpo JSON (objeto ou lista), ou `null` se vazio. */
  async #groups(method: Method, path: string, body?: Json): Promise<unknown> {
    const response = await this.#request(
      'groups',
      method,
      path,
      body === undefined ? {} : { body },
    );
    const raw = await response.text().catch(() => '');
    if (raw.trim() === '') return null;
    try {
      return JSON.parse(raw) as unknown;
    } catch {
      throw new ProviderError(
        'provider_unavailable',
        'Resposta do fornecedor não é JSON (groups).',
      );
    }
  }

  // ---- HTTP ----

  #webhook(): Json {
    return {
      enabled: true,
      url: this.#ingressUrl,
      headers: { [INGRESS_SECRET_HEADER]: this.#ingressSecret },
      events: [...WHATSMIAU_WEBHOOK_EVENTS],
      base64: false,
    };
  }

  /**
   * Regrava o webhook da instância antes de conectar: quem foi criada com URL ou segredo antigo
   * volta a entregar eventos sem precisar ser recriada. A criação já grava o webhook, então uma
   * falha aqui não impede a conexão (se o fornecedor estiver fora, o `connect` seguinte falha).
   */
  async #syncWebhook(name: string): Promise<void> {
    try {
      await this.#request('connect', 'POST', `/webhook/set/${name}`, {
        body: { webhook: this.#webhook() },
      });
    } catch (error) {
      if (!(error instanceof ProviderError)) throw error;
    }
  }

  async #request(
    operation: ProviderOperation,
    method: Method,
    path: string,
    options: RequestOptions = {},
  ): Promise<Response> {
    let response: Response;
    try {
      response = await this.#fetch(`${this.#baseUrl}${path}`, {
        method,
        headers: {
          apikey: this.#apiKey,
          Accept: options.accept ?? 'application/json',
          ...(options.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        },
        ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
        signal: AbortSignal.timeout(options.timeoutMs ?? this.#timeoutMs),
      });
    } catch (error) {
      // Rede ou tempo esgotado. Num `send`, a mensagem pode ter saído: nunca repetir sozinho.
      throw new ProviderError(
        'provider_unavailable',
        operation === 'send'
          ? 'Fornecedor sem resposta no envio: resultado incerto, não reenviar.'
          : `Fornecedor sem resposta (${operation}).`,
        { retryAfter: 5, cause: error },
      );
    }
    if (response.ok || options.pass?.includes(response.status)) return response;
    throw await this.#failure(operation, response);
  }

  /** Erro do catálogo para uma resposta de erro. Nunca copia o corpo (D-02). */
  async #failure(operation: ProviderOperation, response: Response): Promise<ProviderError> {
    const status = response.status;
    const where = `${operation}, HTTP ${status}`;
    if (operation === 'groups' && (status === 401 || status === 403)) {
      // A instância respondeu `connected` logo antes, então a credencial vale: aqui é o WhatsApp
      // recusando a operação (ex.: o número não é admin do grupo). Sem alerta de credencial.
      return new ProviderError('validation_failed', `WhatsApp recusou a operação (${where}).`);
    }
    switch (true) {
      case status === 404:
        return new ProviderError(
          'not_found',
          operation === 'groups'
            ? `Grupo, comunidade ou convite não existe no fornecedor (${where}).`
            : `Instância não existe no fornecedor (${where}).`,
        );
      case status === 400 || status === 413 || status === 422:
        return new ProviderError('validation_failed', `Fornecedor recusou o pedido (${where}).`);
      case status === 401 || status === 403:
        this.#alert({ kind: 'credentials_rejected', operation });
        return new ProviderError('provider_unavailable', `Credencial recusada (${where}).`, {
          retryAfter: 60,
        });
      case status === 423: {
        // Conta mestre suspensa (W18, D-122.5): 503 para o cliente + alerta crítico.
        const body = asJson(await response.json().catch(() => null));
        this.#alert({
          kind: 'account_suspended',
          operation,
          reason: suspensionReason(body?.suspension_reason),
        });
        return new ProviderError(
          'provider_unavailable',
          `Conta no fornecedor suspensa (${where}).`,
          {
            retryAfter: 300,
          },
        );
      }
      case status === 429:
        return new ProviderError('rate_limited', `Fornecedor pediu para esperar (${where}).`, {
          retryAfter: retryAfter(response.headers.get('retry-after')) ?? 5,
        });
      default:
        return new ProviderError('provider_unavailable', `Fornecedor falhou (${where}).`, {
          retryAfter: status >= 500 ? 30 : 5,
        });
    }
  }

  async #phoneFromList(name: string): Promise<string | null> {
    const response = await this.#request('status', 'GET', '/instance/fetchInstances');
    const body: unknown = await response.json().catch(() => null);
    const list = Array.isArray(body) ? body : asJson(body)?.data;
    if (!Array.isArray(list)) return null;
    for (const item of list) {
      const entry = asJson(item);
      if (entry === null) continue;
      const nested = asJson(entry.instance);
      if (entry.id === name || entry.instanceName === name || nested?.instanceName === name) {
        return phoneFrom(entry);
      }
    }
    return null;
  }

  #alert(alert: ProviderAlert): void {
    try {
      this.#onAlert?.(alert);
    } catch {
      // O alerta é melhor esforço: nunca derruba a operação.
    }
  }
}

// ---- Configuração pelo ambiente ----

/** Nomes exatos dos secrets/vars do Worker (D-110: nunca no código). */
export interface WhatsMiauEnv {
  readonly WHATSMIAU_API_KEY?: string | undefined;
  readonly WHATSMIAU_INGRESS_URL?: string | undefined;
  readonly WHATSMIAU_INGRESS_SECRET?: string | undefined;
  readonly WHATSMIAU_API_URL?: string | undefined;
}

export function whatsMiauFromEnv(
  env: WhatsMiauEnv,
  extra: Pick<WhatsMiauOptions, 'onAlert' | 'fetch'> = {},
): WhatsMiauProvider {
  const apiKey = env.WHATSMIAU_API_KEY?.trim();
  const ingressUrl = env.WHATSMIAU_INGRESS_URL?.trim();
  const ingressSecret = env.WHATSMIAU_INGRESS_SECRET?.trim();
  if (!apiKey || !ingressUrl || !ingressSecret) {
    throw new ProviderError('provider_unavailable', 'Fornecedor não configurado no ambiente.');
  }
  return new WhatsMiauProvider({
    apiKey,
    ingressUrl,
    ingressSecret,
    baseUrl: env.WHATSMIAU_API_URL,
    ...extra,
  });
}

// ---- Tradução (só aqui o fornecedor existe) ----

function connectedResult(): ConnectResult {
  return { state: 'connected', qr: null, pairingCode: null };
}

/** Ref que não segue `zp_<ulid>` nunca foi criada pelo Zapet: `not_found` sem ir à rede. */
function instanceName(ref: string): string {
  if (!INSTANCE_NAME.test(ref)) {
    throw new ProviderError('not_found', `Instância ${ref} não existe no provider.`);
  }
  return ref;
}

/** Estados do fornecedor: `connectionState` (`closed`) e `connection.update` (`close`). */
function mapState(raw: unknown): InstanceState | null {
  switch (raw) {
    case 'open':
      return 'connected';
    case 'connecting':
      return 'connecting';
    case 'qr-code':
    case 'qrcode':
      return 'awaiting_scan';
    case 'closed':
    case 'close':
      return 'disconnected';
    default:
      return null;
  }
}

function suspensionReason(raw: unknown): 'billing' | 'administrative' | 'unknown' {
  if (raw === 'administrative') return 'administrative';
  if (typeof raw === 'string' && raw.startsWith('billing')) return 'billing';
  return 'unknown';
}

function pngDataUri(raw: unknown): string | null {
  if (typeof raw !== 'string' || raw === '') return null;
  if (PNG_DATA_URI.test(raw)) return raw;
  return BASE64.test(raw) ? `data:image/png;base64,${raw}` : null;
}

/** `ABCD1234` ou `abcd-1234` viram `ABCD-1234`; formato desconhecido fica como veio. */
function normalizePairingCode(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const compact = raw.replace(/[^A-Za-z0-9]/g, '').toUpperCase();
  if (compact.length === 8) return `${compact.slice(0, 4)}-${compact.slice(4)}`;
  return compact === '' ? null : raw.trim();
}

/** Número em E.164 a partir de um JID (`5511...@s.whatsapp.net`, `5511...:12@...`) ou dígitos. */
function phoneFrom(source: Json): string | null {
  const nested = asJson(source.instance);
  for (const holder of [source, nested]) {
    if (holder === null) continue;
    for (const field of ['ownerJid', 'wuid', 'owner', 'number', 'phone']) {
      const value = holder[field];
      if (typeof value !== 'string' || value.includes('@lid')) continue;
      const digits = value.split(/[@:]/)[0]?.replace(/^\+/, '') ?? '';
      const phone = `+${digits}`;
      if (/^\d+$/.test(digits) && isE164(phone)) return phone;
    }
  }
  return null;
}

/**
 * Itens da checagem de números. A doc não mostra o formato (§3.4); em produção vem dentro de
 * `response`. Vale a lista em qualquer nível, o item solto ou um mapa por número. Só conta o que
 * traz `exists` booleano: sem ele, `null`, para nunca responder "não tem WhatsApp" por engano.
 */
function numberListOf(body: unknown, depth = 0): unknown[] | null {
  if (typeof body === 'string' && depth <= 3 && /^\s*[[{]/.test(body)) {
    // JSON dentro de um campo de texto.
    try {
      return numberListOf(JSON.parse(body), depth + 1);
    } catch {
      return null;
    }
  }
  if (Array.isArray(body)) {
    const readable = body.length > 0 && body.every((i) => typeof asJson(i)?.exists === 'boolean');
    return readable ? body : null;
  }
  const json = asJson(body);
  if (json === null || depth > 3) return null;
  if (typeof json.exists === 'boolean') return [json];
  const entries = Object.entries(json);
  if (entries.length > 0 && entries.every(([key]) => /^\d{8,15}(?:@\S+)?$/.test(key))) {
    return numberListOf(
      entries.map(([number, value]) =>
        typeof value === 'boolean' ? { number, exists: value } : { number, ...asJson(value) },
      ),
    );
  }
  for (const [, value] of entries) {
    const list = numberListOf(value, depth + 1);
    if (list !== null) return list;
  }
  return null;
}

/** Só nomes de campo e tipos de uma resposta inesperada, para o log. Nunca valores. */
function shapeOf(body: unknown, depth = 0): string {
  if (Array.isArray(body)) return `[${body.length > 0 ? shapeOf(body[0], depth + 1) : ''}]`;
  const json = asJson(body);
  if (json === null) return body === null ? 'null' : typeof body;
  if (depth > 3) return 'objeto';
  const fields = Object.entries(json)
    .slice(0, 12)
    .map(([name, value]) => {
      const safe = /^[A-Za-z_]{1,32}$/.test(name) ? name : '?';
      return `${safe}: ${shapeOf(value, depth + 1)}`;
    });
  return `(${fields.join(', ')})`;
}

function messageIdFrom(body: Json): string | null {
  const candidates = [
    asJson(body.key)?.id,
    asJson(asJson(body.data)?.key)?.id,
    body.messageId,
    body.id,
  ];
  for (const value of candidates) {
    if (typeof value === 'string' && value.trim() !== '') return value;
  }
  return null;
}

function flag(field: string, value: boolean | undefined): Json {
  return value === undefined ? {} : { [field]: value };
}

function digitsOf(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const digits = value.split(/[@:]/)[0]?.replace(/\D/g, '') ?? '';
  return digits === '' ? null : digits;
}

/** E.164 de um JID de usuário; LID e grupo não são telefone (W8). */
function phoneFromJid(value: unknown): string | null {
  if (typeof value !== 'string' || !value.endsWith('@s.whatsapp.net')) return null;
  const digits = digitsOf(value);
  const phone = digits === null ? '' : `+${digits}`;
  return isE164(phone) ? phone : null;
}

function number(to: Recipient): string {
  return 'phone' in to ? to.phone.slice(1) : to.address;
}

function jid(to: Recipient): string {
  return 'phone' in to ? `${to.phone.slice(1)}@s.whatsapp.net` : to.address;
}

/** Rota e corpo de cada tipo de conteúdo (`wm-messages-chat.md` §2 e §3.1). */
function sendRequest(message: OutgoingMessage): { path: string; body: Json } {
  const to = number(message.to);
  const quoted =
    message.quotedMessageId === undefined
      ? {}
      : { quoted: { key: { id: message.quotedMessageId } } };
  const content = message.content;
  switch (content.type) {
    case 'text':
      return {
        path: '/message/sendText',
        body: {
          number: to,
          text: content.text,
          ...(content.linkPreview === undefined ? {} : { linkPreview: content.linkPreview }),
          ...quoted,
        },
      };
    case 'image':
    case 'video':
      return {
        path: '/message/sendMedia',
        body: {
          number: to,
          mediatype: content.type,
          media: content.media.url,
          ...optional('mimetype', content.media.mimeType),
          ...optional('caption', content.caption),
          ...quoted,
        },
      };
    case 'document':
      return {
        path: '/message/sendMedia',
        body: {
          number: to,
          mediatype: 'document',
          media: content.media.url,
          fileName: content.filename,
          ...optional('mimetype', content.media.mimeType),
          ...optional('caption', content.caption),
          ...quoted,
        },
      };
    case 'audio':
      // A doc só tem o áudio gravado na hora (PTT); `voice: false` sai igual por enquanto.
      return {
        path: '/message/sendWhatsAppAudio',
        body: { number: to, audio: content.media.url, ...quoted },
      };
    case 'sticker':
      return {
        path: '/message/sendSticker',
        body: { number: to, sticker: content.media.url, ...quoted },
      };
    case 'location':
      return {
        path: '/message/sendLocation',
        body: {
          number: to,
          latitude: content.latitude,
          longitude: content.longitude,
          ...optional('name', content.name),
          ...optional('address', content.address),
          ...quoted,
        },
      };
    case 'contact':
      return {
        path: '/message/sendContact',
        body: {
          number: to,
          contact: [{ fullName: content.name, phoneNumber: content.phone.slice(1) }],
          ...quoted,
        },
      };
    case 'reaction':
      // `fromMe: false`: a reação do Zapet é a uma mensagem recebida. Reagir à própria
      // mensagem precisa de `fromMe` na interface (a validar com o uso).
      return {
        path: '/message/sendReaction',
        body: {
          reaction: content.emoji,
          key: { remoteJid: jid(message.to), id: content.messageId, fromMe: false },
        },
      };
  }
}

/** Participante como a doc aceita: número com DDI sem símbolos, ou o JID que o evento deu. */
function member(to: Recipient): string {
  return 'phone' in to ? to.phone.slice(1) : to.address;
}

/** Endereço de grupo que o próprio adapter entregou; outro formato não existe no fornecedor. */
function groupJid(address: string): string {
  const jid = groupAddressOf(address);
  if (!jid) throw new ProviderError('not_found', 'Grupo não existe no provider.');
  return jid;
}

/** Grupo recém-criado: sem o id na resposta, o resultado é incerto e não se repete. */
function created(info: GroupInfo | null): GroupInfo {
  if (info) return info;
  throw new ProviderError(
    'provider_unavailable',
    'Criação aceita sem id do grupo: resultado incerto, não repetir.',
  );
}

function optional(field: string, value: string | undefined): Json {
  return value === undefined ? {} : { [field]: value };
}

function asJson(value: unknown): Json | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Json)
    : null;
}

async function readJson(response: Response, operation: ProviderOperation): Promise<Json> {
  const raw = await response.text().catch(() => '');
  if (raw.trim() === '') return {};
  try {
    return asJson(JSON.parse(raw)) ?? {};
  } catch {
    throw new ProviderError(
      'provider_unavailable',
      `Resposta do fornecedor não é JSON (${operation}).`,
    );
  }
}

function retryAfter(header: string | null): number | undefined {
  if (header === null) return undefined;
  const seconds = Number(header);
  return Number.isFinite(seconds) && seconds >= 0 ? Math.ceil(seconds) : undefined;
}

function toBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}
