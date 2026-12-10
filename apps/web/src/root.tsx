import { iconSprite, themeInitScript, watchSystemTheme } from '@zapet/ui';
import { type ReactNode, useEffect } from 'react';
import {
  isRouteErrorResponse,
  Links,
  Meta,
  Outlet,
  Scripts,
  ScrollRestoration,
} from 'react-router';
import { SITE } from './site/config.ts';
import { SITE_ICONS } from './site/Icon.tsx';
// Ordem do kit: tokens, componentes, moldura. Por último, o que é só do site.
import '@zapet/ui/tokens.css';
import '@zapet/ui/components.css';
import '@zapet/ui/shell.css';
import './site/site.css';

const SPRITE = iconSprite(SITE_ICONS);

export function Layout({ children }: { children: ReactNode }) {
  return (
    // O data-theme é gravado pelo script do <head> antes da primeira pintura.
    <html lang="pt-BR" suppressHydrationWarning>
      <head>
        <meta charSet="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <meta name="color-scheme" content="light dark" />
        {/* biome-ignore lint/security/noDangerouslySetInnerHtml: script fixo do @zapet/ui, sem dado de usuário */}
        <script dangerouslySetInnerHTML={{ __html: themeInitScript }} />
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="anonymous" />
        <Meta />
        <Links />
      </head>
      <body>
        {/* biome-ignore lint/security/noDangerouslySetInnerHtml: sprite de ícones gerado pelo @zapet/ui */}
        <div dangerouslySetInnerHTML={{ __html: SPRITE }} />
        {children}
        <ScrollRestoration />
        <Scripts />
        {/* Cloudflare Web Analytics (D-104): sem cookie. Sem token na config, fica desligado. */}
        {SITE.webAnalyticsToken ? (
          <script
            defer
            src="https://static.cloudflareinsights.com/beacon.min.js"
            data-cf-beacon={JSON.stringify({ token: SITE.webAnalyticsToken })}
          />
        ) : null}
      </body>
    </html>
  );
}

export default function App() {
  // O site segue o tema do sistema (site.html, S3), inclusive se ele mudar com a página aberta.
  useEffect(() => watchSystemTheme(), []);
  return <Outlet />;
}

export function ErrorBoundary({ error }: { error: unknown }) {
  const notFound = isRouteErrorResponse(error) && error.status === 404;
  return (
    <div className="site">
      <main className="shero">
        <h1>{notFound ? 'Essa página não existe' : 'Algo deu errado aqui'}</h1>
        <div className="srow">
          <p>
            {notFound
              ? 'O endereço pode ter mudado ou ter sido digitado errado.'
              : 'A página não carregou. Tente abrir de novo em alguns instantes.'}
          </p>
          <a className="btn pri lg" href="/">
            Voltar para o início
          </a>
        </div>
      </main>
    </div>
  );
}
