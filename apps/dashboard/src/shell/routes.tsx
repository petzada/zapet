// Rotas do painel. Cada página entra pela fatia dela (F2-21 em diante) passando o elemento
// em `pages`; enquanto não chega, a rota existe e mostra só o cabeçalho.
import type { ReactNode } from 'react';
import type { RouteObject } from 'react-router';
import { type PageKey, pageTitles, paths } from './paths';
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
  /** Página não encontrada dentro do painel (F2-27). */
  readonly notFound?: ReactNode;
}

export function shellRoutes(options: ShellRoutesOptions): RouteObject[] {
  const keys = Object.keys(pageTitles) as PageKey[];
  return [
    {
      path: paths.inicio,
      element: <Shell services={options.services} />,
      children: [
        ...keys.map(
          (key): RouteObject => ({
            path: paths[key],
            element: options.pages?.[key] ?? <PageStub title={pageTitles[key]} />,
          }),
        ),
        { path: '*', element: options.notFound ?? <PageStub title="Página não encontrada" /> },
      ],
    },
    { path: paths.entrar, element: options.entrada ?? <EntradaStub /> },
  ];
}
