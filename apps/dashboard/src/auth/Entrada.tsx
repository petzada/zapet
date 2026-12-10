// Entrada do painel (design/telas/entrada.html): uma tela só para entrar e criar conta,
// com Google ou link mágico, sem senha (D-30). No 1º acesso vêm as duas perguntas e o aceite
// dos termos (D-32, D-93.16); depois, o Início.
//
// Tudo mora em `/entrar`. O que muda a tela:
// - a sessão (`GET /auth/me`): sem sessão, entrar; com sessão e sem aceite, as perguntas;
//   com conta pronta, segue para `?next=` ou para o Início;
// - `?error=` na volta do link mágico ou do Google (o Better Auth acrescenta ao endereço de
//   erro que a gente manda; `via=google` separa os dois casos);
// - `?motivo=sessao` quando a sessão expirou no meio do uso.
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import {
  externalLinks,
  Icon,
  type Me,
  type PageKey,
  pageTitles,
  paths,
  type SessionApi,
} from '../shell';
import type { AuthApi, CallbackUrls } from './api';
import {
  type CardProblem,
  ExpiredCard,
  type Invite,
  type LinkOutcome,
  LoadingCard,
  LoginCard,
  SentCard,
} from './cards';
import {
  getAnswers,
  getLastLogin,
  type OnboardingAnswers,
  saveAnswers,
  saveLastLogin,
} from './onboarding';
import { LegalFooter, Mascot } from './parts';
import { QuestionsCard } from './QuestionsCard';
import type { Turnstile } from './turnstile';
import { WhatsappStep, type WhatsappVerifier } from './WhatsappStep';

export interface EntradaServices {
  readonly session: SessionApi;
  readonly auth: AuthApi;
  readonly turnstile: Turnstile;
  /** Confirmação do WhatsApp por código (D-82). Sem ele, o 1º acesso tem um passo só. */
  readonly whatsapp?: WhatsappVerifier;
  /** Dados do convite a partir do `?convite=` do link (quadro 07). */
  readonly invites?: (token: string) => Promise<Invite | null>;
  /** Leva o navegador para o Google. Padrão: `location.assign`. */
  readonly redirect?: (url: string) => void;
  /** Origem do painel, para montar o endereço de volta. Padrão: a da janela. */
  readonly origin?: string;
}

type View =
  | { readonly kind: 'loading' }
  | { readonly kind: 'login'; readonly email?: string }
  | { readonly kind: 'sent'; readonly email: string }
  | { readonly kind: 'expired' }
  | { readonly kind: 'questions'; readonly me: Me; readonly withQuestions: boolean }
  | { readonly kind: 'whatsapp'; readonly me: Me };

