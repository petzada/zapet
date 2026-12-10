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

const API_URL = import.meta.env.VITE_API_URL ?? 'https://api.zapet.com.br';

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
  return {
    session: createSessionApi({ baseUrl: API_URL }),
    loadWorkspace: workspaceFromProjects(createProjectsApi({ baseUrl: API_URL })),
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
