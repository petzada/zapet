// Ligação dos erros com as rotas: o que uma página lança vira o 500 dentro do painel, e o
// que derruba a casca inteira vira "o painel está fora do ar".
import { useLocation, useNavigate, useRouteError } from 'react-router';
import { requestIdOf } from './format';
import { PanelDownPage } from './outside';
import { ServerErrorPage } from './pages';

const RETRIES_KEY = 'errosRetries';

function retriesIn(state: unknown): number {
  if (typeof state !== 'object' || state === null) return 0;
  const value = (state as Record<string, unknown>)[RETRIES_KEY];
  return typeof value === 'number' ? value : 0;
}

/** `errorElement` das páginas: a barra lateral continua, e "Tentar de novo" remonta a página. */
export function RouteErrorPage() {
  const error = useRouteError();
  const location = useLocation();
  const navigate = useNavigate();
  const retries = retriesIn(location.state);
  const id = requestIdOf(error);

  function retry(): void {
    // Navegar para o mesmo endereço limpa o erro da rota. A contagem vai no estado da
    // navegação: some sozinha quando a pessoa vai para outra página.
    const state = typeof location.state === 'object' ? location.state : null;
    void navigate(
      { pathname: location.pathname, search: location.search, hash: location.hash },
      { replace: true, state: { ...state, [RETRIES_KEY]: retries + 1 } },
    );
  }

  return <ServerErrorPage {...(id && { requestId: id })} repeated={retries > 0} onRetry={retry} />;
}

/** `errorElement` da raiz: a casca não conseguiu nem desenhar. */
export function PanelDownRoute() {
  const id = requestIdOf(useRouteError());
  return <PanelDownPage {...(id && { requestId: id })} />;
}
