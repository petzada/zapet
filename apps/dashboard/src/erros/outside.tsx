// Erros fora do painel, na moldura da Entrada (erros.html, quadro 05 e folha S1).
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import { Icon } from '../shell/Icon';
import { externalLinks, paths } from '../shell/paths';
import { formatHour } from './format';
import { Mascot } from './Mascot';

function AuthFrame({ children }: { readonly children: ReactNode }) {
  return (
    <div className="auth erros-page">
      <div className="top">
        <div className="wm">zapet</div>
      </div>
      <main className="mid">{children}</main>
      <div className="bot">
        {externalLinks.status && (
          <a href={externalLinks.status} target="_blank" rel="noreferrer">
            Status do serviço
          </a>
        )}
      </div>
    </div>
  );
}

export const PANEL_DOWN_RETRY_MS = 30_000;

export interface PanelDownPageProps {
  readonly requestId?: string;
  /** Tenta abrir o painel de novo. O padrão recarrega a página. */
  readonly onRetry?: () => void;
  /** Relógio, para os testes. */
  readonly now?: () => Date;
}

/** Quadro 05: o painel inteiro caiu. Separa o painel da API e tenta de novo sozinha. */
export function PanelDownPage({ requestId, onRetry, now }: PanelDownPageProps) {
  const clock = useRef(now ?? (() => new Date()));
  const retry = useRef(onRetry ?? (() => window.location.reload()));
  const [updatedAt, setUpdatedAt] = useState(() => clock.current());

  useEffect(() => {
    const timer = setInterval(() => {
      setUpdatedAt(clock.current());
      retry.current();
    }, PANEL_DOWN_RETRY_MS);
    return () => clearInterval(timer);
  }, []);

  return (
    <AuthFrame>
      <Mascot pose="dormindo" className="mascot" />
      <div className="acard w">
        <div className="center">
          <h1>O painel está fora do ar</h1>
          <p className="lead">
            Estamos trabalhando nisso. A API e os webhooks rodam separados e podem estar funcionando
            normalmente: seu app não depende desta página.
          </p>
        </div>
        <div className="erros-note">
          <Icon name="clock" />
          <span>Esta página tenta de novo sozinha a cada 30 segundos.</span>
        </div>
        {externalLinks.status && (
          <a
            className="btn pri lg full"
            href={externalLinks.status}
            target="_blank"
            rel="noreferrer"
          >
            Ver o status do serviço
          </a>
        )}
        <p className="fine">
          Atualizado às {formatHour(updatedAt)}
          {requestId && (
            <>
              {' '}
              · código <span className="mono">{requestId}</span>
            </>
          )}
        </p>
      </div>
    </AuthFrame>
  );
}

/** Folha S1, "404 fora do painel": sem sessão, não diz se o recurso existe. */
export function NotFoundOutsidePage() {
  return (
    <AuthFrame>
      <div className="acard compact">
        <div className="center">
          <h1>Esta página não existe</h1>
          <p className="lead">Confira o endereço ou entre no painel.</p>
        </div>
        <Link className="btn pri full" to={paths.entrar}>
          Entrar
        </Link>
      </div>
    </AuthFrame>
  );
}
