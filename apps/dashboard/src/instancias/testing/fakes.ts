// Servidor falso das instâncias, em memória: para os testes e para olhar a tela no `pnpm dev` sem
// API. Faz o papel das rotas de painel `/dashboard/instances` e `/dashboard/connect-links`, no
// modo teste (quadro 03) e em produção (quadros 01, 02, 04 e 08). Os nomes são os dos quadros de
// design (inventados).
import { DELETED_INSTANCE_GRACE_DAYS } from '@zapet/contracts';
import {
  type ConnectLink,
  type DeletedInstance,
  type InstanceSettings,
  type InstanciasApi,
  type PanelInstance,
  type PlanSummary,
  TEST_INSTANCE_LIMIT,
} from '../api';
import { InstanciasRequestError } from '../http';

export const FAKE_PROJECT_ID = 'proj_fake_padrao';
export const FAKE_AGENDA_PROJECT_ID = 'proj_fake_agenda';
export const FAKE_POS_PROJECT_ID = 'proj_fake_pos';

export const DEFAULT_FAKE_SETTINGS: InstanceSettings = {
  storeConversations: true,
  retentionDays: 30,
};

/** QR de mentira (SVG): só para ver a tela, não conecta nada. */
export const FAKE_QR = `data:image/svg+xml;utf8,${encodeURIComponent(
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 29 29" shape-rendering="crispEdges"><rect width="29" height="29" fill="#fff"/>${Array.from(
    { length: 29 * 29 },
    (_, i) => {
      const x = i % 29;
      const y = Math.floor(i / 29);
      const finder = (x < 7 && y < 7) || (x > 21 && y < 7) || (x < 7 && y > 21);
      const on = finder
        ? x % 6 === 0 || y % 6 === 0 || (x % 22 > 1 && x % 22 < 5 && y % 22 > 1 && y % 22 < 5)
        : (x * 7 + y * 13 + x * y) % 5 < 2;
      return on ? `<rect x="${x}" y="${y}" width="1" height="1"/>` : '';
    },
  ).join('')}</svg>`,
)}`;

const test = (id: string, name: string, phone: string, createdAt: string): PanelInstance => ({
  id,
  projectId: FAKE_PROJECT_ID,
  name,
  mode: 'test',
  phone,
  status: 'connected',
  createdAt,
  downSince: null,
});

/** Quadro 03: duas instâncias simuladas, a 1ª selecionada. */
export const fakeInstances: readonly PanelInstance[] = [
  test(
    'inst_7Kx2aP9',
    'Atendimento da Clínica Sorriso',
    '+55 11 90000-0001',
    '2026-12-10T14:00:00.000Z',
  ),
  test('inst_Bp4tT2x', 'Bot de Pedidos (teste)', '+55 11 90000-0002', '2026-12-09T10:00:00.000Z'),
];

const live = (
  id: string,
  projectId: string,
  name: string,
  status: PanelInstance['status'],
  phone: string | null,
  createdAt: string,
  downSince: string | null = null,
): PanelInstance => ({ id, projectId, name, mode: 'live', phone, status, createdAt, downSince });

/** Quadro 01: Agentes 10 com 12 instâncias (2 extras) em 3 projetos; uma caiu, uma espera o QR. */
export function fakeLiveInstances(now: Date = new Date()): readonly PanelInstance[] {
  const at = (hoursAgo: number): string =>
    new Date(now.getTime() - hoursAgo * 3_600_000).toISOString();
  return [
    live(
      'inst_Ab3kP0',
      FAKE_PROJECT_ID,
      'Atendimento Loja Centro',
      'connected',
      '+55 11 98765-4321',
      at(89),
    ),
    live(
      'inst_Bd8Lq1',
      FAKE_PROJECT_ID,
      'Bot de Pedidos — Delivery Zona Sul e Região Metropolitana',
      'connected',
      '+55 11 91234-5678',
      at(90),
    ),
    live(
      'inst_Cs9mQ2',
      FAKE_AGENDA_PROJECT_ID,
      'Clínica Sorriso Odontologia',
      'disconnected',
      null,
      at(91),
      at(1),
    ),
    live(
      'inst_Rm5uW3',
      FAKE_AGENDA_PROJECT_ID,
      'Recepção Unidade Moema',
      'connecting',
      null,
      at(92),
    ),
    live(
      'inst_Ag7pR2',
      FAKE_AGENDA_PROJECT_ID,
      'Agendamentos',
      'connected',
      '+55 11 96543-2100',
      at(93),
    ),
    live(
      'inst_Sp2xK4',
      FAKE_POS_PROJECT_ID,
      'Suporte Pixel',
      'connected',
      '+55 21 99876-0012',
      at(94),
    ),
    live(
      'inst_Bt6nE5',
      FAKE_POS_PROJECT_ID,
      'Bot de Teste do Agente de IA',
      'connected',
      '+44 7700 900123',
      at(95),
    ),
    live(
      'inst_Cb1fY6',
      FAKE_POS_PROJECT_ID,
      'Campanha Black Friday',
      'connected',
      '+55 31 98888-7766',
      at(96),
    ),
    live('inst_Co4bH7', FAKE_PROJECT_ID, 'Cobrança', 'connected', '+55 11 95555-4433', at(97)),
    live('inst_Nf3tJ8', FAKE_PROJECT_ID, 'Notas fiscais', 'connected', '+55 11 94444-3322', at(98)),
    live(
      'inst_Lm8rT9',
      FAKE_AGENDA_PROJECT_ID,
      'Lembretes de consulta',
      'connected',
      '+55 11 93333-2211',
      at(99),
    ),
    live(
      'inst_Pc0vZ1',
      FAKE_POS_PROJECT_ID,
      'Pós-consulta',
      'connected',
      '+55 11 92222-1100',
      at(100),
    ),
  ];
}

/** Quadro 01: Agentes 10 + 2 extras, todas as vagas em uso. */
export const fakeLiveSummary: PlanSummary = {
  tenantStatus: 'active',
  suspensionReason: null,
  plan: {
    id: 'agents_10',
    name: 'Agentes 10',
    included: 10,
    extras: 2,
    extrasLimit: 5,
    retentionDays: 30,
  },
  liveInstances: 12,
  next: 'extra_required',
};

/** Quadro 08: duas excluídas, uma apaga hoje. */
export function fakeDeleted(now: Date = new Date()): readonly DeletedInstance[] {
  const tonight = new Date(now);
  tonight.setHours(23, 59, 0, 0);
  const inDays = (days: number): string => {
    const at = new Date(tonight);
    at.setDate(at.getDate() + days);
    return at.toISOString();
  };
  return [
    {
      id: 'inst_Qw81Zt',
      projectId: FAKE_POS_PROJECT_ID,
      name: 'Bot de Teste do Agente de IA (antigo)',
      phone: '+44 7700 900124',
      deletedBy: 'Rafaela',
      deletedAt: new Date(now.getTime() - 86_400_000).toISOString(),
      purgeAt: inDays(DELETED_INSTANCE_GRACE_DAYS - 1),
      conversations: 1318,
    },
    {
      id: 'inst_Md25Xs',
      projectId: FAKE_POS_PROJECT_ID,
      name: 'Campanha Dia das Mães (2025) — disparos e respostas automáticas',
      phone: '+55 31 98888-7700',
      deletedBy: 'João Pedro',
      deletedAt: new Date(now.getTime() - 6 * 86_400_000).toISOString(),
      purgeAt: inDays(0),
      conversations: 214,
    },
  ];
}

type Failure = boolean | Error;

export interface FakeInstanciasOptions {
  /** Estado inicial (teste e produção juntos). Padrão: as duas do quadro 03. */
  readonly instances?: readonly PanelInstance[];
  /** Plano e franquia. Padrão: sem plano. */
  readonly summary?: PlanSummary;
  /** Excluídas recentemente. Padrão: nenhuma. */
  readonly deleted?: readonly DeletedInstance[];
  /** Link de conexão já gerado, por instância. */
  readonly links?: Readonly<Record<string, ConnectLink>>;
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
  readonly failConnect?: Failure;
  /** Quantas leituras das configurações falham antes de dar certo; `true` falha sempre. */
  readonly failSettings?: number | boolean;
  /** Quantas gravações das configurações falham antes de dar certo; `true` falha sempre. */
  readonly failSaveSettings?: number | boolean;
  /** As gravações das configurações só terminam com `release()` (para ver "Salvando…"). */
  readonly holdSaveSettings?: boolean;
  /** No `pnpm dev`: a instância conecta sozinha depois de tantas leituras do QR. */
  readonly autoScanAfter?: number;
}

export interface FakeInstancias extends InstanciasApi {
  readonly calls: {
    list: number;
    create: number;
    rename: number;
    settings: number;
    saveSettings: number;
    remove: number;
    connect: number;
    qr: number;
    disconnect: number;
    restore: number;
    createLink: number;
  };
  /** As instâncias atuais, como o servidor as teria. */
  instances(): readonly PanelInstance[];
  settingsOf(instanceId: string): InstanceSettings;
  /** O celular escaneou o QR: a instância conecta com este número. */
  scan(instanceId: string, phone: string): void;
  /** Solta o que estiver preso por `holdList` ou `holdSaveSettings`. */
  release(): void;
}

const count = (option: number | boolean | undefined): number =>
  option === true ? Number.POSITIVE_INFINITY : option || 0;

export function createFakeInstancias(options: FakeInstanciasOptions = {}): FakeInstancias {
  const now = options.now ?? (() => new Date());
  let state = [...(options.instances ?? fakeInstances)];
  let summary: PlanSummary = options.summary ?? {
    tenantStatus: 'active',
    suspensionReason: null,
    plan: null,
    liveInstances: 0,
    next: 'no_plan',
  };
  let deleted = [...(options.deleted ?? [])];
  const links = new Map<string, ConnectLink>(Object.entries(options.links ?? {}));
  const settings = new Map<string, InstanceSettings>(Object.entries(options.settings ?? {}));
  let listFailures = count(options.failList);
  let settingsFailures = count(options.failSettings);
  let saveFailures = count(options.failSaveSettings);
  let holdingList = options.holdList ?? false;
  let holdingSave = options.holdSaveSettings ?? false;
  const held: (() => void)[] = [];
  const reads = new Map<string, number>();
  let created = 0;
  const calls = {
    list: 0,
    create: 0,
    rename: 0,
    settings: 0,
    saveSettings: 0,
    remove: 0,
    connect: 0,
    qr: 0,
    disconnect: 0,
    restore: 0,
    createLink: 0,
  };

  const fail = (option: Failure | undefined, message: string): void => {
    if (option) throw option instanceof Error ? option : new Error(message);
  };
  const wait = () => new Promise<void>((resolve) => held.push(resolve));
  const notFound = (): InstanciasRequestError =>
    new InstanciasRequestError(404, {
      code: 'not_found',
      detail: 'Essa instância não existe mais.',
    });
  const find = (instanceId: string): PanelInstance => {
    const found = state.find((instance) => instance.id === instanceId);
    if (!found) throw notFound();
    return found;
  };
  const put = (instance: PanelInstance): PanelInstance => {
    state = state.map((item) => (item.id === instance.id ? instance : item));
    return instance;
  };
  const settingsOf = (instanceId: string): InstanceSettings => ({
    ...DEFAULT_FAKE_SETTINGS,
    retentionDays: summary.plan?.retentionDays ?? DEFAULT_FAKE_SETTINGS.retentionDays,
    ...settings.get(instanceId),
  });
  /** Releitura da franquia depois de criar, excluir ou restaurar. */
  const recount = (): void => {
    const liveInstances = state.filter((instance) => instance.mode === 'live').length;
    const plan = summary.plan;
    const next =
      plan === null
        ? 'no_plan'
        : liveInstances < plan.included + plan.extras
          ? 'included'
          : plan.extras >= plan.extrasLimit
            ? 'extras_limit_reached'
            : 'extra_required';
    summary = { ...summary, liveInstances, next };
  };
  const scan = (instanceId: string, phone: string): void => {
    put({ ...find(instanceId), status: 'connected', phone, downSince: null });
  };

  return {
    calls,
    instances: () => state,
    settingsOf,
    scan,
    release() {
      holdingList = false;
      holdingSave = false;
      for (const resolve of held.splice(0)) resolve();
    },
    async list(projectId, mode = 'test') {
      calls.list += 1;
      if (holdingList) await wait();
      if (listFailures > 0) {
        listFailures -= 1;
        throw options.listError ?? new Error('falha simulada ao listar as instâncias');
      }
      return state.filter((instance) => instance.projectId === projectId && instance.mode === mode);
    },
    async create(projectId, name, mode = 'test') {
      calls.create += 1;
      fail(options.failCreate, 'falha simulada ao criar a instância');
      if (mode === 'live') {
        recount();
        if (summary.next !== 'included') {
          throw new InstanciasRequestError(402, {
            code: summary.plan ? 'quota_exceeded' : 'payment_required',
            detail: 'A franquia da conta está toda em uso.',
            hint: 'Confirme um número extra no painel, em Instâncias.',
          });
        }
      } else if (
        state.filter((instance) => instance.projectId === projectId && instance.mode === 'test')
          .length >= TEST_INSTANCE_LIMIT
      ) {
        throw new InstanciasRequestError(422, {
          code: 'validation_failed',
          detail: `O projeto já tem ${TEST_INSTANCE_LIMIT} instâncias de teste, o máximo por projeto.`,
          hint: 'Exclua uma instância de teste que não usa mais e crie de novo.',
        });
      }
      created += 1;
      const number = String(state.length + created).padStart(4, '0');
      const instance: PanelInstance = {
        id: `inst_fake${number}`,
        projectId,
        name,
        mode,
        phone: mode === 'test' ? `+55 11 90000-${number}` : null,
        status: mode === 'test' ? 'connected' : 'created',
        createdAt: now().toISOString(),
        downSince: null,
      };
      state = [instance, ...state];
      recount();
      return instance;
    },
    async rename(instanceId, name) {
      calls.rename += 1;
      fail(options.failRename, 'falha simulada ao renomear a instância');
      return put({ ...find(instanceId), name });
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
      const instance = find(instanceId);
      state = state.filter((item) => item.id !== instanceId);
      if (instance.mode === 'live') {
        const at = now();
        deleted = [
          {
            id: instance.id,
            projectId: instance.projectId,
            name: instance.name,
            phone: instance.phone,
            deletedBy: null,
            deletedAt: at.toISOString(),
            purgeAt: new Date(
              at.getTime() + DELETED_INSTANCE_GRACE_DAYS * 86_400_000,
            ).toISOString(),
            conversations: 0,
          },
          ...deleted,
        ];
        recount();
      } else {
        settings.delete(instanceId);
      }
    },
    async summary() {
      return summary;
    },
    async connect(instanceId) {
      calls.connect += 1;
      fail(options.failConnect, 'falha simulada ao abrir a conexão');
      const instance = find(instanceId);
      if (instance.status === 'connected') return { instance, qrCode: null };
      return { instance: put({ ...instance, status: 'connecting', phone: null }), qrCode: FAKE_QR };
    },
    async qr(instanceId) {
      calls.qr += 1;
      const seen = (reads.get(instanceId) ?? 0) + 1;
      reads.set(instanceId, seen);
      if (options.autoScanAfter !== undefined && seen >= options.autoScanAfter) {
        scan(instanceId, '+55 11 97777-1020');
      }
      const instance = find(instanceId);
      return { instance, qrCode: instance.status === 'connected' ? null : FAKE_QR };
    },
    async disconnect(instanceId) {
      calls.disconnect += 1;
      return put({ ...find(instanceId), status: 'disconnected', phone: null, downSince: null });
    },
    async deleted() {
      return deleted;
    },
    async restore(instanceId) {
      calls.restore += 1;
      const item = deleted.find((other) => other.id === instanceId);
      if (!item) throw notFound();
      recount();
      if (summary.next !== 'included') {
        throw new InstanciasRequestError(402, {
          code: 'quota_exceeded',
          detail: 'A franquia da conta está toda em uso.',
        });
      }
      deleted = deleted.filter((other) => other.id !== instanceId);
      const instance: PanelInstance = {
        id: item.id,
        projectId: item.projectId,
        name: item.name,
        mode: 'live',
        phone: null,
        status: 'disconnected',
        createdAt: item.deletedAt,
        downSince: null,
      };
      state = [instance, ...state];
      recount();
      return instance;
    },
    async latestLink(instanceId) {
      find(instanceId);
      return links.get(instanceId) ?? null;
    },
    async createLink(instanceId) {
      calls.createLink += 1;
      find(instanceId);
      const at = now();
      const link: ConnectLink = {
        id: `clink_fake${calls.createLink}`,
        status: 'pending',
        createdAt: at.toISOString(),
        expiresAt: new Date(at.getTime() + 86_400_000).toISOString(),
        openedAt: null,
        url: `https://conectar.zapet.dev/fake${calls.createLink}`,
      };
      links.set(instanceId, { ...link, url: null });
      return link;
    },
  };
}
