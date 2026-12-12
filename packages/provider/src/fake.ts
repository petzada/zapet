// `FakeProvider`: implementação em memória da interface `Provider`.
//
// É o provider de todo teste e do CI (PLANO.md §1.2, regras 2 e 9) e a base do sandbox
// `zp_test_` (D-26), em que a instância "conecta" na hora com `autoConnect`. Além da
// interface, expõe ganchos para simular o celular (`simulateScan`, `simulateDisconnect`),
// injetar falhas (`failNext`) e inspecionar o que foi enviado (`outbox`).
//
// Grupos e comunidades (F8-06, `GroupProvider`): em memória por instância, com o número da
// instância como dono do que cria. Endereços são opacos (`fakegroup_...`, `fake:+55...`), como
// os do fornecedor real para quem está fora do pacote.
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
  type GroupRole,
  type GroupSettingsChange,
  type JoinRequestInfo,
  type ParticipantAction,
} from './groups.js';
import type { InboundParty } from './inbound.js';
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
  ProviderOperation,
  QrCode,
  Recipient,
  SendResult,
} from './types.js';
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

/** PNG 1x1 válido: o fake não precisa de um QR legível. */
const FAKE_QR: QrCode = {
  image:
    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
};

export interface FakeProviderOptions {
  /**
   * Conecta na hora, sem QR, com este número (sandbox, D-26). Sem a opção, a instância
   * espera `simulateScan`.
   */
  readonly autoConnect?: { readonly phone: string };
  /** Relógio injetável. Padrão: `Date`. */
  readonly now?: () => Date;
}

/** Mensagem aceita pelo fake, para inspeção nos testes. */
export interface FakeSentMessage {
  readonly providerMessageId: string;
  readonly acceptedAt: string;
  readonly message: OutgoingMessage;
}

/** Operação além do envio aceita pelo fake (F3-11), para inspeção nos testes. */
export type FakeOperation =
  | { readonly kind: 'edit'; readonly message: MessageKey; readonly text: string }
  | { readonly kind: 'delete'; readonly message: MessageKey }
  | { readonly kind: 'read'; readonly messages: readonly MessageKey[] }
  | { readonly kind: 'presence'; readonly to: Recipient; readonly presence: Presence };

/** Opções de uma instância nova no fornecedor: tudo desligado. */
export const DEFAULT_INSTANCE_OPTIONS: InstanceOptions = {
  rejectCalls: false,
  rejectCallMessage: null,
  ignoreGroups: false,
  alwaysOnline: false,
  autoRead: false,
};

interface FakeInstance {
  state: InstanceState;
  phone: string | null;
  outbox: FakeSentMessage[];
  operations: FakeOperation[];
  options: InstanceOptions;
  groups: Map<string, FakeGroup>;
}

/** Grupo ou comunidade do fake, para inspeção nos testes. */
export interface FakeGroup {
  readonly address: string;
  name: string;
  description: string | null;
  readonly isCommunity: boolean;
  community: string | null;
  /** Endereço da pessoa → papel. */
  readonly members: Map<string, { party: InboundParty; role: GroupRole }>;
  sendMessages: GroupAccess;
  editInfo: GroupAccess;
  addMembers: GroupAccess;
  addGroups: GroupAccess;
  disappearing: DisappearingSeconds;
  picture: GroupPictureInput | null;
  invite: string;
  joinApproval: boolean;
  readonly requests: Map<string, JoinRequestInfo>;
  /** A instância saiu do grupo. */
  left: boolean;
}

export class FakeProvider implements Provider, GroupProvider {
  readonly name = 'fake';

  readonly #instances = new Map<string, FakeInstance>();
  readonly #failures = new Map<ProviderOperation, ProviderError[]>();
  readonly #autoConnect: { readonly phone: string } | undefined;
  readonly #now: () => Date;
  /** Números sem WhatsApp (`checkNumbers`). */
  readonly #unregistered = new Set<string>();
  /** Número pedido → como o WhatsApp registrou (9º dígito, D-19). */
  readonly #registeredAs = new Map<string, string>();
  /** Foto de perfil por telefone ou endereço. */
  readonly #pictures = new Map<string, string>();
  #seq = 0;

