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
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { createBrowserRouter, RouterProvider } from 'react-router';
import { Agentes, type AgentesApi, createAgentesApi } from './agentes';
import { createAuthApi, createTurnstile, Entrada, type EntradaServices } from './auth';
import { createInicioApi, Inicio, type InicioApi } from './inicio';
import { createInstanciasApi, Instancias, type InstanciasApi } from './instancias';
import { createKeysApi, Keys, type KeysApi } from './keys';
import { createPlaygroundApi, Playground, type PlaygroundApi } from './playground';
import {
  createProjectsApi,
  createSessionApi,
  type ShellServices,
  shellRoutes,
  workspaceFromProjects,
} from './shell';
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
}

async function services(): Promise<Services> {
  // Só no `pnpm dev`: `VITE_FAKE_SESSION` abre o painel com dados falsos, sem API.
  // `sandbox` e `live` já entram logados; `entrada` começa sem sessão, para ver a Entrada;
  // `primeiro-acesso` começa logado e sem conta, nas duas perguntas.
  if (import.meta.env.DEV && import.meta.env.VITE_FAKE_SESSION) {
    const shellFakes = await import('./shell/testing/fakes');
    const authFakes = await import('./auth/testing/fakes');
    const server = authFakes.createFakeAuthServer();
    const fake = { baseUrl: authFakes.FAKE_API_URL, fetch: server.fetch };
    const entrada = { auth: createAuthApi(fake), turnstile: authFakes.createFakeTurnstile() };
    const mode = import.meta.env.VITE_FAKE_SESSION;
    if (mode === 'entrada' || mode === 'primeiro-acesso') {
      if (mode === 'primeiro-acesso') {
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
    };
  }
  const apiUrl = import.meta.env.VITE_API_URL;
  if (!apiUrl) throw new Error('Falta VITE_API_URL na configuração do build do painel.');
  const siteKey = import.meta.env.VITE_TURNSTILE_SITE_KEY;
  if (!siteKey) {
    throw new Error('Falta VITE_TURNSTILE_SITE_KEY na configuração do build do painel.');
  }
  const session = createSessionApi({ baseUrl: apiUrl });
  return {
    shell: {
      session,
      loadWorkspace: workspaceFromProjects(createProjectsApi({ baseUrl: apiUrl })),
    },
    entrada: {
      session,
      auth: createAuthApi({ baseUrl: apiUrl }),
      turnstile: createTurnstile(siteKey),
    },
    inicio: { api: createInicioApi({ baseUrl: apiUrl }), apiOrigin: apiUrl },
    instancias: createInstanciasApi({ baseUrl: apiUrl }),
    webhooks: createWebhooksApi({ baseUrl: apiUrl }),
    keys: createKeysApi({ baseUrl: apiUrl }),
    playground: { api: createPlaygroundApi({ baseUrl: apiUrl }), apiOrigin: apiUrl },
    agentes: createAgentesApi({ baseUrl: apiUrl }),
  };
}

const root = document.getElementById('root');
if (!root) throw new Error('Falta o elemento #root no index.html.');

const { shell, entrada, inicio, instancias, webhooks, keys, playground, agentes } =
  await services();
const router = createBrowserRouter(
  shellRoutes({
    services: shell,
    entrada: <Entrada services={entrada} />,
    pages: {
      ...(inicio && { inicio: <Inicio api={inicio.api} apiOrigin={inicio.apiOrigin} /> }),
      ...(instancias && { instancias: <Instancias api={instancias} /> }),
      ...(webhooks && { webhooks: <Webhooks api={webhooks} /> }),
      ...(keys && { keys: <Keys api={keys} /> }),
      ...(playground && {
        playground: <Playground api={playground.api} apiOrigin={playground.apiOrigin} />,
      }),
      ...(agentes && { agentes: <Agentes api={agentes} /> }),
    },
  }),
);

createRoot(root).render(
  <StrictMode>
    <RouterProvider router={router} />
  </StrictMode>,
);
