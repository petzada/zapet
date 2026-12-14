// Entrada do painel (design/telas/entrada.html): uma tela só para entrar e criar conta,
// com Google ou link mágico, sem senha (D-30). No 1º acesso vêm as duas perguntas e o aceite
// dos termos (D-32, D-93.16); depois, o Início.
//
// Tudo mora em `/entrar`. O que muda a tela:
// - a sessão (`GET /auth/me`): sem sessão, entrar; com sessão e sem aceite, as perguntas;
//   com conta pronta, segue para `?next=` ou para o Início;
// - `?error=` na volta do link mágico ou do Google (o Better Auth acrescenta ao endereço de
//   erro que a gente manda; `via=google` separa os dois casos);
// - `?motivo=sessao` quando a sessão expirou no meio do uso;
// - o beta fechado (F2-16, D-97): `GET /auth/signup/status` diz se o cadastro está aberto e se o
//   link do convite (`?convite=`) vale. Com convite, o cadastro vai pelas rotas de cadastro com o
//   `invite_token` e o aceite dos termos; a recusa chega no header `Zapet-Signup-Error` ou, na
//   volta do link mágico e do Google, como `?error=signup_closed`.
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
import { type AuthApi, type CallbackUrls, NoAccountError, type SignupStatus } from './api';
import { ClosedCard, type ClosedReason, type InviteRequestOutcome, RequestedCard } from './beta';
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
  /**
   * Aceita o convite para a organização (F7-02) com o aceite dos termos: a conta passa a ser a de
   * quem convidou. Sem ele, o aceite cai no cadastro comum.
   */
  readonly acceptInvite?: (token: string, termsVersion: string) => Promise<void>;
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
  | { readonly kind: 'closed'; readonly reason: ClosedReason; readonly email?: string }
  | { readonly kind: 'requested'; readonly email: string; readonly since?: string }
  | {
      readonly kind: 'questions';
      readonly me: Me;
      readonly withQuestions: boolean;
      /** Termos já aceitos no cadastro pelo convite do beta. */
      readonly termsAccepted?: boolean;
    }
  | { readonly kind: 'whatsapp'; readonly me: Me };

/** Sem resposta do status, segue como cadastro aberto: a API recusa de qualquer jeito. */
const UNKNOWN_STATUS: SignupStatus = { open: true, invite: null };

/**
 * Só caminho de dentro do painel: nada de mandar a pessoa para outro site depois de entrar. Recusa
 * caractere de controle (tab e quebra de linha somem no parser de URL: `/\t/fora` vira `//fora`).
 */
