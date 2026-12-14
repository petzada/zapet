import '@zapet/ui/tokens.css';
import '@zapet/ui/components.css';
import '@zapet/ui/shell.css';
import './shell/shell.css';
import './auth/entrada.css';
import './inicio/inicio.css';
import './instancias/instancias.css';
import './webhooks/webhooks.css';
import './keys/keys.css';
import './playground/playground.css';
import './agentes/agentes.css';
import './ferramentas/ferramentas.css';
import './inbox/inbox.css';
import './time/time.css';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { createBrowserRouter, RouterProvider } from 'react-router';
import { Agentes, type AgentesApi, createAgentesApi } from './agentes';
import { createAuthApi, createTurnstile, Entrada, type EntradaServices } from './auth';
import {
  Autorizar,
  type CliLoginApi,
  createCliLoginApi,
  createFerramentasApi,
  type FerramentasApi,
  Terminal,
} from './ferramentas';
import { createInboxApi, Inbox, type InboxApi } from './inbox';
import { createInicioApi, Inicio, type InicioApi } from './inicio';
import { createInstanciasApi, Instancias, type InstanciasApi } from './instancias';
import { createKeysApi, Keys, type KeysApi } from './keys';
import { createPlaygroundApi, Playground, type PlaygroundApi } from './playground';
import {
  createProjectsApi,
  createSessionApi,
  type ProjectsApi,
  type ShellServices,
  shellRoutes,
  workspaceFromProjects,
} from './shell';
import {
  createTeamInviteLinkApi,
  createTimeApi,
  inviteFromPreview,
  Time,
  type TimeApi,
} from './time';
import { createWebhooksApi, Webhooks, type WebhooksApi } from './webhooks';

interface Services {
  readonly shell: ShellServices;
  readonly entrada: EntradaServices;
  /** Sandbox do Início (F2-22): rotas `/dashboard/inicio/*` da API (F2-15), ou o fake no dev. */
  readonly inicio?: { readonly api: InicioApi; readonly apiOrigin: string };
  /** Instâncias (F2-24, F3-20): rotas `/dashboard/instances` da API, ou o fake no dev. */
  readonly instancias?: InstanciasApi;
  /** Webhooks (F2-26): rotas `/dashboard/webhooks/*` da API (F2-10 a F2-12), ou o fake no dev. */
  readonly webhooks?: WebhooksApi;
  /** API keys (F2-25): rotas `/dashboard/keys` da API (F2-03), ou o fake no dev. */
  readonly keys?: KeysApi;
  /** Playground (F2-23): rotas `/dashboard/playground/*` da API, ou o fake no dev. */
  readonly playground?: { readonly api: PlaygroundApi; readonly apiOrigin: string };
  /** Agentes (F8-08): rotas `/dashboard/agents` da API (F8-03, F8-04), ou o fake no dev. */
  readonly agentes?: AgentesApi;
  /** Inbox (F3-21): rotas `/dashboard/inbox/*` da API (F3-06, F3-08, F8-02), ou o fake no dev. */
  readonly inbox?: InboxApi;
  /**
   * Ferramentas de IA (F5-08): rotas `/dashboard/mcp/*` da API (F5-03), ou o fake no dev. A
   * página `/autorizar` usa o mesmo cliente. `redirect` só no fake: lá não há ferramenta esperando.
   */
  readonly ferramentas?: {
    readonly api: FerramentasApi;
    readonly apiOrigin: string;
    readonly redirect?: (url: string) => void;
  };
  /** Autorizar o terminal (F5-02): rotas `/dashboard/cli-login/*`, ou o fake no dev. */
  readonly terminal?: { readonly api: CliLoginApi; readonly projects: ProjectsApi };
  /** Time e marca (F7-02): rotas `/dashboard/team` e `/dashboard/brand`, ou o fake no dev. */
  readonly time?: TimeApi;
}

