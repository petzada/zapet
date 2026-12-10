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
  InstanceState,
  InstanceStatus,
  OutgoingMessage,
  Provider,
  ProviderOperation,
  QrCode,
  SendResult,
} from './types.js';
import { assertOutgoingMessage, isE164 } from './validation.js';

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

interface FakeInstance {
  state: InstanceState;
  phone: string | null;
  outbox: FakeSentMessage[];
}

export class FakeProvider implements Provider {
  readonly name = 'fake';

  readonly #instances = new Map<string, FakeInstance>();
  readonly #failures = new Map<ProviderOperation, ProviderError[]>();
  readonly #autoConnect: { readonly phone: string } | undefined;
  readonly #now: () => Date;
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
    this.#instances.set(ref, { state: 'disconnected', phone: null, outbox: [] });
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

  // ---- Ganchos de teste (fora da interface `Provider`) ----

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