export function safeNext(value: string | null): string | null {
  if (!value?.startsWith('/') || value.startsWith('//') || value.includes('\\')) return null;
  // biome-ignore lint/suspicious/noControlCharactersInRegex: é exatamente o que recusamos.
  if (/[\u0000-\u001f\u007f]/.test(value)) return null;
  const pathname = value.split(/[?#]/)[0];
  return pathname === paths.entrar ? null : value;
}

function emailOf(view: View): { email?: string } {
  return view.kind === 'login' && view.email ? { email: view.email } : {};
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
  // Beta fechado: a conta não nasceu porque o e-mail não tem convite.
  const signupClosed = error === 'signup_closed';
  const linkFailed = Boolean(error) && !viaGoogle && !signupClosed;
  const googleProblem: CardProblem | null =
    error && viaGoogle && !signupClosed
      ? error === 'access_denied'
        ? 'google_closed'
        : 'google'
      : null;
  const sessionExpired = params.get('motivo') === 'sessao';

  const [view, setView] = useState<View>({ kind: 'loading' });
  const [offline, setOffline] = useState(false);
  const [invite, setInvite] = useState<Invite | null>(null);
  const [signup, setSignup] = useState<SignupStatus | null>(null);
  /**
   * Chegou pelo link do convite do beta, com o cadastro fechado. O `?convite=` é o mesmo do
   * convite para uma organização (quadro 07): quando o token é de organização, ele ganha.
   */
  const betaInvite = Boolean(inviteToken) && signup !== null && !signup.open && !invite;
  const last = useMemo(getLastLogin, []);
  const destination = next ?? paths.inicio;

  /** Primeira tela sem sessão, pelo erro da volta e pelo estado do cadastro. */
  const entryView = useCallback(
    (status: SignupStatus, orgInvite: Invite | null): View => {
      const linkStatus = !status.open && inviteToken && !orgInvite ? status.invite : null;
      if (linkStatus && linkStatus !== 'valid') return { kind: 'closed', reason: 'invite_invalid' };
      // Com o convite valendo, `signup_closed` é a conta de outro e-mail: o card do convite avisa.
      if (signupClosed && linkStatus !== 'valid')
        return { kind: 'closed', reason: 'invite_required' };
      if (linkFailed) return { kind: 'expired' };
      return { kind: 'login' };
    },
    [signupClosed, linkFailed, inviteToken],
  );

  const load = useCallback(
    async (isCurrent: () => boolean): Promise<void> => {
      let me: Me | null;
      let status: SignupStatus;
      // Convite para uma organização (quadro 07): sem os dados dele, a tela segue como a comum.
      const orgLookup: Promise<Invite | null> =
        inviteToken && services.invites
          ? services.invites(inviteToken).catch(() => null)
          : Promise.resolve(null);
      try {
        [me, status] = await Promise.all([
          services.session.me(),
          services.auth.signupStatus(inviteToken).catch(() => UNKNOWN_STATUS),
        ]);
      } catch {
        const orgInvite = await orgLookup;
        if (!isCurrent()) return;
        setOffline(true);
        setInvite(orgInvite);
        setView((current) =>
          current.kind === 'loading' ? entryView(UNKNOWN_STATUS, orgInvite) : current,
        );
        return;
      }
      const orgInvite = await orgLookup;
      if (!isCurrent()) return;
      setOffline(false);
      setInvite(orgInvite);
      setSignup(status);
      if (!me) {
        setView((current) => (current.kind === 'loading' ? entryView(status, orgInvite) : current));
      } else if (me.account && !me.terms.needs_acceptance) {
        // Cadastro pelo convite do beta: os termos foram aceitos antes do link, então as
        // perguntas do 1º acesso vêm sem a caixa de aceite.
        if (inviteToken && !orgInvite && me.account.role === 'owner' && !getAnswers()) {
          setView({ kind: 'questions', me, withQuestions: true, termsAccepted: true });
        } else {
          navigate(destination, { replace: true });
        }
      } else {
        // Quem entra por convite para uma organização pula as perguntas (quadro 07).
        setView({ kind: 'questions', me, withQuestions: !me.account && !orgInvite });
      }
    },
    [services, navigate, destination, inviteToken, entryView],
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
      result = betaInvite
        ? await services.auth.signupMagicLink({
            email,
            turnstileToken,
            inviteToken,
            callbackURL: callbackUrls('link').callbackURL,
          })
        : await services.auth.requestMagicLink({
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
    } else if (result.status === 'refused' && result.reason !== 'invite_email_mismatch') {
      setView({ kind: 'closed', reason: result.reason, email });
    }
    return result;
  }

  async function requestInvite(email: string): Promise<InviteRequestOutcome> {
    let turnstileToken: string;
    try {
      turnstileToken = await services.turnstile.token();
    } catch {
      return { status: 'robot' };
    }
    let result: InviteRequestOutcome;
    try {
      result = await services.auth.requestInvite({ email, turnstileToken });
    } catch {
      setOffline(true);
      return { status: 'offline' };
    }
    setOffline(false);
    if (result.status === 'joined') setView({ kind: 'requested', email });
    else if (result.status === 'already_joined') {
      setView({ kind: 'requested', email, since: result.since });
    }
    return result;
  }

  async function google(): Promise<boolean> {
    try {
      let result: Awaited<ReturnType<AuthApi['signupGoogle']>>;
      if (betaInvite) {
        let turnstileToken: string;
        try {
          turnstileToken = await services.turnstile.token();
        } catch {
          return false;
        }
        // As rotas de cadastro só aceitam um endereço de volta: o de erro, que marca o Google.
        result = await services.auth.signupGoogle({
          inviteToken,
          turnstileToken,
          callbackURL: callbackUrls('google').errorCallbackURL,
        });
      } else {
        result = await services.auth.googleUrl(callbackUrls('google'));
      }
      if (result.status === 'refused') {
        if (result.reason === 'invite_email_mismatch') return false;
        setView({ kind: 'closed', reason: result.reason });
        return true;
      }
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
    if (!me.account && invite && inviteToken && services.acceptInvite) {
      await services.acceptInvite(inviteToken, me.terms.current_version);
      navigate(destination, { replace: true });
      return;
    }
    let updated = me;
    if (!me.account || me.terms.needs_acceptance) {
      try {
        updated = await services.auth.acceptTerms(me.terms.current_version);
      } catch (error) {
        // Beta fechado: identidade sem conta e sem convite do beta (ex.: removida do time).
        if (error instanceof NoAccountError) {
          setView({ kind: 'closed', reason: 'no_account', email: me.user.email });
          return;
        }
        throw error;
      }
      if (!updated.account || updated.terms.needs_acceptance) {
        throw new Error('O aceite dos termos não foi gravado.');
      }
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
  const closedBeta = signup !== null && !signup.open;
  const firstVisit = view.kind === 'login' && !last && !invite && !closedBeta;
  const title = nextTitle(next);
  // Veio da autorização de uma ferramenta de IA (F5-08, ferramentas.html, S1): depois de entrar,
  // volta para ela. Sem sessão a página não sabe o nome da ferramenta.
  const nextPath = next?.split(/[?#]/)[0];
  const authorizing = nextPath === paths.autorizar || nextPath === paths.cli;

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
        {authorizing && !sessionExpired && !signedIn && view.kind === 'login' && (
          <div className="banner info" role="status">
            <span className="bi">
              <Icon name="lock" />
            </span>
            <span className="bt">
              <b>Entre para autorizar a ferramenta.</b> Depois voltamos para esta página.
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
              variant={betaInvite ? 'beta_invite' : closedBeta && !invite ? 'closed' : 'default'}
              onAskInvite={() =>
                setView({ kind: 'closed', reason: 'invite_required', ...emailOf(view) })
              }
              initialProblem={signupClosed && betaInvite ? 'invite_mismatch' : googleProblem}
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
        {view.kind === 'closed' && (
          <ClosedCard
            reason={view.reason}
            initialEmail={view.email ?? last?.email ?? ''}
            onRequest={requestInvite}
            onSignIn={() => setView({ kind: 'login' })}
          />
        )}
        {view.kind === 'requested' && (
          <RequestedCard
            email={view.email}
            {...(view.since && { since: view.since })}
            onBack={() => setView({ kind: 'login' })}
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
            termsAccepted={view.termsAccepted ?? false}
            {...(invite &&
              !view.me.account && {
                heading: {
                  title: `Entrar em ${invite.organizationName}`,
                  lead: `${invite.inviterName} te convidou como ${invite.roleLabel}. Aceite os termos de uso para entrar no time.`,
                },
              })}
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
