// Erros dentro do painel (erros.html, quadros 01 a 04): a barra lateral continua, e cada
// tela diz o que aconteceu, quem resolve e o próximo passo.
import { type ReactNode, useEffect, useId, useRef, useState } from 'react';
import { Link, type To } from 'react-router';
import { Icon } from '../shell/Icon';
import { externalLinks, paths } from '../shell/paths';
import { formatDayMonth } from './format';
import { type ErrorPose, Mascot } from './Mascot';
import { useOnline } from './useOnline';

interface ErrorStateProps {
  /** Número do erro, quando ajuda a pessoa a falar dele (404, 500). */
  readonly num?: string;
  readonly pose: ErrorPose;
  readonly title: string;
  readonly children: ReactNode;
}

function ErrorState({ num, pose, title, children }: ErrorStateProps) {
  const titleId = useId();
  return (
    <section className="card errc" aria-labelledby={titleId}>
      {num && <span className="num">{num}</span>}
      <Mascot pose={pose} />
      <h1 id={titleId}>{title}</h1>
      {children}
    </section>
  );
}

/** Quadro 01: o endereço não existe. */
export function NotFoundPage() {
  return (
    <ErrorState num="404" pose="espiando" title="Esta página não existe">
      <p>
        O endereço pode ter um erro de digitação, ou a página mudou de lugar. Se você chegou aqui
        por um link do Zapet, conte para a gente.
      </p>
      <div className="acts">
        <Link className="btn pri" to={paths.inicio}>
          Voltar ao Início
        </Link>
        <Link className="btn sec" to={paths.ajuda}>
          Falar com o suporte
        </Link>
      </div>
    </ErrorState>
  );
}

export interface DeletedInstancePageProps {
  readonly name: string;
  /** Id público da instância (`inst_…`). */
  readonly id: string;
  /** Primeiro nome de quem excluiu. */
  readonly deletedBy: string;
  readonly deletedAt: Date;
  /** Até quando dá para restaurar. Sem isso, o prazo já passou e a tela só leva de volta. */
  readonly restoreUntil?: Date;
  /** Onde fica "Excluídas recentemente". */
  readonly recentlyDeletedTo?: To;
}

/** Quadro 02: o link aponta para uma instância excluída. */
export function DeletedInstancePage(props: DeletedInstancePageProps) {
  const { name, id, deletedBy, deletedAt, restoreUntil } = props;
  return (
    <ErrorState pose="preocupado" title="Esta instância foi excluída">
      <p>
        "{name}" (<span className="mono">{id}</span>) foi excluída por {deletedBy} em{' '}
        {formatDayMonth(deletedAt)}.{' '}
        {restoreUntil
          ? `Dá para restaurar até ${formatDayMonth(restoreUntil)}, com as conversas e o mesmo ID.`
          : 'O prazo para restaurar já passou.'}
      </p>
      <div className="acts">
        {restoreUntil && (
          <Link className="btn pri" to={props.recentlyDeletedTo ?? paths.instancias}>
            Ver em Excluídas recentemente
          </Link>
        )}
        <Link className={restoreUntil ? 'btn sec' : 'btn pri'} to={paths.instancias}>
          Voltar para Instâncias
        </Link>
      </div>
    </ErrorState>
  );
}

export interface OtherOrgPageProps {
  /** O que a pessoa tentou abrir, como sujeito da frase: `A instância "Suporte Pixel"`. */
  readonly resource: string;
  /** Nome completo da outra organização. Só para quem é membro dela; senão, vale o 404 comum. */
  readonly orgName: string;
  /** Nome curto para o botão. Sem isso, vai o nome completo. */
  readonly orgLabel?: string;
  /** Nome curto da organização atual. */
  readonly currentOrgLabel: string;
  readonly onSwitch: () => void;
  /** Para onde "Ficar em…" leva. */
  readonly stayTo?: To;
}

/** Quadro 03: o recurso é de outra organização da mesma pessoa. */
export function OtherOrgPage(props: OtherOrgPageProps) {
  return (
    <ErrorState pose="curioso" title={`Isto está em ${props.orgName}`}>
      <p>{props.resource} é de outra organização sua. Troque para abrir.</p>
      <div className="acts">
        <button type="button" className="btn pri" onClick={props.onSwitch}>
          Trocar para {props.orgLabel ?? props.orgName}
        </button>
        <Link className="btn sec" to={props.stayTo ?? paths.inicio}>
          Ficar em {props.currentOrgLabel}
        </Link>
      </div>
    </ErrorState>
  );
}

const COPIED_MS = 2000;

function RequestCode({ id }: { readonly id: string }) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);

  async function copy(): Promise<void> {
    try {
      await navigator.clipboard.writeText(id);
    } catch {
      // Sem permissão para a área de transferência: o código continua na tela para selecionar.
      return;
    }
    setCopied(true);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setCopied(false), COPIED_MS);
  }

  return (
    <span className="reqc">
      Código para o suporte <code>{id}</code>
      <button
        type="button"
        className="btn gho sm icon"
        aria-label={copied ? 'Código copiado' : 'Copiar código'}
        onClick={() => void copy()}
      >
        <Icon name={copied ? 'check' : 'copy'} />
      </button>
      <span className="sr" aria-live="polite">
        {copied ? 'Código copiado.' : ''}
      </span>
    </span>
  );
}

export interface ServerErrorPageProps {
  /** `req_…` da chamada que falhou: é por ele que o suporte encontra o problema. */
  readonly requestId?: string;
  /** Tenta de novo. Se devolver uma promessa, o botão carrega até ela terminar. */
  readonly onRetry: () => void | Promise<void>;
  /** A mesma falha já se repetiu: o suporte vira a ação principal. */
  readonly repeated?: boolean;
}

/** Quadro 04 e folha S1 ("Tentando de novo", "Mesmo erro de novo"). */
export function ServerErrorPage({ requestId, onRetry, repeated = false }: ServerErrorPageProps) {
  const online = useOnline();
  const [retrying, setRetrying] = useState(false);
  const [failedAgain, setFailedAgain] = useState(repeated);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  async function retry(): Promise<void> {
    if (!online || retrying) return;
    setRetrying(true);
    try {
      await onRetry();
    } catch {
      if (mounted.current) setFailedAgain(true);
    } finally {
      if (mounted.current) setRetrying(false);
    }
  }

  const tone = failedAgain ? 'sec' : 'pri';
  const state = retrying ? ' l' : online ? '' : ' d';
  const retryButton = (
    <button
      type="button"
      className={`btn ${tone}${state}`}
      aria-busy={retrying || undefined}
      aria-disabled={!online || undefined}
      onClick={() => void retry()}
    >
      {!failedAgain && <Icon name="refresh" />}
      Tentar de novo
      {retrying && <span className="sp" />}
    </button>
  );
  const supportLink = (
    <Link className={`btn ${failedAgain ? 'pri' : 'sec'}`} to={paths.ajuda}>
      Falar com o suporte
    </Link>
  );

  return (
    <ErrorState num="500" pose="preocupado" title="Algo deu errado do nosso lado">
      <p>
        Não é nada que você fez. Tente de novo em alguns segundos. Se continuar, o suporte encontra
        o problema{requestId ? ' por este código' : ''}.
      </p>
      {requestId && <RequestCode id={requestId} />}
      <div className="acts">
        {failedAgain ? supportLink : retryButton}
        {failedAgain ? retryButton : supportLink}
      </div>
      {externalLinks.status && (
        <a className="lnk" href={externalLinks.status} target="_blank" rel="noreferrer">
          Ver o status do serviço
        </a>
      )}
    </ErrorState>
  );
}