async function services(): Promise<Services> {
  // Só no `pnpm dev`: `VITE_FAKE_SESSION` abre o painel com dados falsos, sem API.
  // `sandbox` e `live` já entram logados; `entrada` começa sem sessão, para ver a Entrada;
  // `primeiro-acesso` começa logado e sem conta, nas duas perguntas; `membro-removido` também,
  // mas no beta fechado e sem convite do beta (o aceite mostra o card de quem saiu do time).
  if (import.meta.env.DEV && import.meta.env.VITE_FAKE_SESSION) {
    const shellFakes = await import('./shell/testing/fakes');
    const authFakes = await import('./auth/testing/fakes');
    const mode = import.meta.env.VITE_FAKE_SESSION;
    const removed = mode === 'membro-removido';
    const server = authFakes.createFakeAuthServer(
      removed ? { signupOpen: false, identities: [shellFakes.fakeMe.user.email] } : {},
    );
    const fake = { baseUrl: authFakes.FAKE_API_URL, fetch: server.fetch };
    const entrada = { auth: createAuthApi(fake), turnstile: authFakes.createFakeTurnstile() };
    if (mode === 'entrada' || mode === 'primeiro-acesso' || removed) {
      if (mode === 'primeiro-acesso' || removed) {
        server.signInWithGoogle(shellFakes.fakeMe.user.email, shellFakes.fakeMe.user.name);
      }
      const session = createSessionApi(fake);
      return {
        shell: { session },
        entrada: { ...entrada, session, whatsapp: authFakes.createFakeWhatsapp() },
      };
    }
    const workspace =
      mode === 'live' ? shellFakes.fakeLiveWorkspace : shellFakes.fakeSandboxWorkspace;
    const session = shellFakes.createFakeSession();
    const inicioFakes = await import('./inicio/testing/fakes');
    const instanciasFakes = await import('./instancias/testing/fakes');
    const webhooksFakes = await import('./webhooks/testing/fakes');
    const keysFakes = await import('./keys/testing/fakes');
    const playgroundFakes = await import('./playground/testing/fakes');
    const agentesFakes = await import('./agentes/testing/fakes');
    const ferramentasFakes = await import('./ferramentas/testing/fakes');
    const inboxFakes = await import('./inbox/testing/fakes');
    const timeFakes = await import('./time/testing/fakes');
    return {
      shell: { session, loadWorkspace: async () => workspace },
      entrada: { ...entrada, session },
      // Um agente "envia" a 1ª mensagem 6 s depois da instância criada, para ver a celebração.
      inicio: {
        api: inicioFakes.createFakeInicio({
          autoFirstMessageMs: 6000,
          // `VITE_FAKE_INICIO=producao`: começa no passo 5, e o app "faz" a 1ª chamada com
          // `zp_live_` 8 s depois da key criada, para ver o passo concluir.
          ...(import.meta.env.VITE_FAKE_INICIO === 'producao' && {
            snapshot: inicioFakes.fakeReadyForProduction(),
            autoLiveCallMs: 8000,
          }),
          // Exemplo visível do bloco "segredo mostrado uma vez"; não é segredo de nada.
          webhookSecret: inicioFakes.FAKE_WEBHOOK_SECRET,
        }),
        apiOrigin: import.meta.env.VITE_API_URL ?? authFakes.FAKE_API_URL,
      },
      // Produção começa no quadro 01 (Agentes 10 + 2 extras, uma caiu, uma espera o QR, duas
      // excluídas); o QR "conecta" sozinho na 3ª leitura, para ver a tela mudar.
      instancias: instanciasFakes.createFakeInstancias(
        mode === 'live'
          ? {
              instances: [...instanciasFakes.fakeInstances, ...instanciasFakes.fakeLiveInstances()],
              summary: instanciasFakes.fakeLiveSummary,
              deleted: instanciasFakes.fakeDeleted(),
              autoScanAfter: 3,
            }
          : {},
      ),
      // Produção já com endpoint e entregas (quadro 01); o sandbox começa sem endpoint (quadro 02).
      webhooks: webhooksFakes.createFakeWebhooks(
        mode === 'live'
          ? { endpoint: webhooksFakes.fakeEndpoint(), deliveries: webhooksFakes.fakeDeliveries() }
          : {},
      ),
      // Produção vem com as keys do quadro 01; o modo Teste começa vazio, para ver a 1ª key.
      keys: keysFakes.createFakeKeys({ keys: keysFakes.fakeLiveKeys() }),
      // Sandbox começa na 1ª vez (quadro 02), para ver a celebração; produção já com conversa.
      playground: {
        api: playgroundFakes.createFakePlayground({
          firstMessageAt: mode === 'live' ? new Date().toISOString() : null,
        }),
        apiOrigin: import.meta.env.VITE_API_URL ?? authFakes.FAKE_API_URL,
      },
      // Agentes 3 com 4 agentes (quadro 01). `VITE_FAKE_AGENTES` troca o cenário:
      // `80` (faixa dos 80%), `folga` (passou do incluído), `parado` (120%), `api` (plano só
      // API, quadro 09), `guardados` (voltou para o plano API), `vazio` (nenhum agente).
      agentes: agentesFakes.fakeScenario(import.meta.env.VITE_FAKE_AGENTES),
      // Quadro 01 em produção (no modo teste, nenhuma conversa). `VITE_FAKE_INBOX`: `7` (histórico
      // de 7 dias, folha S3) ou `vazio` (quadro 04).
      inbox: inboxFakes.fakeScenario(import.meta.env.VITE_FAKE_INBOX),
      // Produção já com as ferramentas do quadro 01; o sandbox começa sem nenhuma (quadro 02).
      // Em `/autorizar`, abra com `?client_id=...` (ex.: o FAKE_OAUTH_QUERY dos fakes).
      ferramentas: {
        api: ferramentasFakes.createFakeFerramentas(
          mode === 'live' ? { tools: ferramentasFakes.fakeTools() } : {},
        ),
        apiOrigin: import.meta.env.VITE_API_URL ?? authFakes.FAKE_API_URL,
        // No dev não há ferramenta esperando: a página fica no "conectado".
        redirect: () => undefined,
      },
      // Agentes 10 com dono (time e marca). `VITE_FAKE_TIME`: `member` (só vê), `brand` (Agentes 3:
      // marca sim, time bloqueado) ou `none` (abaixo do Agentes 3: tudo bloqueado).
      time: timeFakes.createFakeTime(
        import.meta.env.VITE_FAKE_TIME === 'member'
          ? { role: 'member' }
          : import.meta.env.VITE_FAKE_TIME === 'brand'
            ? { tier: 'brand' }
            : import.meta.env.VITE_FAKE_TIME === 'none'
              ? { tier: 'none' }
              : { takenSubdomains: ['ocupado'] },
      ),
      // `/cli?code=WDJB-MJHT` é um pedido de outra rede; `/cli?code=BCDF-GHJK`, da mesma rede.
      terminal: {
        api: ferramentasFakes.createFakeCliLogin(),
        projects: { list: async () => [...workspace.projects] },
      },
    };
  }
  const apiUrl = import.meta.env.VITE_API_URL;
  if (!apiUrl) throw new Error('Falta VITE_API_URL na configuração do build do painel.');
  const siteKey = import.meta.env.VITE_TURNSTILE_SITE_KEY;
  if (!siteKey) {
    throw new Error('Falta VITE_TURNSTILE_SITE_KEY na configuração do build do painel.');
  }
  const session = createSessionApi({ baseUrl: apiUrl });
  const teamInvites = createTeamInviteLinkApi({ baseUrl: apiUrl });
  return {
    shell: {
      session,
      loadWorkspace: workspaceFromProjects(createProjectsApi({ baseUrl: apiUrl })),
    },
    entrada: {
      session,
      auth: createAuthApi({ baseUrl: apiUrl }),
      turnstile: createTurnstile(siteKey),
      // Convite para o time (F7-02, quadro 07): quem entra por ele pula as perguntas.
      invites: async (token) => {
        const preview = await teamInvites.preview(token);
        return preview ? inviteFromPreview(preview) : null;
      },
      acceptInvite: (token, termsVersion) => teamInvites.accept(token, termsVersion),
    },
    inicio: { api: createInicioApi({ baseUrl: apiUrl }), apiOrigin: apiUrl },
    instancias: createInstanciasApi({ baseUrl: apiUrl }),
    webhooks: createWebhooksApi({ baseUrl: apiUrl }),
    keys: createKeysApi({ baseUrl: apiUrl }),
    playground: { api: createPlaygroundApi({ baseUrl: apiUrl }), apiOrigin: apiUrl },
    agentes: createAgentesApi({ baseUrl: apiUrl }),
    inbox: createInboxApi({ baseUrl: apiUrl }),
    ferramentas: { api: createFerramentasApi({ baseUrl: apiUrl }), apiOrigin: apiUrl },
    terminal: {
      api: createCliLoginApi({ baseUrl: apiUrl }),
      projects: createProjectsApi({ baseUrl: apiUrl }),
    },
    time: createTimeApi({ baseUrl: apiUrl }),
  };
}

