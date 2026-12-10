import '@zapet/ui/tokens.css';
import '@zapet/ui/components.css';
import '@zapet/ui/shell.css';
import './shell/shell.css';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { createBrowserRouter, RouterProvider } from 'react-router';
import {
  createProjectsApi,
  createSessionApi,
  type ShellServices,
  shellRoutes,
  workspaceFromProjects,
} from './shell';

async function services(): Promise<ShellServices> {
  // Só no `pnpm dev`: `VITE_FAKE_SESSION=sandbox` (ou `live`) abre a casca com dados falsos.
  if (import.meta.env.DEV && import.meta.env.VITE_FAKE_SESSION) {
    const fakes = await import('./shell/testing/fakes');
    const workspace =
      import.meta.env.VITE_FAKE_SESSION === 'live'
        ? fakes.fakeLiveWorkspace
        : fakes.fakeSandboxWorkspace;
    return { session: fakes.createFakeSession(), loadWorkspace: async () => workspace };
  }
  const apiUrl = import.meta.env.VITE_API_URL;
  if (!apiUrl) throw new Error('Falta VITE_API_URL na configuração do build do painel.');
  return {
    session: createSessionApi({ baseUrl: apiUrl }),
    loadWorkspace: workspaceFromProjects(createProjectsApi({ baseUrl: apiUrl })),
  };
}

const root = document.getElementById('root');
if (!root) throw new Error('Falta o elemento #root no index.html.');

const router = createBrowserRouter(shellRoutes({ services: await services() }));

createRoot(root).render(
  <StrictMode>
    <RouterProvider router={router} />
  </StrictMode>,
);
