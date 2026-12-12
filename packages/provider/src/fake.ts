// `FakeProvider`: implementação em memória da interface `Provider`.
//
// É o provider de todo teste e do CI (PLANO.md §1.2, regras 2 e 9) e a base do sandbox
// `zp_test_` (D-26), em que a instância "conecta" na hora com `autoConnect`. Além da
// interface, expõe ganchos para simular o celular (`simulateScan`, `simulateDisconnect`),
// injetar falhas (`failNext`) e inspecionar o que foi enviado (`outbox`).
import { ProviderError } from './errors.js';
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
}

export class FakeProvider implements Provider {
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
