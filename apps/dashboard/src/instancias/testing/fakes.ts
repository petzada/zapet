// Servidor falso das instâncias de teste, em memória: para os testes e para olhar a tela no
// `pnpm dev` sem API. Faz o papel das rotas de painel `/dashboard/instances`, que ainda não
// existem na API. Os nomes são os dos quadros de design (inventados).
import {
  type InstanceSettings,
  type InstanciasApi,
  TEST_INSTANCE_LIMIT,
  type TestInstance,
} from '../api';
import { InstanciasRequestError } from '../http';

export const FAKE_PROJECT_ID = 'proj_fake_padrao';

export const DEFAULT_FAKE_SETTINGS: InstanceSettings = { storeConversations: true, mcpSend: true };

/** Quadro 03: duas instâncias simuladas, a 1ª selecionada. */
export const fakeInstances: readonly TestInstance[] = [
  {
    id: 'inst_7Kx2aP9',
    projectId: FAKE_PROJECT_ID,
    name: 'Atendimento da Clínica Sorriso',
    phone: '+55 11 90000-0001',
    status: 'connected',
    createdAt: '2026-12-10T14:00:00.000Z',
  },
  {
    id: 'inst_Bp4tT2x',
    projectId: FAKE_PROJECT_ID,
    name: 'Bot de Pedidos (teste)',
    phone: '+55 11 90000-0002',
    status: 'connected',
    createdAt: '2026-12-09T10:00:00.000Z',
  },
];

type Failure = boolean | Error;

export interface FakeInstanciasOptions {
  /** Estado inicial. Padrão: as duas do quadro 03. */
  readonly instances?: readonly TestInstance[];
  /** Configurações iniciais por id; o resto começa em `DEFAULT_FAKE_SETTINGS`. */
  readonly settings?: Readonly<Record<string, InstanceSettings>>;
  readonly now?: () => Date;
  /** Quantas cargas da lista falham antes de dar certo; `true` falha sempre. */
  readonly failList?: number | boolean;
  /** O erro das cargas que falham. Padrão: falha sem resposta da API. */
  readonly listError?: Error;
  /** A lista só chega quando `release()` for chamado (para ver o quadro 05). */
  readonly holdList?: boolean;
  /** `true` falha sem resposta da API; um `Error` é lançado como veio. */
  readonly failCreate?: Failure;
  readonly failRename?: Failure;
  readonly failRemove?: Failure;
  /** Quantas leituras das configurações falham antes de dar certo; `true` falha sempre. */
  readonly failSettings?: number | boolean;
  /** Quantas gravações das configurações falham antes de dar certo; `true` falha sempre. */
  readonly failSaveSettings?: number | boolean;
  /** As gravações das configurações só terminam com `release()` (para ver "Salvando…"). */
  readonly holdSaveSettings?: boolean;
}

export interface FakeInstancias extends InstanciasApi {
  readonly calls: {
    list: number;
    create: number;
    rename: number;
    settings: number;
    saveSettings: number;
    remove: number;
  };
  /** As instâncias atuais, como o servidor as teria. */
  instances(): readonly TestInstance[];
  settingsOf(instanceId: string): InstanceSettings;
  /** Solta o que estiver preso por `holdList` ou `holdSaveSettings`. */
  release(): void;
}

const count = (option: number | boolean | undefined): number =>
  option === true ? Number.POSITIVE_INFINITY : option || 0;

export function createFakeInstancias(options: FakeInstanciasOptions = {}): FakeInstancias {
  const now = options.now ?? (() => new Date());
  let state = [...(options.instances ?? fakeInstances)];
  const settings = new Map<string, InstanceSettings>(Object.entries(options.settings ?? {}));
  let listFailures = count(options.failList);
  let settingsFailures = count(options.failSettings);
  let saveFailures = count(options.failSaveSettings);
  let holdingList = options.holdList ?? false;
  let holdingSave = options.holdSaveSettings ?? false;
  const held: (() => void)[] = [];
  let created = 0;
  const calls = { list: 0, create: 0, rename: 0, settings: 0, saveSettings: 0, remove: 0 };

  const fail = (option: Failure | undefined, message: string): void => {
    if (option) throw option instanceof Error ? option : new Error(message);
  };
  const wait = () => new Promise<void>((resolve) => held.push(resolve));
  const find = (instanceId: string): TestInstance => {
    const found = state.find((instance) => instance.id === instanceId);
    if (!found) {
      throw new InstanciasRequestError(404, {
        code: 'not_found',
        detail: 'Essa instância não existe mais.',
      });
    }
    return found;
  };
  const settingsOf = (instanceId: string): InstanceSettings =>
    settings.get(instanceId) ?? DEFAULT_FAKE_SETTINGS;

  return {
    calls,
    instances: () => state,
    settingsOf,
    release() {
      holdingList = false;
      holdingSave = false;
      for (const resolve of held.splice(0)) resolve();
    },
    async list(projectId) {
      calls.list += 1;
      if (holdingList) await wait();
      if (listFailures > 0) {
        listFailures -= 1;
        throw options.listError ?? new Error('falha simulada ao listar as instâncias');
      }
      return state.filter((instance) => instance.projectId === projectId);
    },
    async create(projectId, name) {
      calls.create += 1;
      fail(options.failCreate, 'falha simulada ao criar a instância');
      if (
        state.filter((instance) => instance.projectId === projectId).length >= TEST_INSTANCE_LIMIT
      ) {
        throw new InstanciasRequestError(422, {
          code: 'validation_failed',
          detail: `O projeto já tem ${TEST_INSTANCE_LIMIT} instâncias de teste, o máximo por projeto.`,
          hint: 'Exclua uma instância de teste que não usa mais e crie de novo.',
        });
      }
      created += 1;
      const number = String(state.length + created).padStart(4, '0');
      const instance: TestInstance = {
        id: `inst_fake${number}`,
        projectId,
        name,
        phone: `+55 11 90000-${number}`,
        status: 'connected',
        createdAt: now().toISOString(),
      };
      state = [instance, ...state];
      return instance;
    },
    async rename(instanceId, name) {
      calls.rename += 1;
      fail(options.failRename, 'falha simulada ao renomear a instância');
      const renamed = { ...find(instanceId), name };
      state = state.map((instance) => (instance.id === instanceId ? renamed : instance));
      return renamed;
    },
    async settings(instanceId) {
      calls.settings += 1;
      if (settingsFailures > 0) {
        settingsFailures -= 1;
        throw new Error('falha simulada ao ler as configurações');
      }
      find(instanceId);
      return settingsOf(instanceId);
    },
    async saveSettings(instanceId, patch) {
      calls.saveSettings += 1;
      if (holdingSave) await wait();
      if (saveFailures > 0) {
        saveFailures -= 1;
        throw new Error('falha simulada ao salvar as configurações');
      }
      find(instanceId);
      const next = { ...settingsOf(instanceId), ...patch };
      settings.set(instanceId, next);
      return next;
    },
    async remove(instanceId) {
      calls.remove += 1;
      fail(options.failRemove, 'falha simulada ao excluir a instância');
      find(instanceId);
      state = state.filter((instance) => instance.id !== instanceId);
      settings.delete(instanceId);
    },
  };
}
