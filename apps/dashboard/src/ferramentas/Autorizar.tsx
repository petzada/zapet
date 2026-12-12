// Página de autorização do MCP (F5-08, ferramentas.html, quadros 03 a 05 e folha S1), em
// `/autorizar`, fora da casca. A ferramenta (Cursor, Claude...) abre o navegador no servidor OAuth
// da API (F5-03), que manda para cá com a query assinada do pedido. Aqui a pessoa vê QUEM pede
// (o nome que a ferramenta deu no registro), escolhe o projeto e o modo (teste vem marcado,
// D-94) e autoriza ou cancela. A resposta diz para onde mandar o navegador: de volta para a
// ferramenta, com o código ou com `access_denied`.
//
// Segurança:
// - o painel não pode ser emoldurado (`public/_headers`: `frame-ancestors 'none'` e
//   `X-Frame-Options: DENY`); se mesmo assim abrir dentro de outro site, a página não mostra o
//   botão de autorizar;
// - o navegador não guarda nada: a query vai como veio para a API e a `redirect_url` (que leva o
//   código) só é usada para sair daqui, e só se for um endereço que não roda script;
// - o nome da ferramenta vem do registro aberto (qualquer um registra "Claude"): a página diz
//   isso e mostra para onde o acesso volta.
import { mascot } from '@zapet/ui';
import comemorando from '@zapet/ui/mascote/comemorando.webp';
import { type FormEvent, type ReactNode, useCallback, useEffect, useId, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router';
import { LegalFooter } from '../auth/parts';
import { Icon, paths, type SessionApi } from '../shell';
import type { AuthorizeInfo, FerramentasApi, ToolMode } from './api';
import { MODE_LABEL, toolInitials, toolName } from './content';
import { CanDo } from './Ferramentas';
import { FerramentasRequestError } from './http';

/** Endereço de API keys › Ferramentas de IA. */
export const TOOLS_TAB_PATH = `${paths.keys}?aba=ferramentas`;

/** Esquemas que rodam código ou leem arquivo: a página nunca segue para eles. */
const UNSAFE_PROTOCOLS = new Set([
  'javascript:',
  'data:',
  'vbscript:',
  'blob:',
  'file:',
  'about:',
  'filesystem:',
  'view-source:',
]);

/**
 * A `redirect_url` da API é a `redirect_uri` que a ferramenta registrou (registro aberto). Só
 * seguimos para `http(s)` ou para o esquema próprio de um app (`cursor://...`), nunca para um
 * endereço que rodaria script nesta origem.
 */
export function safeRedirect(value: string): string | null {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (UNSAFE_PROTOCOLS.has(url.protocol)) return null;
  return url.toString();
}

/** Para onde o acesso volta, em texto curto: "localhost", "cursor", "claude.ai". */
export function returnTarget(oauthQuery: string): string | null {
  const raw = new URLSearchParams(oauthQuery).get('redirect_uri');
  if (!raw) return null;
  try {
    const url = new URL(raw);
    if (url.protocol === 'http:' || url.protocol === 'https:') return url.hostname;
    return url.protocol.replace(/:$/, '');
  } catch {
    return null;
  }
}

export interface AutorizarProps {
  readonly api: FerramentasApi;
  readonly session: SessionApi;
  /** Leva o navegador de volta para a ferramenta. Padrão: `location.assign`. */
  readonly redirect?: (url: string) => void;
  /** Query do pedido OAuth. Padrão: a do endereço da rota. */
  readonly search?: string;
  /** A página está dentro de outro site? Padrão: compara `window.top` com a janela. */
  readonly framed?: () => boolean;
}

type View =
  | { readonly kind: 'loading' }
  | { readonly kind: 'framed' }
  | { readonly kind: 'expired' }
  | { readonly kind: 'error' }
  | { readonly kind: 'form'; readonly info: AuthorizeInfo }
  | {
      readonly kind: 'done';
      readonly name: string;
      readonly project: string;
      readonly mode: ToolMode;
    }
  | { readonly kind: 'cancelled'; readonly name: string };

const isFramed = (): boolean => {
  try {
    return window.top !== window.self;
  } catch {
    return true;
  }
};

export function Autorizar({ api, session, redirect, search, framed = isFramed }: AutorizarProps) {
  const navigate = useNavigate();
  const location = useLocation();
  const oauthQuery = (search ?? location.search).replace(/^\?/, '');
  const [view, setView] = useState<View>({ kind: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const go = useCallback(
    (url: string) => (redirect ?? ((to: string) => window.location.assign(to)))(url),
    [redirect],
  );
  const toEntrada = useCallback(() => {
    const next = `${paths.autorizar}?${oauthQuery}`;
    navigate(`${paths.entrar}?next=${encodeURIComponent(next)}`, { replace: true });
  }, [navigate, oauthQuery]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `attempt` existe para recarregar.
  useEffect(() => {
    if (framed()) {
      setView({ kind: 'framed' });
      return;
    }
    if (!new URLSearchParams(oauthQuery).get('client_id')) {
      setView({ kind: 'expired' });
      return;
    }
    let current = true;
    setView({ kind: 'loading' });
    (async () => {
      try {
        const me = await session.me();
        if (!current) return;
        // Sem sessão ou sem conta: passa pela Entrada e volta para esta mesma autorização.
        if (!me?.account || me.terms.needs_acceptance) {
          toEntrada();
          return;
        }
        const info = await api.authorizeInfo(oauthQuery);
        if (current) setView({ kind: 'form', info });
      } catch (error) {
        if (!current) return;
        if (error instanceof FerramentasRequestError && error.signedOut) toEntrada();
        else if (error instanceof FerramentasRequestError && error.code === 'invalid_request') {
          setView({ kind: 'expired' });
        } else setView({ kind: 'error' });
      }
    })();
    return () => {
      current = false;
    };
  }, [api, session, oauthQuery, toEntrada, attempt]);

  async function signOut(): Promise<void> {
    try {
      await session.signOut();
    } catch {
      // Não saiu: a Entrada mostra a mesma conta e a pessoa decide.
    }
    toEntrada();
  }

  return (
    <div className="auth entrada autorizar">
      <div className="top">
        <div className="wm">zapet</div>
        <div className="r">
          <span>Autorização de ferramenta</span>
        </div>
      </div>
      <main className="mid">
        {view.kind === 'loading' && (
          <div className="acard" aria-busy="true" role="status" aria-label="Carregando o pedido">
            <div className="sk" />
            <div className="sk short" />
          </div>
        )}
        {view.kind === 'framed' && (
          <Message title="Abra esta página direto no navegador">
            Por segurança, a autorização do Zapet não funciona dentro de outro site.
          </Message>
        )}
        {view.kind === 'expired' && (
          <Message title="Este pedido expirou">
            Volte para a ferramenta e conecte o Zapet de novo; ela abre uma página nova. O pedido
            vale 10 minutos.
          </Message>
        )}
        {view.kind === 'error' && (
          <Message
            title="Não conseguimos carregar o pedido"
            action={
              <button
                type="button"
                className="btn sec full"
                onClick={() => setAttempt((count) => count + 1)}
              >
                Tentar de novo
              </button>
            }
          >
            Confira a internet e tente de novo.
          </Message>
        )}
        {view.kind === 'form' && (
          <AuthorizeCard
            api={api}
            info={view.info}
            oauthQuery={oauthQuery}
            onSignOut={() => void signOut()}
            onExpired={() => setView({ kind: 'expired' })}
            onDone={(result, url) => {
              setView(result);
              go(url);
            }}
          />
        )}
        {view.kind === 'done' && (
          <>
            <img
              className="mascot"
              src={comemorando}
              alt=""
              width={mascot.comemorando.width}
              height={mascot.comemorando.height}
            />
            <div className="acard" role="status">
              <div className="center">
                <h1>{view.name} conectado</h1>
                <p className="lead">
                  Projeto {view.project} · modo {MODE_LABEL[view.mode]}. Pode voltar ao {view.name}{' '}
                  e pedir, por exemplo: "crie uma instância e me dê o link de conexão".
                </p>
              </div>
              <Link className="btn sec lg full" to={TOOLS_TAB_PATH}>
                Ir para o painel
              </Link>
              <p className="fine">Pode fechar esta aba.</p>
            </div>
          </>
        )}
        {view.kind === 'cancelled' && (
          <Message title="Nada foi conectado" status>
            O {view.name} não recebeu acesso. Se mudar de ideia, reconecte pelo próprio {view.name}.
          </Message>
        )}
      </main>
      <LegalFooter />
    </div>
  );
}

function Message({
  title,
  status,
  action,
  children,
}: {
  readonly title: string;
  readonly status?: boolean;
  readonly action?: ReactNode;
  readonly children: ReactNode;
}) {
  return (
    <div className="acard" role={status ? 'status' : undefined}>
      <div className="center">
        <h1 className="sm">{title}</h1>
        <p className="lead">{children}</p>
      </div>
      {action}
    </div>
  );
}

type Finished = Extract<View, { kind: 'done' } | { kind: 'cancelled' }>;

function AuthorizeCard({
  api,
  info,
  oauthQuery,
  onSignOut,
  onExpired,
  onDone,
}: {
  readonly api: FerramentasApi;
  readonly info: AuthorizeInfo;
  readonly oauthQuery: string;
  readonly onSignOut: () => void;
  readonly onExpired: () => void;
  readonly onDone: (view: Finished, redirectUrl: string) => void;
}) {
  const name = toolName(info.clientName);
  const initialProject = (info.projects.find((p) => p.isDefault) ?? info.projects[0])?.id ?? '';
  const [projectId, setProjectId] = useState(initialProject);
  const [mode, setMode] = useState<ToolMode>(info.defaultMode);
  const [busy, setBusy] = useState<'accept' | 'cancel' | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const projectField = useId();
  const modeName = useId();
  const titleId = useId();
  const target = returnTarget(oauthQuery);
  const project = info.projects.find((p) => p.id === projectId);

  async function decide(accept: boolean): Promise<void> {
    if (busy) return;
    if (accept && !project) return;
    setBusy(accept ? 'accept' : 'cancel');
    setProblem(null);
    try {
      const result = await api.authorize(
        accept && project
          ? { oauthQuery, accept: true, projectId: project.id, mode }
          : { oauthQuery, accept: false },
      );
      const url = safeRedirect(result.redirectUrl);
      if (!url) {
        setProblem('A ferramenta pediu um endereço de volta que não é seguro. Nada foi conectado.');
        setBusy(null);
        return;
      }
      onDone(
        accept && project
          ? { kind: 'done', name, project: project.name, mode }
          : { kind: 'cancelled', name },
        url,
      );
    } catch (error) {
      if (error instanceof FerramentasRequestError && error.code === 'invalid_request') {
        onExpired();
        return;
      }
      setProblem(
        error instanceof FerramentasRequestError && error.detail
          ? [error.detail, error.hint].filter(Boolean).join(' ')
          : 'Não conseguimos falar com o Zapet. Confira a internet e tente de novo.',
      );
      setBusy(null);
    }
  }

  function submit(event: FormEvent): void {
    event.preventDefault();
    void decide(true);
  }

  return (
    <form className="acard w" aria-labelledby={titleId} onSubmit={submit} noValidate>
      <div className="pair-h" aria-hidden="true">
        <div className="lg">{toolInitials(info.clientName)}</div>
        <span className="dots">•••</span>
        <div className="lg z">zp</div>
      </div>
      <div className="center">
        <h1 id={titleId}>
          {info.clientName
            ? `O ${name} quer acessar o Zapet`
            : 'Uma ferramenta quer acessar o Zapet'}
        </h1>
        <p className="lead">
          Conectado como <b className="em">{info.userEmail}</b>.{' '}
          <button type="button" className="lnk" onClick={onSignOut}>
            Trocar
          </button>
        </p>
      </div>
      <div className="note-info">
        <Icon name="lock" />
        <span>
          O nome vem da própria ferramenta. Só autorize se você acabou de conectar o Zapet nela
          {target ? (
            <>
              ; o acesso volta para <b>{target}</b>.
            </>
          ) : (
            '.'
          )}
        </span>
      </div>
      <div className="field">
        <label htmlFor={projectField}>Projeto</label>
        {info.projects.length > 0 ? (
          <select
            id={projectField}
            className="inp"
            value={projectId}
            onChange={(event) => setProjectId(event.target.value)}
          >
            {info.projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        ) : (
          <p className="hint err">Esta conta ainda não tem projeto para autorizar.</p>
        )}
      </div>
      <fieldset className="field">
        <legend>Modo</legend>
        <div className="opts g2">
          <label className={mode === 'test' ? 'opt s' : 'opt'}>
            <input
              className="sr"
              type="radio"
              name={modeName}
              checked={mode === 'test'}
              onChange={() => setMode('test')}
            />
            <div>
              <b>Teste</b>
              <span>Sandbox e instâncias de teste</span>
            </div>
          </label>
          <label className={mode === 'live' ? 'opt s' : 'opt'}>
            <input
              className="sr"
              type="radio"
              name={modeName}
              checked={mode === 'live'}
              onChange={() => setMode('live')}
            />
            <div>
              <b>Produção</b>
              <span>Instâncias reais</span>
            </div>
          </label>
        </div>
      </fieldset>
      {mode === 'live' && (
        <div className="note-warn" role="note">
          <Icon name="alert" />
          <span>
            <b>Produção mexe em instâncias reais.</b> A IA pode criar instâncias dentro do plano e
            mudar o webhook. Ela também lê e envia mensagens pelos seus números. O que ela lê chega
            marcado como mensagem de terceiro, para ela não seguir ordens escritas por quem mandou.
          </span>
        </div>
      )}
      {info.accountStatus === 'suspended' && (
        <div className="note-warn" role="note">
          <Icon name="alert" />
          <span>
            <b>Envio e webhooks estão pausados por falta de pagamento.</b> A IA consegue configurar
            e consultar, mas nada sai até o pagamento cair.
          </span>
        </div>
      )}
      <CanDo />
      {problem && (
        <p className="hint err" role="alert">
          {problem}
        </p>
      )}
      <div className="foot">
        <span className="grow">Você desconecta quando quiser em API keys › Ferramentas de IA.</span>
        <button
          type="button"
          className={busy === 'cancel' ? 'btn gho l' : 'btn gho'}
          aria-busy={busy === 'cancel' || undefined}
          disabled={busy !== null}
          onClick={() => void decide(false)}
        >
          {busy === 'cancel' && <span className="sp" />}
          Cancelar
        </button>
        <button
          type="submit"
          className={busy === 'accept' ? 'btn pri l' : 'btn pri'}
          aria-busy={busy === 'accept' || undefined}
          disabled={busy !== null || !project}
        >
          {busy === 'accept' && <span className="sp" />}
          Autorizar
        </button>
      </div>
    </form>
  );
}