  constructor(options: FakeProviderOptions = {}) {
    if (options.autoConnect !== undefined && !isE164(options.autoConnect.phone)) {
      throw new TypeError('autoConnect.phone precisa estar em E.164.');
    }
    this.#autoConnect = options.autoConnect;
    this.#now = options.now ?? (() => new Date());
  }

  async create(): Promise<CreatedInstance> {
    this.#maybeFail('create');
    const ref = `fake_${this.#nextId()}`;
    this.#instances.set(ref, {
      state: 'disconnected',
      phone: null,
      outbox: [],
      operations: [],
      options: { ...DEFAULT_INSTANCE_OPTIONS },
      groups: new Map(),
    });
    return { ref, state: 'disconnected' };
  }

  async connect(ref: string, options: ConnectOptions = {}): Promise<ConnectResult> {
    this.#maybeFail('connect');
    const instance = this.#get(ref);
    if (options.phone !== undefined && !isE164(options.phone)) {
      throw new ProviderError('invalid_phone', 'Número do pareamento fora do formato E.164.');
    }
    if (instance.state === 'connected') {
      return { state: 'connected', qr: null, pairingCode: null };
    }
    if (this.#autoConnect !== undefined) {
      instance.state = 'connected';
      instance.phone = this.#autoConnect.phone;
      return { state: 'connected', qr: null, pairingCode: null };
    }
    instance.state = 'awaiting_scan';
    const pairingCode = options.phone === undefined ? null : this.#pairingCode();
    return { state: 'awaiting_scan', qr: FAKE_QR, pairingCode };
  }

  async qr(ref: string): Promise<QrCode | null> {
    this.#maybeFail('qr');
    const instance = this.#get(ref);
    return instance.state === 'awaiting_scan' ? FAKE_QR : null;
  }

  async status(ref: string): Promise<InstanceStatus> {
    this.#maybeFail('status');
    const instance = this.#get(ref);
    return { state: instance.state, phone: instance.phone };
  }

  async send(ref: string, message: OutgoingMessage): Promise<SendResult> {
    this.#maybeFail('send');
    const instance = this.#get(ref);
    assertOutgoingMessage(message);
    if (instance.state !== 'connected') {
      throw new ProviderError('instance_disconnected', `Instância ${ref} não está conectada.`);
    }
    const sent: FakeSentMessage = {
      providerMessageId: `fakemsg_${this.#nextId()}`,
      acceptedAt: this.#now().toISOString(),
      message,
    };
    instance.outbox.push(sent);
    return { providerMessageId: sent.providerMessageId, acceptedAt: sent.acceptedAt };
  }

  async disconnect(ref: string): Promise<void> {
    this.#maybeFail('disconnect');
    const instance = this.#get(ref);
    instance.state = 'disconnected';
    instance.phone = null;
  }

  async delete(ref: string): Promise<void> {
    this.#maybeFail('delete');
    this.#instances.delete(ref);
  }

  async editText(ref: string, message: MessageKey, text: string): Promise<void> {
    this.#maybeFail('edit');
    const instance = this.#connected(ref);
    assertMessageKey(message);
    assertEditText(text);
    if (!message.fromMe) {
      throw new ProviderError('validation_failed', 'Só a mensagem da própria instância é editada.');
    }
    instance.operations.push({ kind: 'edit', message, text });
  }

  async deleteForEveryone(ref: string, message: MessageKey): Promise<void> {
    this.#maybeFail('revoke');
    const instance = this.#connected(ref);
    assertDeletable(message);
    instance.operations.push({ kind: 'delete', message });
  }

  async markRead(ref: string, messages: readonly MessageKey[]): Promise<void> {
    this.#maybeFail('read');
    const instance = this.#connected(ref);
    assertReadable(messages);
    instance.operations.push({ kind: 'read', messages: [...messages] });
  }

  async sendPresence(ref: string, to: Recipient, presence: Presence): Promise<void> {
    this.#maybeFail('presence');
    const instance = this.#connected(ref);
    assertRecipient(to);
    assertPresence(presence);
    instance.operations.push({ kind: 'presence', to, presence });
  }

  async checkNumbers(ref: string, phones: readonly string[]): Promise<NumberCheck[]> {
    this.#maybeFail('check');
    this.#connected(ref);
    assertPhones(phones);
    return phones.map((phone) => {
      const exists = !this.#unregistered.has(phone);
      return {
        phone,
        exists,
        whatsappPhone: exists ? (this.#registeredAs.get(phone) ?? phone) : null,
      };
    });
  }

  async profilePicture(ref: string, to: Recipient): Promise<string | null> {
    this.#maybeFail('picture');
    this.#connected(ref);
    assertRecipient(to);
    return this.#pictures.get('phone' in to ? to.phone : to.address) ?? null;
  }

  async updateOptions(ref: string, options: Partial<InstanceOptions>): Promise<void> {
    this.#maybeFail('settings');
    const instance = this.#get(ref);
    assertOptions(options);
    instance.options = { ...instance.options, ...options };
  }

  // ---- Grupos e comunidades (`GroupProvider`, F8-06) ----

  async listGroups(
    ref: string,
    options: { readonly participants?: boolean } = {},
  ): Promise<GroupInfo[]> {
    const instance = this.#online(ref);
    return [...instance.groups.values()]
      .filter((group) => !group.left)
      .map((group) => this.#groupInfo(group, options.participants === true));
  }

  async createGroup(ref: string, input: CreateGroupInput): Promise<GroupInfo> {
    const instance = this.#online(ref);
    assertGroupName(input.name);
    assertMembers(input.participants);
    const group = this.#newGroup(instance, input.name, false);
    group.description = input.description?.trim() || null;
    for (const member of input.participants ?? []) {
      const party = this.#party(member);
      group.members.set(party.address, { party, role: input.admins ? 'admin' : 'member' });
    }
    return this.#groupInfo(group, false);
  }

  async getGroup(ref: string, group: string): Promise<GroupInfo> {
    return this.#groupInfo(this.#group(ref, group), false);
  }

  async setGroupName(ref: string, group: string, name: string): Promise<void> {
    assertGroupName(name);
    this.#group(ref, group, true).name = name.trim();
  }

  async setGroupDescription(ref: string, group: string, description: string): Promise<void> {
    this.#group(ref, group, true).description = description === '' ? null : description;
  }

  async setGroupPicture(ref: string, group: string, picture: GroupPictureInput): Promise<void> {
    assertPicture(picture);
    this.#group(ref, group, true).picture = picture;
  }

  async setGroupSettings(ref: string, group: string, change: GroupSettingsChange): Promise<void> {
    const target = this.#group(ref, group, true);
    if (change.addMembers !== undefined && target.isCommunity) {
      // Como no fornecedor: quem adiciona pessoas não se muda na comunidade pai.
      throw new ProviderError('validation_failed', 'Comunidade não aceita esta configuração.');
    }
    if (change.sendMessages !== undefined) target.sendMessages = change.sendMessages;
    if (change.editInfo !== undefined) target.editInfo = change.editInfo;
    if (change.addMembers !== undefined) target.addMembers = change.addMembers;
  }

  async setDisappearing(ref: string, group: string, seconds: DisappearingSeconds): Promise<void> {
    assertDisappearing(seconds);
    this.#group(ref, group, true).disappearing = seconds;
  }

  async groupParticipants(ref: string, group: string): Promise<GroupParticipantInfo[]> {
    return [...this.#group(ref, group).members.values()].map(({ party, role }) => ({
      party,
      role,
    }));
  }

  async updateParticipants(
    ref: string,
    group: string,
    action: ParticipantAction,
    participants: readonly Recipient[],
  ): Promise<void> {
    assertMembers(participants);
    const target = this.#group(ref, group, true);
    for (const member of participants) {
      const party = this.#party(member);
      const current = target.members.get(party.address);
      if (action === 'add') {
        if (!current) target.members.set(party.address, { party, role: 'member' });
        continue;
      }
      if (!current) {
        // Como no fornecedor: remover ou mudar papel de quem não está no grupo dá 400.
        throw new ProviderError('validation_failed', 'Participante não está no grupo.');
      }
      if (action === 'remove') target.members.delete(party.address);
      else if (current.role !== 'owner') {
        current.role = action === 'promote' ? 'admin' : 'member';
      }
    }
  }

  async inviteCode(ref: string, group: string): Promise<string> {
    return this.#group(ref, group).invite;
  }

  async revokeInvite(ref: string, group: string): Promise<string> {
    const target = this.#group(ref, group, true);
    target.invite = this.#inviteCode();
    return target.invite;
  }

  async inviteInfo(ref: string, code: string): Promise<GroupInviteInfo> {
    const group = this.#byInvite(ref, code);
    return { name: group.name, description: group.description, size: group.members.size };
  }

  async acceptInvite(ref: string, code: string): Promise<string> {
    const instance = this.#online(ref);
    const group = this.#byInvite(ref, code);
    group.left = false;
    const self = this.#self(instance);
    if (!group.members.has(self.address)) {
      group.members.set(self.address, { party: self, role: 'member' });
    }
    return group.address;
  }

  async leaveGroup(ref: string, group: string): Promise<void> {
    const instance = this.#online(ref);
    const target = this.#group(ref, group);
    target.members.delete(this.#self(instance).address);
    target.left = true;
  }

  async createCommunity(
    ref: string,
    input: { readonly name: string; readonly description?: string },
  ): Promise<GroupInfo> {
    const instance = this.#online(ref);
    assertGroupName(input.name);
    const community = this.#newGroup(instance, input.name, true);
    community.description = input.description?.trim() || null;
    // O WhatsApp cria junto o grupo de avisos, já vinculado.
    const announcements = this.#newGroup(instance, input.name, false);
    announcements.community = community.address;
    announcements.sendMessages = 'admins';
    return this.#groupInfo(community, false);
  }

  async createCommunityGroup(
    ref: string,
    community: string,
    input: { readonly name: string; readonly participants?: readonly Recipient[] },
  ): Promise<GroupInfo> {
    const parent = this.#community(ref, community);
    const created = await this.createGroup(ref, {
      name: input.name,
      ...(input.participants !== undefined && { participants: input.participants }),
    });
    this.#group(ref, created.address).community = parent.address;
    return this.getGroup(ref, created.address);
  }

  async linkGroup(ref: string, community: string, group: string): Promise<void> {
    const parent = this.#community(ref, community);
    const child = this.#group(ref, group, true);
    if (child.isCommunity)
      throw new ProviderError('validation_failed', 'Comunidade em comunidade.');
    child.community = parent.address;
  }

  async unlinkGroup(ref: string, community: string, group: string): Promise<void> {
    const parent = this.#community(ref, community);
    const child = this.#group(ref, group, true);
    if (child.community === parent.address) child.community = null;
  }

  async communityGroups(ref: string, community: string): Promise<GroupInfo[]> {
    const parent = this.#community(ref, community);
    const instance = this.#online(ref);
    return [...instance.groups.values()]
      .filter((group) => group.community === parent.address)
      .map((group) => this.#groupInfo(group, false));
  }

  async setJoinApproval(ref: string, community: string, enabled: boolean): Promise<void> {
    this.#community(ref, community, true).joinApproval = enabled;
  }

  async setCommunityAddGroups(ref: string, community: string, access: GroupAccess): Promise<void> {
    this.#community(ref, community, true).addGroups = access;
  }

  async joinRequests(ref: string, community: string): Promise<JoinRequestInfo[]> {
    return [...this.#community(ref, community).requests.values()];
  }

  async answerJoinRequests(
    ref: string,
    community: string,
    action: 'approve' | 'reject',
    participants?: readonly string[],
  ): Promise<void> {
    const parent = this.#community(ref, community, true);
    const chosen = participants ?? [...parent.requests.keys()];
    for (const address of chosen) {
      const request = parent.requests.get(address);
      if (!request) continue;
      parent.requests.delete(address);
      if (action === 'approve') {
        parent.members.set(address, { party: request.party, role: 'member' });
      }
    }
  }

  // ---- Ganchos de teste dos grupos ----

  /** Grupos e comunidades da instância, para inspeção. */
  groups(ref: string): readonly FakeGroup[] {
    return [...this.#get(ref).groups.values()];
  }

  /** Alguém de fora pede para entrar na comunidade (com a aprovação ligada). */
  simulateJoinRequest(ref: string, community: string, phone: string, requestedAt?: string): void {
    if (!isE164(phone)) throw new TypeError('phone precisa estar em E.164.');
    const parent = this.#community(ref, community);
    const party = this.#party({ phone });
    parent.requests.set(party.address, { party, requestedAt: requestedAt ?? null });
  }

  #online(ref: string): FakeInstance {
    this.#maybeFail('groups');
    const instance = this.#get(ref);
    if (instance.state !== 'connected') {
      throw new ProviderError('instance_disconnected', `Instância ${ref} não está conectada.`);
    }
    return instance;
  }

  /** Grupo que a instância vê; com `admin`, exige que ela seja admin (senão o WhatsApp recusa). */
  #group(ref: string, address: string, admin = false): FakeGroup {
    const instance = this.#online(ref);
    const group = instance.groups.get(address);
    if (!group || group.left) throw new ProviderError('not_found', 'Grupo não existe.');
    if (admin) {
      const self = group.members.get(this.#self(instance).address);
      if (!self || self.role === 'member') {
        throw new ProviderError('validation_failed', 'A instância não é admin do grupo.');
      }
    }
    return group;
  }

  #community(ref: string, address: string, admin = false): FakeGroup {
    const group = this.#group(ref, address, admin);
    if (!group.isCommunity) throw new ProviderError('not_found', 'Comunidade não existe.');
    return group;
  }

  #byInvite(ref: string, code: string): FakeGroup {
    assertInviteCode(code);
    const instance = this.#online(ref);
    const group = [...instance.groups.values()].find((item) => item.invite === code);
    if (!group) throw new ProviderError('not_found', 'Convite não existe.');
    return group;
  }

  #newGroup(instance: FakeInstance, name: string, isCommunity: boolean): FakeGroup {
    const self = this.#self(instance);
    const group: FakeGroup = {
      address: `fakegroup_${this.#nextId()}`,
      name: name.trim(),
      description: null,
      isCommunity,
      community: null,
      members: new Map([[self.address, { party: self, role: 'owner' as GroupRole }]]),
      sendMessages: 'all',
      editInfo: 'all',
      addMembers: 'admins',
      addGroups: 'admins',
      disappearing: 0,
      picture: null,
      invite: this.#inviteCode(),
      joinApproval: false,
      requests: new Map(),
      left: false,
    };
    instance.groups.set(group.address, group);
    return group;
  }

  #groupInfo(group: FakeGroup, withParticipants: boolean): GroupInfo {
    return {
      address: group.address,
      name: group.name,
      description: group.description,
      isCommunity: group.isCommunity,
      communityAddress: group.community,
      size: group.members.size,
      settings: {
        sendMessages: group.sendMessages,
        editInfo: group.editInfo,
        addMembers: group.addMembers,
        disappearingSeconds: group.disappearing,
      },
      participants: withParticipants
        ? [...group.members.values()].map(({ party, role }) => ({ party, role }))
        : null,
    };
  }

  /** O próprio número da instância como participante. */
  #self(instance: FakeInstance): InboundParty {
    const phone = instance.phone ?? '+5511900000000';
    return { address: `fake:${phone}`, kind: 'user', phone, lid: null, name: null };
  }

  #party(recipient: Recipient): InboundParty {
    if ('phone' in recipient) {
      return {
        address: `fake:${recipient.phone}`,
        kind: 'user',
        phone: recipient.phone,
        lid: null,
        name: null,
      };
    }
    const { address } = recipient;
    const digits = /^(\d{8,15})@s\.whatsapp\.net$/.exec(address)?.[1];
    const phone = address.startsWith('fake:+') ? address.slice(5) : digits ? `+${digits}` : null;
    const lid = /^\d{1,32}@lid$/.test(address) ? address : null;
    return { address, kind: 'user', phone, lid, name: null };
  }

  #inviteCode(): string {
    return `FakeInvite${this.#nextId()}`;
  }

  // ---- Ganchos de teste (fora da interface `Provider`) ----

  /** O número não tem WhatsApp (`checkNumbers`). */
  simulateUnregistered(phone: string): void {
    this.#unregistered.add(phone);
  }

  /** O WhatsApp registrou o número de outro jeito (ex.: sem o 9º dígito, D-19). */
  simulateRegisteredAs(phone: string, whatsappPhone: string): void {
    this.#registeredAs.set(phone, whatsappPhone);
  }

  /** Foto de perfil de um telefone (E.164) ou endereço. */
  simulateProfilePicture(key: string, url: string): void {
    this.#pictures.set(key, url);
  }

  /** Operações além do envio aceitas pela instância, na ordem. */
  operations(ref: string): readonly FakeOperation[] {
    return [...this.#get(ref).operations];
  }

  /** Opções atuais da instância no "fornecedor". */
  optionsOf(ref: string): InstanceOptions {
    return { ...this.#get(ref).options };
  }

  /** O celular leu o QR (ou digitou o código): a instância conecta com este número. */
  simulateScan(ref: string, phone: string): void {
    const instance = this.#get(ref);
    if (!isE164(phone)) throw new TypeError('phone precisa estar em E.164.');
    if (instance.state !== 'awaiting_scan' && instance.state !== 'connecting') {
      throw new TypeError(`Instância ${ref} não está esperando leitura (${instance.state}).`);
    }
    instance.state = 'connected';
    instance.phone = phone;
  }

  /** A sessão caiu do lado do celular (logout no aparelho, perda de sessão). */
  simulateDisconnect(ref: string): void {
    const instance = this.#get(ref);
    instance.state = 'disconnected';
    instance.phone = null;
  }

  /** A próxima chamada de `operation` falha com `error` (uma vez por chamada a `failNext`). */
  failNext(operation: ProviderOperation, error: ProviderError): void {
    const queue = this.#failures.get(operation) ?? [];
    queue.push(error);
    this.#failures.set(operation, queue);
  }

  /** Mensagens aceitas pela instância, na ordem de envio. */
  outbox(ref: string): readonly FakeSentMessage[] {
    return [...this.#get(ref).outbox];
  }

  /** Refs das instâncias existentes. */
  refs(): string[] {
    return [...this.#instances.keys()];
  }

  #get(ref: string): FakeInstance {
    const instance = this.#instances.get(ref);
    if (instance === undefined) {
      throw new ProviderError('not_found', `Instância ${ref} não existe no provider.`);
    }
    return instance;
  }

  #connected(ref: string): FakeInstance {
    const instance = this.#get(ref);
    if (instance.state !== 'connected') {
      throw new ProviderError('instance_disconnected', `Instância ${ref} não está conectada.`);
    }
    return instance;
  }

  #maybeFail(operation: ProviderOperation): void {
    const error = this.#failures.get(operation)?.shift();
    if (error !== undefined) throw error;
  }

  #nextId(): string {
    this.#seq += 1;
    return this.#seq.toString(36).padStart(6, '0');
  }

  #pairingCode(): string {
    const digits = this.#nextId().toUpperCase().padStart(8, '0');
    return `${digits.slice(0, 4)}-${digits.slice(4, 8)}`;
  }
}

