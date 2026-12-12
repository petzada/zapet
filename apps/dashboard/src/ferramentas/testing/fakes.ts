// Servidor falso de Ferramentas de IA, em memória: para os testes e para olhar as telas no
// `pnpm dev` sem API. Faz o papel das rotas `/dashboard/mcp/*` (F5-03). Os nomes são os dos
// quadros de design (inventados); nenhum código ou token aqui vale nada.
import type {
  AuthorizeChoice,
  AuthorizeInfo,
  AuthorizeResult,
  ConnectedTool,
  FerramentasApi,
} from '../api';
import type { CliLoginApi, CliLoginView } from '../cli';
import { FerramentasRequestError } from '../http';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const before = (now: Date, ms: number): string => new Date(now.getTime() - ms).toISOString();

/** Pedido OAuth de exemplo, como o servidor manda para `/autorizar` (a assinatura é de mentira). */
export const FAKE_OAUTH_QUERY =
  'response_type=code&client_id=fake_cursor&redirect_uri=http%3A%2F%2F127.0.0.1%3A33418%2Fcallback&code_challenge=fake&code_challenge_method=S256&state=fake&exp=1&sig=fake';

export const FAKE_EMAIL = 'rafaela.albuquerque@clinicasorrisointegrada.com.br';

/** Quadro 01: o que está conectado a "Meu projeto" (e uma de outro projeto). */
export function fakeTools(now: Date = new Date()): ConnectedTool[] {
  const tool = (
    id: string,
    clientName: string | null,
    rest: Partial<ConnectedTool> = {},
  ): ConnectedTool => ({
    id,
    projectId: 'proj_fake_padrao',
    projectName: 'Meu projeto',
    mode: 'test',
    clientName,
    clientId: `client_${id}`,
    userEmail: FAKE_EMAIL,
    status: 'active',
    authorizedAt: before(now, 12 * DAY),
    lastUsedAt: null,
    revokedAt: null,
    ...rest,
  });
  return [
    tool('mcpa_fake_cursor', 'Cursor', { mode: 'live', lastUsedAt: before(now, 2 * MINUTE) }),
    tool('mcpa_fake_claude', 'Claude Code', {
      userEmail: 'joao.pedro@clinicasorrisointegrada.com.br',
      lastUsedAt: before(now, 20 * HOUR),
    }),
    tool('mcpa_fake_windsurf', 'Windsurf', {
      mode: 'live',
      userEmail: 'joao.pedro@clinicasorrisointegrada.com.br',
      authorizedAt: before(now, 80 * DAY),
      lastUsedAt: before(now, 34 * DAY),
    }),
    tool('mcpa_fake_agenda', 'Claude', {
      projectId: 'proj_fake_agenda',
      projectName: 'Agendamentos',
    }),
  ];
}

export interface FakeFerramentasOptions {
  readonly tools?: ConnectedTool[];
  readonly now?: () => Date;
  /** Quem está pedindo em `/autorizar`. */
  readonly info?: Partial<AuthorizeInfo>;
  /** A lista nunca responde (esqueleto). */
  readonly holdList?: boolean;
  /** A lista falha (card de erro). */
  readonly failList?: boolean;
  /** O pedido OAuth expirou ou foi adulterado (`invalid_request`). */
  readonly expired?: boolean;
  /** Sem sessão na API (401). */
  readonly signedOut?: boolean;
  /** Endereço de volta que a "ferramenta" registrou. */
  readonly redirectUri?: string;
  /** Desconectar falha. */
  readonly failRevoke?: boolean;
}

export interface FakeFerramentas extends FerramentasApi {
  readonly calls: {
    list: (string | null)[];
    revoke: string[];
    authorizeInfo: string[];
    authorize: AuthorizeChoice[];
  };
  /** Simula uma ferramenta autorizada em outra aba. */
  connect(tool: ConnectedTool): void;
}

