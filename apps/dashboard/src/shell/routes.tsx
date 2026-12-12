// Rotas do painel. Cada página entra pela fatia dela (F2-21 em diante) passando o elemento
// em `pages`; enquanto não chega, a rota existe e mostra só o cabeçalho.
import type { ReactNode } from 'react';
import type { RouteObject } from 'react-router';
import {
  ErrosLayer,
  NotFoundPage,
  PanelDownRoute,
  type ReauthActions,
  RouteErrorPage,
} from '../erros';
import { nestedPages, type PageKey, pageTitles, paths } from './paths';
import { Shell, type ShellServices } from './Shell';

function PageStub({ title }: { readonly title: string }) {
  return (
    <div className="head">
      <div>
        <h2>{title}</h2>
        <p>Esta página ainda está sendo construída.</p>
      </div>
    </div>
  );
}

function EntradaStub() {
  return (
    <div className="auth">
      <div className="top">
        <div className="wm">zapet</div>
      </div>
      <div className="mid">
        <div className="acard">
          <div>
            <h1>Entrar</h1>
            <p className="lead">A tela de entrada ainda está sendo construída.</p>
          </div>
        </div>
      </div>
    </div>
  );
}

export interface ShellRoutesOptions {
  readonly services: ShellServices;
  /** Páginas já prontas, por chave de rota. */
  readonly pages?: Partial<Record<PageKey, ReactNode>>;
  /** Tela de Entrada (F2-21), fora da casca. */
  readonly entrada?: ReactNode;
  /** Autorização das ferramentas de IA (F5-08), fora da casca. Sem ela, a rota não existe. */
  readonly autorizar?: ReactNode;
  /** Autorização do terminal (F5-08 com a F5-02), fora da casca. Sem ela, a rota não existe. */
  readonly terminal?: ReactNode;
  /** Página não encontrada dentro do painel (F2-27). */
  readonly notFound?: ReactNode;
  /** Entrar de novo sem sair da tela, no modal de sessão expirada (F2-27). */
  readonly reauth?: ReauthActions;
}

export function shellRoutes(options: ShellRoutesOptions): RouteObject[] {
  const keys = Object.keys(pageTitles) as PageKey[];
  return [
    {
      path: paths.inicio,
      element: <Shell services={options.services} />,
      // A casca não desenhou: "o painel está fora do ar" (erros.html, quadro 05).
      errorElement: <PanelDownRoute />,
      children: [
        {
          // Faixa de sem conexão e modal de sessão expirada, em volta de toda página.
          element: (
            <ErrosLayer
              session={options.services.session}
              {...(options.reauth && { reauth: options.reauth })}
            />
          ),
          children: [
            {
              // O que uma página lança vira o 500 dentro do painel, com a lateral no lugar.
              errorElement: <RouteErrorPage />,
              children: [
                ...keys.map(
                  (key): RouteObject => ({
                    path: nestedPages.has(key) ? `${paths[key]}/*` : paths[key],
                    element: options.pages?.[key] ?? <PageStub title={pageTitles[key]} />,
                  }),
                ),
                { path: '*', element: options.notFound ?? <NotFoundPage /> },
              ],
            },
          ],
        },
      ],
    },
    { path: paths.entrar, element: options.entrada ?? <EntradaStub /> },
    ...(options.autorizar ? [{ path: paths.autorizar, element: options.autorizar }] : []),
    ...(options.terminal ? [{ path: paths.cli, element: options.terminal }] : []),
  ];
}
