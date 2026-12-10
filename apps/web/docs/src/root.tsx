import { THEME_STORAGE_KEY } from '@zapet/ui';
import { RootProvider } from 'fumadocs-ui/provider/react-router';
import type { ReactNode } from 'react';
import {
  isRouteErrorResponse,
  Links,
  Meta,
  Outlet,
  Scripts,
  ScrollRestoration,
} from 'react-router';
// Ordem: o CSS pronto do Fumadocs, os tokens do Zapet e, por último, a ponte entre os dois.
import 'fumadocs-ui/style.css';
import '@zapet/ui/tokens.css';
import './docs.css';

export function Layout({ children }: { children: ReactNode }) {
  return (
    // O tema é gravado no <html> pelo script do RootProvider, antes da primeira pintura.
    <html lang="pt-BR" suppressHydrationWarning>
      <head>
        <meta charSet="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <meta name="color-scheme" content="light dark" />
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="anonymous" />
        <Meta />
        <Links />
      </head>
      <body>
        {children}
        <ScrollRestoration />
        <Scripts />
      </body>
    </html>
  );
}

export default function App() {
  return (
    <RootProvider
      // A busca entra junto com os guias; por enquanto o menu lateral cobre tudo.
      search={{ enabled: false }}
      // `data-theme` é o seletor dos tokens do Zapet; `class` é o do Fumadocs.
      theme={{
        attribute: ['class', 'data-theme'],
        storageKey: THEME_STORAGE_KEY,
        defaultTheme: 'system',
        enableSystem: true,
      }}
    >
      <Outlet />
    </RootProvider>
  );
}

export function ErrorBoundary({ error }: { error: unknown }) {
  const notFound = isRouteErrorResponse(error) && error.status === 404;
  return (
    <main className="docs-fallback">
      <h1>{notFound ? 'Essa página não existe' : 'Algo deu errado aqui'}</h1>
      <p>
        {notFound
          ? 'O endereço pode ter mudado ou ter sido digitado errado.'
          : 'A página não carregou. Tente abrir de novo em alguns instantes.'}
      </p>
      <a href="/">Voltar para o início da documentação</a>
    </main>
  );
}