export function createFakeFerramentas(options: FakeFerramentasOptions = {}): FakeFerramentas {
  const now = options.now ?? (() => new Date());
  let tools = options.tools ? [...options.tools] : [];
  const calls: FakeFerramentas['calls'] = {
    list: [],
    revoke: [],
    authorizeInfo: [],
    authorize: [],
  };
  const redirectUri = options.redirectUri ?? 'http://127.0.0.1:33418/callback';
  const info: AuthorizeInfo = {
    clientId: 'fake_cursor',
    clientName: 'Cursor',
    userEmail: FAKE_EMAIL,
    projects: [
      { id: 'proj_fake_padrao', name: 'Clínica Sorriso Odontologia Integrada', isDefault: true },
      { id: 'proj_fake_agenda', name: 'Agendamentos', isDefault: false },
    ],
    defaultMode: 'test',
    accountStatus: 'active',
    ...options.info,
  };
  const problem = (status: number, code: string, detail: string) =>
    new FerramentasRequestError(status, { code, detail });
  const guard = () => {
    if (options.signedOut) throw problem(401, 'invalid_api_key', 'Sessão ausente ou expirada.');
  };

  return {
    calls,
    connect(tool) {
      tools = [tool, ...tools];
    },
    async list(projectId) {
      calls.list.push(projectId);
      guard();
      if (options.holdList) return new Promise<never>(() => undefined);
      if (options.failList) throw new Error('falha simulada');
      return tools.filter((tool) => projectId === null || tool.projectId === projectId);
    },
    async revoke(id) {
      calls.revoke.push(id);
      guard();
      if (options.failRevoke) throw problem(500, 'internal_error', 'Falha simulada.');
      const found = tools.find((tool) => tool.id === id);
      if (!found) throw problem(404, 'not_found', 'Autorização não encontrada.');
      const revoked: ConnectedTool = {
        ...found,
        status: 'revoked',
        revokedAt: now().toISOString(),
      };
      tools = tools.map((tool) => (tool.id === id ? revoked : tool));
      return revoked;
    },
    async authorizeInfo(oauthQuery) {
      calls.authorizeInfo.push(oauthQuery);
      guard();
      if (options.expired) {
        throw problem(400, 'invalid_request', 'O pedido de autorização expirou ou não é válido.');
      }
      return info;
    },
    async authorize(choice): Promise<AuthorizeResult> {
      calls.authorize.push(choice);
      guard();
      if (options.expired) {
        throw problem(400, 'invalid_request', 'O pedido de autorização expirou ou não é válido.');
      }
      if (!choice.accept) {
        return {
          redirectUrl: `${redirectUri}?error=access_denied&state=fake`,
          authorizationId: null,
        };
      }
      const project = info.projects.find((p) => p.id === choice.projectId);
      if (!project) throw problem(404, 'not_found', 'Projeto não encontrado nesta conta.');
      const id = `mcpa_fake_${calls.authorize.length}`;
      tools = [
        {
          id,
          projectId: project.id,
          projectName: project.name,
          mode: choice.mode,
          clientName: info.clientName,
          clientId: info.clientId,
          userEmail: info.userEmail,
          status: 'active',
          authorizedAt: now().toISOString(),
          lastUsedAt: null,
          revokedAt: null,
        },
        ...tools,
      ];
      return { redirectUrl: `${redirectUri}?code=fake_code&state=fake`, authorizationId: id };
    },
  };
}

/* ── Login do terminal (F5-02) ── */

export interface FakeCliLoginOptions {
  /** Pedidos por código (`WDJB-MJHT`); padrão: um de outra rede e um da mesma rede. */
  readonly logins?: CliLoginView[];
  readonly now?: () => Date;
  readonly signedOut?: boolean;
  /** O pedido vence entre a página abrir e o clique. */
  readonly expireOnDecide?: boolean;
}

export interface FakeCliLogin extends CliLoginApi {
  readonly calls: { view: string[]; approve: [string, string][]; deny: string[] };
}

/** Pedido de exemplo: `WDJB-MJHT` de outra rede (São Paulo), como no quadro 06. */
export function fakeCliLogin(
  now: Date = new Date(),
  rest: Partial<CliLoginView> = {},
): CliLoginView {
  return {
    status: 'pending',
    userCode: 'WDJB-MJHT',
    deviceName: 'MacBook-da-Rafaela',
    createdAt: new Date(now.getTime() - 40_000).toISOString(),
    expiresAt: new Date(now.getTime() + 560_000).toISOString(),
    requestIp: '200.155.10.24',
    requestCountry: 'BR',
    requestCity: 'São Paulo',
    sameNetwork: false,
    ...rest,
  };
}

export function createFakeCliLogin(options: FakeCliLoginOptions = {}): FakeCliLogin {
  const now = options.now ?? (() => new Date());
  const logins = new Map(
    (
      options.logins ?? [
        fakeCliLogin(now()),
        fakeCliLogin(now(), { userCode: 'BCDF-GHJK', sameNetwork: true }),
      ]
    ).map((login) => [login.userCode, login]),
  );
  const calls: FakeCliLogin['calls'] = { view: [], approve: [], deny: [] };
  const find = (code: string): CliLoginView => {
    if (options.signedOut) {
      throw new FerramentasRequestError(401, { code: 'invalid_api_key', detail: 'Sem sessão.' });
    }
    const login = logins.get(code);
    if (!login) {
      throw new FerramentasRequestError(404, {
        code: 'not_found',
        detail: 'Nenhum pedido de login com este código.',
      });
    }
    return login;
  };
  const decide = (code: string, status: CliLoginView['status']): CliLoginView => {
    const login = find(code);
    const next: CliLoginView = {
      ...login,
      status: options.expireOnDecide
        ? 'expired'
        : login.status === 'pending'
          ? status
          : login.status,
    };
    logins.set(code, next);
    return next;
  };
  return {
    calls,
    async view(code) {
      calls.view.push(code);
      return find(code);
    },
    async approve(code, projectId) {
      calls.approve.push([code, projectId]);
      return decide(code, 'approved');
    },
    async deny(code) {
      calls.deny.push(code);
      return decide(code, 'denied');
    },
  };
}