/** Só caminho de dentro do painel: nada de mandar a pessoa para outro site depois de entrar. */
export function safeNext(value: string | null): string | null {
  if (!value?.startsWith('/') || value.startsWith('//') || value.includes('\\')) return null;
  const pathname = value.split(/[?#]/)[0];
  return pathname === paths.entrar ? null : value;
}

function nextTitle(next: string | null): string | null {
  if (!next) return null;
  const pathname = next.split(/[?#]/)[0];
  const key = (Object.keys(pageTitles) as PageKey[]).find((item) => paths[item] === pathname);
  return key ? pageTitles[key] : null;
}

export function Entrada({ services }: { readonly services: EntradaServices }) {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const next = safeNext(params.get('next'));
  const inviteToken = params.get('convite');
  const error = params.get('error');
  const viaGoogle = params.get('via') === 'google';
  const linkFailed = Boolean(error) && !viaGoogle;
  const googleProblem: CardProblem | null =
    error && viaGoogle ? (error === 'access_denied' ? 'google_closed' : 'google') : null;
  const sessionExpired = params.get('motivo') === 'sessao';

  const [view, setView] = useState<View>({ kind: 'loading' });
  const [offline, setOffline] = useState(false);
  const [invite, setInvite] = useState<Invite | null>(null);
  const last = useMemo(getLastLogin, []);
  const destination = next ?? paths.inicio;

  const load = useCallback(
    async (isCurrent: () => boolean): Promise<void> => {
      const entry: View = linkFailed ? { kind: 'expired' } : { kind: 'login' };
      let me: Me | null;
      try {
        me = await services.session.me();
      } catch {
        if (!isCurrent()) return;
        setOffline(true);
        setView((current) => (current.kind === 'loading' ? entry : current));
        return;
      }
      if (!isCurrent()) return;
      setOffline(false);
      if (!me) {
        setView((current) => (current.kind === 'loading' ? entry : current));
      } else if (me.account && !me.terms.needs_acceptance) {
        navigate(destination, { replace: true });
      } else {
        setView({ kind: 'questions', me, withQuestions: !me.account });
      }
    },
    [services, navigate, destination, linkFailed],
  );

  useEffect(() => {
    let current = true;
    void load(() => current);
    return () => {
      current = false;
    };
  }, [load]);

  // Sem conexão: tenta de novo sozinho quando a internet volta.
  useEffect(() => {
    if (!offline) return;
    const retry = () => void load(() => true);
    window.addEventListener('online', retry);
    return () => window.removeEventListener('online', retry);
  }, [offline, load]);

  useEffect(() => {
    if (!inviteToken || !services.invites) return;
    let current = true;
    services
      .invites(inviteToken)
      .then((found) => {
        if (current) setInvite(found);
      })
      .catch(() => {
        // Sem os dados do convite, a tela segue como a entrada comum.
      });
    return () => {
      current = false;
    };
  }, [inviteToken, services]);

  function callbackUrls(via: 'link' | 'google'): CallbackUrls {
    const back = new URL(paths.entrar, services.origin ?? window.location.origin);
    if (next) back.searchParams.set('next', next);
    if (inviteToken) back.searchParams.set('convite', inviteToken);
    const failed = new URL(back);
    failed.searchParams.set('via', via);
    return { callbackURL: back.toString(), errorCallbackURL: failed.toString() };
  }

  async function sendLink(email: string): Promise<LinkOutcome> {
    let turnstileToken: string;
    try {
      turnstileToken = await services.turnstile.token();
    } catch {
      return { status: 'robot' };
    }
    let result: LinkOutcome;
    try {
      result = await services.auth.requestMagicLink({
        email,
        turnstileToken,
        ...callbackUrls('link'),
      });
    } catch {
      setOffline(true);
      return { status: 'offline' };
    }
    setOffline(false);
    if (result.status === 'sent') {
      saveLastLogin({ method: 'email', email });
      setView({ kind: 'sent', email });
    }
    return result;
  }

  async function google(): Promise<boolean> {
    try {
      const result = await services.auth.googleUrl(callbackUrls('google'));
      if (result.status !== 'redirect') return false;
      saveLastLogin({ method: 'google', ...(last?.email && { email: last.email }) });
      (services.redirect ?? ((url: string) => window.location.assign(url)))(result.url);
      return true;
    } catch {
      setOffline(true);
      return false;
    }
  }

  async function accept(me: Me, answers: OnboardingAnswers | null): Promise<void> {
    const updated = await services.auth.acceptTerms(me.terms.current_version);
    if (!updated.account || updated.terms.needs_acceptance) {
      throw new Error('O aceite dos termos não foi gravado.');
    }
    if (answers) saveAnswers(answers);
    if (answers && services.whatsapp) setView({ kind: 'whatsapp', me: updated });
    else navigate(destination, { replace: true });
  }

  async function signOut(): Promise<void> {
    try {
      await services.session.signOut();
    } catch {
      // Não saiu: a pessoa continua na mesma tela e pode tentar de novo.
      return;
    }
    setView({ kind: 'login' });
  }

  const signedIn = view.kind === 'questions' || view.kind === 'whatsapp' ? view.me : null;
  const firstVisit = view.kind === 'login' && !last && !invite;
  const title = nextTitle(next);

  return (
    <div className="auth entrada">
      <div className="top">
        <div className="wm">zapet</div>
        <div className="r">
          {signedIn ? (
            <>
              <span className="who">{signedIn.user.email}</span>
              <button type="button" className="btn gho sm" onClick={() => void signOut()}>
                Sair
              </button>
            </>
          ) : (
            <>
              {firstVisit && <span className="first">Primeira vez aqui? É o mesmo caminho.</span>}
              {externalLinks.docs && (
                <a
                  className="btn gho sm"
                  href={externalLinks.docs}
                  target="_blank"
                  rel="noreferrer"
                >
                  <Icon name="book" />
                  Documentação
                </a>
              )}
            </>
          )}
        </div>
      </div>
      <main className="mid">
        {sessionExpired && !signedIn && view.kind !== 'loading' && (
          <div className="banner info" role="status">
            <span className="bi">
              <Icon name="clock" />
            </span>
            <span className="bt">
              <b>Sua sessão expirou.</b>{' '}
              {title ? `Entre de novo e voltamos para ${title}.` : 'Entre de novo para continuar.'}
            </span>
          </div>
        )}
        {view.kind === 'loading' && <LoadingCard />}
        {view.kind === 'login' && (
          <>
            {!invite && <Mascot pose="curioso" />}
            <LoginCard
              last={last}
              invite={invite}
              initialProblem={googleProblem}
              {...(view.email !== undefined && { email: view.email })}
              onSendLink={sendLink}
              onGoogle={google}
            />
          </>
        )}
        {view.kind === 'sent' && (
          <SentCard
            email={view.email}
            onChangeEmail={() => setView({ kind: 'login', email: view.email })}
            onResend={sendLink}
          />
        )}
        {view.kind === 'expired' && (
          <ExpiredCard initialEmail={last?.email ?? ''} onSendLink={sendLink} onGoogle={google} />
        )}
        {view.kind === 'questions' && (
          <QuestionsCard
            firstName={view.me.user.name.trim().split(/\s+/)[0] ?? ''}
            withQuestions={view.withQuestions}
            totalSteps={services.whatsapp ? 2 : 1}
            initial={getAnswers()}
            onSubmit={(answers) => accept(view.me, answers)}
          />
        )}
        {view.kind === 'whatsapp' && services.whatsapp && (
          <WhatsappStep
            verifier={services.whatsapp}
            totalSteps={2}
            onBack={() => setView({ kind: 'questions', me: view.me, withQuestions: true })}
            onDone={() => navigate(destination, { replace: true })}
          />
        )}
      </main>
      <LegalFooter />
      {offline && (
        <div className="bannerwrap">
          <div className="banner err" role="alert">
            <span className="bi">
              <Icon name="wifi" />
            </span>
            <span className="bt">
              <b>Sem conexão.</b> Seu link continua valendo; tentamos de novo quando a internet
              voltar.
            </span>
            <span className="ba">
              <button type="button" className="btn sec sm" onClick={() => void load(() => true)}>
                Tentar agora
              </button>
            </span>
          </div>
        </div>
      )}
    </div>
  );
}