/** Operações da F3-11 na interface `Provider` (tudo além de criar, conectar e enviar). */
export type ProviderMessagingOperations = Pick<
  Provider,
  | 'editText'
  | 'deleteForEveryone'
  | 'markRead'
  | 'sendPresence'
  | 'checkNumbers'
  | 'profilePicture'
  | 'updateOptions'
>;

/**
 * Para provider de teste montado à mão sobre outro (ex.: o `FakeProvider` com refs `zp_...`):
 * repassa as operações da F3-11 traduzindo a ref, sem cada teste repetir os sete métodos.
 */
export function delegateOperations(
  target: Provider,
  mapRef: (ref: string) => string = (ref) => ref,
): ProviderMessagingOperations {
  return {
    editText: (ref, message, text) => target.editText(mapRef(ref), message, text),
    deleteForEveryone: (ref, message) => target.deleteForEveryone(mapRef(ref), message),
    markRead: (ref, messages) => target.markRead(mapRef(ref), messages),
    sendPresence: (ref, to, presence) => target.sendPresence(mapRef(ref), to, presence),
    checkNumbers: (ref, phones) => target.checkNumbers(mapRef(ref), phones),
    profilePicture: (ref, to) => target.profilePicture(mapRef(ref), to),
    updateOptions: (ref, options) => target.updateOptions(mapRef(ref), options),
  };
}
