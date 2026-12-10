// Servidor falso de API keys, em memória: para os testes e para olhar a tela no `pnpm dev` sem
// API. Faz o papel das rotas `/dashboard/keys`, e também de renomear e trocar, que a API ainda
// não tem. Os nomes são os dos quadros de design (inventados); as keys não valem nada.
import {
  type ApiKeyItem,
  type CreatedKey,
  type KeyMode,
  type KeysApi,
  REVOKED_VISIBLE_DAYS,
  ROTATION_GRACE_HOURS,
} from '../api';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const before = (now: Date, ms: number): string => new Date(now.getTime() - ms).toISOString();

/** Quadro 01: keys de produção de três projetos, com os avisos da folha S1. */
export function fakeLiveKeys(now: Date = new Date()): ApiKeyItem[] {
  const key = (
    id: string,
    projectId: string,
    name: string,
    prefix: string,
    createdDays: number,
    rest: Partial<ApiKeyItem> = {},
  ): ApiKeyItem => ({
    id,
    projectId,
    mode: 'live',
    name,
    prefix,
    status: 'active',
    createdAt: before(now, createdDays * DAY),
    lastUsedAt: null,
    revokedAt: null,
    ...rest,
  });
  return [
    key('key_fake_vercel', 'proj_fake_padrao', 'Produção · Vercel', 'zp_live_7Kx2', 190, {
      lastUsedAt: before(now, 3 * MINUTE),
      lastUsedIps: 2,
    }),
    key(
      'key_fake_supabase',
      'proj_fake_padrao',
      'Edge Function do Supabase — backup do webhook de pedidos',
      'zp_live_Qm4T',
      150,
      { lastUsedAt: before(now, 61 * DAY) },
    ),
    key(
      'key_fake_lovable',
      'proj_fake_agenda',
      'Lovable · app de agendamentos',
      'zp_live_Lc9a',
      7,
      { lastUsedAt: before(now, HOUR), browserBlockedToday: 12 },
    ),
    key(
      'key_fake_lovable_antiga',
      'proj_fake_agenda',
      'Lovable · app de agendamentos (antiga)',
      'zp_live_Ab3k',
      40,
      {
        lastUsedAt: before(now, 20 * MINUTE),
        expiresAt: new Date(now.getTime() + 18 * HOUR).toISOString(),
      },
    ),
    key('key_fake_n8n', 'proj_fake_pos', 'n8n · automação de lembretes', 'zp_live_Hy6R', 19, {
      lastUsedAt: before(now, 2 * DAY),
      lastUsedBy: 'n8n',
    }),
    key('key_fake_bot', 'proj_fake_pos', 'Bot de teste antigo', 'zp_live_Wn2e', 90, {
      status: 'revoked',
      revokedAt: before(now, 10 * DAY),
    }),
  ];
}

/** Uma key de teste já criada, para quem volta à tela no modo Teste. */
export function fakeTestKeys(now: Date = new Date()): ApiKeyItem[] {
  return [
    {
      id: 'key_fake_teste',
      projectId: 'proj_fake_padrao',
      mode: 'test',
      name: 'Key de teste',
      prefix: 'zp_test_4fK9',
      status: 'active',
      createdAt: before(now, 2 * DAY),
      lastUsedAt: before(now, 5 * MINUTE),
      revokedAt: null,
    },
  ];
}

export interface FakeKeysOptions {
  /** Keys que já existem. Padrão: nenhuma. */
  readonly keys?: readonly ApiKeyItem[];
  readonly now?: () => Date;
  /** Quantas listagens falham antes de dar certo; `true` falha sempre. */
  readonly failList?: number | boolean;
  /** O erro das listagens que falham. Padrão: falha sem resposta da API. */
  readonly listError?: Error;
  /** `true` falha sem resposta da API; um `Error` é lançado como veio (ex.: `KeysRequestError`). */
  readonly failCreate?: boolean | Error;
  readonly failRevoke?: boolean | Error;
  readonly failRename?: boolean | Error;
  readonly failRotate?: boolean | Error;
  /** A listagem só termina quando `release()` for chamado (para ver o quadro 05). */
  readonly holdList?: boolean;
  /** `false` tira renomear e trocar, como a API de hoje. Padrão: `true`. */
  readonly extras?: boolean;
}

