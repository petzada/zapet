// Página "Autorizar o terminal" (F5-08 com a F5-02, ferramentas.html, quadro 06 e folha S1), em
// `/cli`, fora da casca. O `npx zapet login` mostra um código e abre `/cli?code=WDJB-MJHT`; a
// pessoa confere se é o mesmo do terminal, vê DE ONDE veio o pedido (aparelho, IP, cidade, país,
// hora) e só autoriza depois de confirmar explicitamente que foi ela que rodou o comando.
//
// Contra phishing do código (alguém manda o link com o código DELE para a vítima aprovar): os
// dados de origem ficam em destaque, o aviso cresce quando o pedido veio de outra rede, e o botão
// só liga com a caixa de confirmação marcada. A página nunca vê a key: quem busca é o terminal.
// Mesmas proteções de `/autorizar`: sem moldura (`public/_headers`) e nada guardado no navegador.
import { mascot } from '@zapet/ui';
import comemorando from '@zapet/ui/mascote/comemorando.webp';
import { type FormEvent, type ReactNode, useCallback, useEffect, useId, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router';
import { LegalFooter } from '../auth/parts';
import { ago } from '../keys/format';
import { Icon, type Me, type Project, type ProjectsApi, paths, type SessionApi } from '../shell';
import { TOOLS_TAB_PATH } from './Autorizar';
import { type CliLoginApi, type CliLoginView, normalizeCliCode } from './cli';
import { FerramentasRequestError } from './http';

export interface TerminalProps {
  readonly api: CliLoginApi;
  readonly session: SessionApi;
  readonly projects: ProjectsApi;
  /** A página está dentro de outro site? Padrão: compara `window.top` com a janela. */
  readonly framed?: () => boolean;
  /** Relógio da tela; os testes fixam. */
  readonly now?: () => Date;
}

type View =
  | { readonly kind: 'loading' }
  | { readonly kind: 'framed' }
  | { readonly kind: 'enter'; readonly notFound?: string }
  | { readonly kind: 'error' }
  | {
      readonly kind: 'form';
      readonly login: CliLoginView;
      readonly projects: readonly Project[];
      readonly me: Me;
    }
  | { readonly kind: 'authorized'; readonly email: string; readonly project: string }
  | { readonly kind: 'already' }
  | { readonly kind: 'denied' }
  | { readonly kind: 'expired' };

const isFramed = (): boolean => {
  try {
    return window.top !== window.self;
  } catch {
    return true;
  }
};

/** "BR" → "Brasil" (nome do país em pt-BR); sem `Intl`, fica o código. */
export function countryName(code: string | null): string | null {
  if (!code) return null;
  try {
    return new Intl.DisplayNames(['pt-BR'], { type: 'region' }).of(code.toUpperCase()) ?? code;
  } catch {
    return code;
  }
}

/** "São Paulo, Brasil"; sem nada, `null`. */
export function placeText(city: string | null, country: string | null): string | null {
  return [city, countryName(country)].filter(Boolean).join(', ') || null;
}

function viewFor(login: CliLoginView): View | null {
  if (login.status === 'approved') return { kind: 'already' };
  if (login.status === 'denied') return { kind: 'denied' };
  if (login.status === 'expired') return { kind: 'expired' };
  return null;
}

export function Terminal({
  api,
  session,
  projects,
  framed = isFramed,
  now = () => new Date(),
}: TerminalProps) {
  const navigate = useNavigate();
  const location = useLocation();
  const raw = new URLSearchParams(location.search).get('code');
  const code = normalizeCliCode(raw);
  const [view, setView] = useState<View>({ kind: 'loading' });
  const [attempt, setAttempt] = useState(0);

  const toEntrada = useCallback(() => {
    const next = `${paths.cli}${location.search}`;
    navigate(`${paths.entrar}?next=${encodeURIComponent(next)}`, { replace: true });
  }, [navigate, location.search]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `attempt` existe para recarregar.
  useEffect(() => {
    if (framed()) {
      setView({ kind: 'framed' });
      return;
    }
    if (!code) {
      setView({ kind: 'enter', ...(raw && { notFound: 'Esse não é um código do Zapet.' }) });
      return;
    }
    let current = true;
    setView({ kind: 'loading' });
    (async () => {
      try {
        const me = await session.me();
        if (!current) return;
        if (!me?.account || me.terms.needs_acceptance) {
          toEntrada();
          return;
        }
        const [login, list] = await Promise.all([api.view(code), projects.list()]);
        if (!current) return;
        setView(viewFor(login) ?? { kind: 'form', login, projects: list, me });
      } catch (error) {
        if (!current) return;
        if (error instanceof FerramentasRequestError && error.signedOut) toEntrada();
        else if (error instanceof FerramentasRequestError && error.status === 404) {
          setView({ kind: 'enter', notFound: 'Nenhum pedido com esse código.' });
        } else setView({ kind: 'error' });
      }
    })();
    return () => {
      current = false;
    };
  }, [api, session, projects, code, raw, toEntrada, attempt]);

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
        {view.kind === 'enter' && (
          <CodeEntry
            {...(view.notFound && { problem: view.notFound })}
            onCode={(typed) => navigate(`${paths.cli}?code=${typed}`, { replace: true })}
          />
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
        {view.kind === 'form' && code && (
          <TerminalCard
            api={api}
            code={code}
            login={view.login}
            projects={view.projects}
            me={view.me}
            now={now}
            onDone={setView}
          />
        )}
        {view.kind === 'authorized' && (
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
                <h1 className="sm">Terminal autorizado</h1>
                <p className="lead">
                  Projeto {view.project} · modo teste, como {view.email}. Pode voltar ao terminal.
                  Esta aba pode ser fechada.
                </p>
              </div>
            </div>
          </>
        )}
        {view.kind === 'already' && (
          <Message
            title="Já autorizado"
            status
            action={
              <Link className="btn sec full" to={TOOLS_TAB_PATH}>
                Ver ferramentas conectadas
              </Link>
            }
          >
            Este terminal já está conectado. Pode fechar esta aba.
          </Message>
        )}
        {view.kind === 'denied' && (
          <Message title="Nada foi conectado" status>
            O terminal recebeu a recusa e não tem acesso. Se foi você, rode{' '}
            <code>npx zapet login</code> de novo.
          </Message>
        )}
        {view.kind === 'expired' && (
          <Message title="Este pedido expirou">
            Rode <code>npx zapet login</code> de novo no terminal para gerar outro código. O pedido
            vale 10 minutos.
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

/** Sem código no endereço (ou um que não existe): a pessoa digita o do terminal. */
function CodeEntry({
  problem,
  onCode,
}: {
  readonly problem?: string;
  readonly onCode: (code: string) => void;
}) {
  const [typed, setTyped] = useState('');
  const [invalid, setInvalid] = useState(false);
  const fieldId = useId();
  const hintId = useId();
  const shown = invalid ? 'Esse não é um código do Zapet.' : problem;

  function submit(event: FormEvent): void {
    event.preventDefault();
    const code = normalizeCliCode(typed);
    if (!code) {
      setInvalid(true);
      return;
    }
    setInvalid(false);
    onCode(code);
  }

  return (
    <form className="acard" onSubmit={submit} noValidate>
      <div className="center">
        <h1 className="sm">Autorizar o terminal</h1>
        <p className="lead">
          Digite o código que aparece no terminal depois de <code>npx zapet login</code>.
        </p>
      </div>
      <div className="field">
        <label htmlFor={fieldId}>Código</label>
        <input
          id={fieldId}
          className={shown ? 'inp e code-in' : 'inp code-in'}
          value={typed}
          autoComplete="off"
          autoCapitalize="characters"
          spellCheck={false}
          placeholder="WDJB-MJHT"
          aria-invalid={shown ? true : undefined}
          aria-describedby={shown ? hintId : undefined}
          onChange={(event) => setTyped(event.target.value)}
        />
        {shown && (
          <p id={hintId} className="hint err" role="alert">
            {shown} Confira o código no terminal ou rode <code>npx zapet login</code> de novo.
          </p>
        )}
      </div>
      <button type="submit" className="btn pri full">
        Continuar
      </button>
    </form>
  );
}

function TerminalCard({
  api,
  code,
  login,
  projects,
  me,
  now,
  onDone,
}: {
  readonly api: CliLoginApi;
  readonly code: string;
  readonly login: CliLoginView;
  readonly projects: readonly Project[];
  readonly me: Me;
  readonly now: () => Date;
  readonly onDone: (view: View) => void;
}) {
  const initialProject =
    projects.find((p) => p.id === me.account?.default_project_id)?.id ?? projects[0]?.id ?? '';
  const [projectId, setProjectId] = useState(initialProject);
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState<'approve' | 'deny' | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const projectField = useId();
  const titleId = useId();
  const project = projects.find((p) => p.id === projectId);
  const place = placeText(login.requestCity, login.requestCountry);
  const at = new Date(login.createdAt);
  const when = Number.isNaN(at.getTime())
    ? null
    : `${at.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })} (${ago(login.createdAt, now()) ?? 'agora'})`;

  async function decide(approve: boolean): Promise<void> {
    if (busy) return;
    if (approve && (!confirmed || !project)) return;
    setBusy(approve ? 'approve' : 'deny');
    setProblem(null);
    try {
      const result =
        approve && project ? await api.approve(code, project.id) : await api.deny(code);
      if (approve && project && result.status === 'approved') {
        onDone({ kind: 'authorized', email: me.user.email, project: project.name });
        return;
      }
      onDone(viewFor(result) ?? { kind: 'denied' });
    } catch (error) {
      if (error instanceof FerramentasRequestError && error.status === 404) {
        onDone({ kind: 'expired' });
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
        <div className="lg">$_</div>
        <span className="dots">•••</span>
        <div className="lg z">zp</div>
      </div>
      <div className="center">
        <h1 id={titleId}>Autorizar o terminal</h1>
        <p className="lead">Confira se o código abaixo é o mesmo que aparece no seu terminal.</p>
      </div>
      <div className="bigcode" role="img" aria-label={`Código ${login.userCode}`}>
        <div className="pair">
          {[...login.userCode].map((char, index) =>
            char === '-' ? (
              // biome-ignore lint/suspicious/noArrayIndexKey: posição fixa do código.
              <span key={index} className="sep">
                –
              </span>
            ) : (
              // biome-ignore lint/suspicious/noArrayIndexKey: posição fixa do código.
              <span key={index}>{char}</span>
            ),
          )}
        </div>
      </div>
      <section className="origin" aria-label="De onde veio o pedido">
        <h2>De onde veio o pedido</h2>
        <dl>
          <div>
            <dt>Aparelho</dt>
            <dd>{login.deviceName ?? 'Sem nome'}</dd>
          </div>
          <div>
            <dt>Local</dt>
            <dd>{place ?? 'Desconhecido'}</dd>
          </div>
          <div>
            <dt>IP</dt>
            <dd className="mono">{login.requestIp ?? 'Desconhecido'}</dd>
          </div>
          <div>
            <dt>Hora</dt>
            <dd>{when ?? 'Desconhecida'}</dd>
          </div>
        </dl>
      </section>
      {login.sameNetwork ? (
        <div className="note-info">
          <Icon name="lock" />
          <span>
            <b>Não autorize se o código for diferente</b> ou se você não rodou{' '}
            <code>npx zapet login</code> agora. Alguém pode estar tentando entrar na sua conta.
          </span>
        </div>
      ) : (
        <div className="note-warn" role="note">
          <Icon name="alert" />
          <span>
            <b>O pedido veio de outra rede.</b> Só aprove se foi você que rodou o comando agora. Se
            alguém mandou este link ou este código para você, cancele: a pessoa está tentando entrar
            na sua conta.
          </span>
        </div>
      )}
      <div className="field">
        <label htmlFor={projectField}>Projeto</label>
        {projects.length > 0 ? (
          <select
            id={projectField}
            className="inp"
            value={projectId}
            onChange={(event) => setProjectId(event.target.value)}
          >
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        ) : (
          <p className="hint err">Esta conta ainda não tem projeto para autorizar.</p>
        )}
      </div>
      <label className="terms">
        <input
          className="sr"
          type="checkbox"
          checked={confirmed}
          onChange={(event) => setConfirmed(event.target.checked)}
        />
        <span className={confirmed ? 'cbx on' : 'cbx'} aria-hidden="true">
          <Icon name="check" />
        </span>
        <span>
          O código é o mesmo do meu terminal e fui eu que rodei <code>npx zapet login</code> agora.
        </span>
      </label>
      {problem && (
        <p className="hint err" role="alert">
          {problem}
        </p>
      )}
      <div className="foot">
        <span className="grow">O CLI recebe acesso ao modo teste deste projeto.</span>
        <button
          type="button"
          className={busy === 'deny' ? 'btn gho l' : 'btn gho'}
          aria-busy={busy === 'deny' || undefined}
          disabled={busy !== null}
          onClick={() => void decide(false)}
        >
          {busy === 'deny' && <span className="sp" />}
          Cancelar
        </button>
        <button
          type="submit"
          className={busy === 'approve' ? 'btn pri l' : 'btn pri'}
          aria-busy={busy === 'approve' || undefined}
          disabled={busy !== null || !confirmed || !project}
        >
          {busy === 'approve' && <span className="sp" />}É o mesmo, autorizar
        </button>
      </div>
    </form>
  );
}
