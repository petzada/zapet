// Sandbox falso do Início, em memória: para os testes e para olhar a tela no `pnpm dev` sem
// API. Faz o papel das rotas de painel (checklist, instâncias de teste, webhook e eventos ao
// vivo). Os nomes são os dos quadros de design (inventados).
import type { InicioApi, InicioSnapshot, StepDone, StepId, StepVia, TestInstance } from '../api';

export const FAKE_INSTANCE_LIMIT = 5;

/** Segredo de exemplo do modo fake (`pnpm dev`): só para ver o bloco "mostrado uma vez". */
export const FAKE_WEBHOOK_SECRET = 'whsec_exemplo_do_modo_fake_sem_valor';

/** Quadro 02: logo depois das duas perguntas, nada feito. */
export function fakeFirstTime(now: Date = new Date()): InicioSnapshot {
  return {
    startedAt: now.toISOString(),
    steps: {},
    instances: [],
    instanceLimit: FAKE_INSTANCE_LIMIT,
    webhookUrl: null,
  };
}

export const fakeInstance: TestInstance = {
  id: 'inst_7Kx2aP9',
  name: 'Atendimento da Clínica Sorriso Odontologia Integrada',
  phone: '+55 11 90000-0001',
  connected: true,
};

const minutesBefore = (now: Date, minutes: number): string =>
  new Date(now.getTime() - minutes * 60_000).toISOString();

/** Quadro 01: 2 de 5, instância criada há 3 min e 1ª mensagem há 1 min. */
export function fakeTwoOfFive(now: Date = new Date()): InicioSnapshot {
  return {
    startedAt: minutesBefore(now, 4),
    steps: {
      instance: { at: minutesBefore(now, 3), via: 'panel' },
      first_message: { at: minutesBefore(now, 1), via: 'api' },
    },
    instances: [fakeInstance],
    instanceLimit: FAKE_INSTANCE_LIMIT,
    webhookUrl: null,
    firstMessageDelivery: 'simulated',
  };
}

export interface FakeInicioOptions {
  /** Estado inicial. Padrão: primeira vez (quadro 02). */
  readonly snapshot?: InicioSnapshot;
  readonly now?: () => Date;
  /** Quantas cargas falham antes de dar certo; `true` falha sempre. */
  readonly failLoad?: number | boolean;
  /** `true` falha sem resposta da API; um `Error` é lançado como veio (ex.: `InicioRequestError`). */
  readonly failCreate?: boolean | Error;
  readonly failSaveWebhook?: boolean | Error;
  readonly failSimulate?: boolean | Error;
  /** O erro das cargas que falham. Padrão: falha sem resposta da API. */
  readonly loadError?: Error;
  /** Segredo que o 1º `saveWebhook` devolve (só nessa resposta, como a API). */
  readonly webhookSecret?: string;
  /** O app da pessoa não responde 200: o evento simulado sai, mas o passo não avança. */
  readonly webhookRejects?: boolean;
  /** A carga só termina quando `release()` for chamado (para ver o quadro 04). */
  readonly holdLoad?: boolean;
  /**
   * Só para o `pnpm dev`: depois de criar a instância, um agente "envia" a 1ª mensagem
   * sozinho após este tempo, para ver a celebração e o toast sem API.
   */
  readonly autoFirstMessageMs?: number;
}

export interface FirstMessageEvent {
  readonly via?: StepVia;
  readonly agent?: string;
  readonly delivery?: 'real' | 'simulated';
}

export interface FakeInicio extends InicioApi {
  readonly calls: { load: number; createInstance: number; saveWebhook: number; simulate: number };
  /** O retrato atual, como o servidor o teria. */
  snapshot(): InicioSnapshot;
  /** Evento do sandbox: a 1ª mensagem saiu (pelo app, pelo MCP ou pelo Playground). */
  firstMessageSent(event?: FirstMessageEvent): void;
  /** Evento do sandbox: o webhook do app respondeu 200 ao 1º evento. */
  firstWebhookDelivered(): void;
  /** Solta a carga presa por `holdLoad`. */
  release(): void;
  /** Quantas telas estão ouvindo os eventos. */
  listeners(): number;
}

export function createFakeInicio(options: FakeInicioOptions = {}): FakeInicio {
  const now = options.now ?? (() => new Date());
  let state = options.snapshot ?? fakeFirstTime(now());
  let failures = options.failLoad === true ? Number.POSITIVE_INFINITY : options.failLoad || 0;
  const calls = { load: 0, createInstance: 0, saveWebhook: 0, simulate: 0 };
  const listeners = new Set<(snapshot: InicioSnapshot) => void>();
  const held: (() => void)[] = [];
  let holding = options.holdLoad ?? false;

  const emit = (): void => {
    for (const listener of listeners) listener(state);
  };
  const fail = (option: boolean | Error | undefined, message: string): void => {
    if (option) throw option instanceof Error ? option : new Error(message);
  };
  const finish = (id: StepId, done: Omit<StepDone, 'at'> = {}): void => {
    if (state.steps[id]) return;
    state = { ...state, steps: { ...state.steps, [id]: { at: now().toISOString(), ...done } } };
  };

  const fake: FakeInicio = {
    calls,
    snapshot: () => state,
    listeners: () => listeners.size,
    release() {
      holding = false;
      for (const resolve of held.splice(0)) resolve();
    },
    firstMessageSent(event = {}) {
      finish('first_message', {
        via: event.via ?? 'api',
        ...(event.agent && { agent: event.agent }),
      });
      state = { ...state, firstMessageDelivery: event.delivery ?? 'simulated' };
      emit();
    },
    firstWebhookDelivered() {
      finish('first_webhook', { via: 'api' });
      emit();
    },
    async load() {
      calls.load += 1;
      if (holding) await new Promise<void>((resolve) => held.push(resolve));
      if (failures > 0) {
        failures -= 1;
        throw options.loadError ?? new Error('falha simulada ao carregar o Início');
      }
      return state;
    },
    async createInstance(_projectId, name) {
      calls.createInstance += 1;
      fail(options.failCreate, 'falha simulada ao criar a instância');
      const number = String(state.instances.length + 1).padStart(4, '0');
      const instance: TestInstance = {
        id: `inst_fake${number}`,
        name,
        phone: `+55 11 90000-${number}`,
        connected: true,
      };
      state = { ...state, instances: [...state.instances, instance] };
      finish('instance', { via: 'panel' });
      if (options.autoFirstMessageMs !== undefined) {
        setTimeout(
          () => fake.firstMessageSent({ via: 'mcp', agent: 'Cursor' }),
          options.autoFirstMessageMs,
        );
      }
      return state;
    },
    async saveWebhook(_projectId, url) {
      calls.saveWebhook += 1;
      fail(options.failSaveWebhook, 'falha simulada ao salvar o webhook');
      const created = state.webhookUrl === null;
      state = { ...state, webhookUrl: url };
      return created && options.webhookSecret
        ? { ...state, webhookSecret: options.webhookSecret }
        : state;
    },
    async simulateInbound() {
      calls.simulate += 1;
      fail(options.failSimulate, 'falha simulada ao simular a mensagem');
      if (state.webhookUrl && !options.webhookRejects) finish('first_webhook', { via: 'panel' });
      return state;
    },
    subscribe(_projectId, listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
  return fake;
}