export interface FakeKeys extends KeysApi {
  readonly calls: { list: number; create: number; revoke: number; rename: number; rotate: number };
  /** Todas as keys, como o servidor as teria. */
  all(): readonly ApiKeyItem[];
  /** As keys inteiras que este servidor já entregou, na ordem. Só para os testes conferirem. */
  secrets(): readonly string[];
  /** Solta a listagem presa por `holdList`. */
  release(): void;
}

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';

export function createFakeKeys(options: FakeKeysOptions = {}): FakeKeys {
  const now = options.now ?? (() => new Date());
  let keys: ApiKeyItem[] = [...(options.keys ?? [])];
  let failures = options.failList === true ? Number.POSITIVE_INFINITY : options.failList || 0;
  let holding = options.holdList ?? false;
  const held: (() => void)[] = [];
  const handed: string[] = [];
  const calls = { list: 0, create: 0, revoke: 0, rename: 0, rotate: 0 };
  let serial = 0;

  const fail = (option: boolean | Error | undefined, message: string): void => {
    if (option) throw option instanceof Error ? option : new Error(message);
  };
  const find = (id: string): ApiKeyItem => {
    const key = keys.find((item) => item.id === id);
    if (!key) throw new Error(`key ${id} não existe no servidor falso`);
    return key;
  };
  const replace = (next: ApiKeyItem): ApiKeyItem => {
    keys = keys.map((item) => (item.id === next.id ? next : item));
    return next;
  };
  const mint = (projectId: string, mode: KeyMode, name: string | null): CreatedKey => {
    serial += 1;
    // Determinístico de propósito: os testes conferem o texto, e isto não é segredo de nada.
    const body = Array.from(
      { length: 24 },
      (_, index) => ALPHABET[(serial * 7 + index * 13) % ALPHABET.length],
    ).join('');
    const secret = `zp_${mode}_${body}`;
    const key: ApiKeyItem = {
      id: `key_fake_nova${serial}`,
      projectId,
      mode,
      name,
      prefix: secret.slice(0, `zp_${mode}_`.length + 4),
      status: 'active',
      createdAt: now().toISOString(),
      lastUsedAt: null,
      revokedAt: null,
    };
    keys = [key, ...keys];
    handed.push(secret);
    return { key, secret };
  };

  const fake: FakeKeys = {
    calls,
    all: () => keys,
    secrets: () => handed,
    release() {
      holding = false;
      for (const resolve of held.splice(0)) resolve();
    },
    async list({ projectId, mode }) {
      calls.list += 1;
      if (holding) await new Promise<void>((resolve) => held.push(resolve));
      if (failures > 0) {
        failures -= 1;
        throw options.listError ?? new Error('falha simulada ao listar as keys');
      }
      const oldest = now().getTime() - REVOKED_VISIBLE_DAYS * DAY;
      return keys.filter(
        (key) =>
          key.mode === mode &&
          (projectId === 'all' || key.projectId === projectId) &&
          (key.revokedAt === null || new Date(key.revokedAt).getTime() >= oldest),
      );
    },
    async create({ projectId, mode, name }) {
      calls.create += 1;
      fail(options.failCreate, 'falha simulada ao criar a key');
      return mint(projectId, mode, name);
    },
    async revoke(id) {
      calls.revoke += 1;
      fail(options.failRevoke, 'falha simulada ao revogar a key');
      const key = find(id);
      if (key.revokedAt !== null) return key;
      const { expiresAt: _expiresAt, ...rest } = key;
      return replace({ ...rest, status: 'revoked', revokedAt: now().toISOString() });
    },
  };
  if (options.extras === false) return fake;
  return Object.assign(fake, {
    async rename(id: string, name: string): Promise<ApiKeyItem> {
      calls.rename += 1;
      fail(options.failRename, 'falha simulada ao renomear a key');
      return replace({ ...find(id), name });
    },
    async rotate(id: string): Promise<CreatedKey> {
      calls.rotate += 1;
      fail(options.failRotate, 'falha simulada ao trocar a key');
      const old = find(id);
      const created = mint(old.projectId, old.mode, old.name);
      replace({
        ...old,
        name: `${old.name ?? 'Sem nome'} (antiga)`,
        expiresAt: new Date(now().getTime() + ROTATION_GRACE_HOURS * HOUR).toISOString(),
      });
      return created;
    },
  } satisfies Pick<KeysApi, 'rename' | 'rotate'>);
}