const root = document.getElementById('root');
if (!root) throw new Error('Falta o elemento #root no index.html.');

const {
  shell,
  entrada,
  inicio,
  instancias,
  webhooks,
  keys,
  playground,
  agentes,
  inbox,
  ferramentas,
  terminal,
  time,
} = await services();
const router = createBrowserRouter(
  shellRoutes({
    services: shell,
    entrada: <Entrada services={entrada} />,
    ...(terminal && {
      terminal: (
        <Terminal api={terminal.api} session={shell.session} projects={terminal.projects} />
      ),
    }),
    ...(ferramentas && {
      autorizar: (
        <Autorizar
          api={ferramentas.api}
          session={shell.session}
          {...(ferramentas.redirect && { redirect: ferramentas.redirect })}
        />
      ),
    }),
    pages: {
      ...(inicio && { inicio: <Inicio api={inicio.api} apiOrigin={inicio.apiOrigin} /> }),
      ...(instancias && { instancias: <Instancias api={instancias} /> }),
      ...(webhooks && { webhooks: <Webhooks api={webhooks} /> }),
      ...(keys && {
        keys: (
          <Keys
            api={keys}
            {...(ferramentas && {
              tools: { api: ferramentas.api, apiOrigin: ferramentas.apiOrigin },
            })}
          />
        ),
      }),
      ...(playground && {
        playground: <Playground api={playground.api} apiOrigin={playground.apiOrigin} />,
      }),
      ...(agentes && { agentes: <Agentes api={agentes} /> }),
      ...(inbox && { inbox: <Inbox api={inbox} /> }),
      ...(time && { time: <Time api={time} /> }),
    },
  }),
);

createRoot(root).render(
  <StrictMode>
    <RouterProvider router={router} />
  </StrictMode>,
);
