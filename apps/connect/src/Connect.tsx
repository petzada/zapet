// Página pública `conectar.zapet.dev/<token>` (F3-05, D-14, D-107, D-128; `conexao.html`).
// Uma coluna central, mobile-first (390 px). No celular, código de pareamento; no computador,
// QR; troca manual entre os dois. Status ao vivo pelo WebSocket da API. Problema do link troca o
// cartão inteiro; problema do QR ou do código fica nele.
//
// Endereço da agência (F7-02b): a mesma página atende `<slug>.zapet.dev/<token>`. A agência vem do
// `Host` (`agency`); a API confere pela origem que o link é dela (de outra conta: `404`) e manda a
// marca. Enquanto carrega num endereço de agência, o topo fica vazio em vez de piscar o Zapet.
import { BRAND_COLOR_PATTERN, type ConnectBrand, type ConnectLiveMessage } from '@zapet/contracts';
import {
  type CSSProperties,
  type ReactNode,
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react';
import { type ConnectApi, type ConnectPageBody, ConnectRequestError } from './api';
import { CodePanel } from './CodePanel';
import { clock, systemOf, whoAsked } from './copy';
import { dayAndHour, hour, remaining, when } from './format';
import { useNow, useOnline } from './hooks';
import { Icon } from './Icon';
import { openLive, type SocketFactory } from './live';
import { Mascot } from './Mascot';
import { QrPanel } from './QrPanel';

export interface ConnectProps {
  /** Token do caminho, ou `null` quando o endereço veio sem token. */
  readonly token: string | null;
  readonly api: ConnectApi;
  /** Aberto num celular: começa pelo código de pareamento. */
  readonly phoneDevice: boolean;
  /** Fábrica de WebSocket (o teste passa uma falsa). */
  readonly socket?: SocketFactory;
  /** Slug do endereço da agência (`<slug>.zapet.dev`), ou `null` na página do Zapet. */
  readonly agency?: string | null;
}

type GoneKind = 'expired' | 'revoked' | 'not_found';

type View =
  | { readonly kind: 'loading' }
  | { readonly kind: 'failed'; readonly retryAt: number | null }
  | { readonly kind: 'gone'; readonly reason: GoneKind }
  | {
      readonly kind: 'connected';
      readonly masked: string | null;
      readonly at: string | null;
      /** Conectou com a página aberta (quadro 04); senão, "já está conectado" (folha S1). */
      readonly fresh: boolean;
    }
  | { readonly kind: 'waiting' };

export function Connect({ token, api, phoneDevice, socket, agency = null }: ConnectProps) {
  const [view, setView] = useState<View>(token ? { kind: 'loading' } : gone('not_found'));
  const [page, setPage] = useState<ConnectPageBody | null>(null);
  const [method, setMethod] = useState<'qr' | 'code'>(phoneDevice ? 'code' : 'qr');
  const [attempt, setAttempt] = useState(0);
  const online = useOnline();
  const waiting = view.kind === 'waiting';
  const now = useNow(view.kind === 'failed' && view.retryAt ? 1000 : 30_000);
  const viewRef = useRef(view);
  viewRef.current = view;

  /** Estado final: só sai de "aguardando" (um final nunca troca por outro). */
  const finish = useCallback((next: View): void => {
    const current = viewRef.current.kind;
    if (current === 'gone' || current === 'connected') return;
    viewRef.current = next;
    setView(next);
  }, []);

  const connectedNow = useCallback(
    (masked: string | null, at: string = new Date().toISOString()) =>
      finish({ kind: 'connected', masked, at, fresh: true }),
    [finish],
  );
  const goneNow = useCallback((reason: GoneKind) => finish(gone(reason)), [finish]);

  // Abre o link (e tenta de novo depois de falha ou de 429).
  // biome-ignore lint/correctness/useExhaustiveDependencies: `attempt` só dispara a busca.
  useEffect(() => {
    if (!token) return;
    let alive = true;
    setView({ kind: 'loading' });
    api.page(token).then(
      (body) => {
        if (!alive) return;
        setPage(body);
        if (body.status === 'connected') {
          setView({
            kind: 'connected',
            masked: body.connected_phone_masked,
            at: body.connected_at,
            fresh: false,
          });
        } else if (!(Date.parse(body.expires_at) > Date.now())) {
          setView(gone('expired'));
        } else {
          setView({ kind: 'waiting' });
        }
      },
      (error: unknown) => {
        if (!alive) return;
        if (error instanceof ConnectRequestError) {
          if (error.linkProblem) return setView(gone(error.linkProblem));
          if (error.status === 429) {
            return setView({
              kind: 'failed',
              retryAt: Date.now() + (error.retryAfter ?? 5) * 1000,
            });
          }
        }
        setView({ kind: 'failed', retryAt: null });
      },
    );
    return () => {
      alive = false;
    };
  }, [api, token, attempt]);

  // Falha ao abrir: 429 tenta sozinho no `Retry-After`; sem internet, tenta quando voltar.
  useEffect(() => {
    if (view.kind !== 'failed') return;
    if (view.retryAt !== null) {
      const id = setTimeout(() => setAttempt((n) => n + 1), Math.max(0, view.retryAt - Date.now()));
      return () => clearTimeout(id);
    }
    const retry = (): void => setAttempt((n) => n + 1);
    window.addEventListener('online', retry);
    return () => window.removeEventListener('online', retry);
  }, [view]);

  // O link vence com a página aberta: vira "expirado" sozinho, sem depender da API.
  useEffect(() => {
    if (!waiting || !page) return;
    const id = setTimeout(
      () => goneNow('expired'),
      Math.max(0, Date.parse(page.expires_at) - Date.now()),
    );
    return () => clearTimeout(id);
  }, [waiting, page, goneNow]);

  // Status ao vivo enquanto aguarda.
  useEffect(() => {
    if (!waiting || !token) return;
    return openLive({
      url: api.liveUrl(token),
      ...(socket && { socket }),
      onStatus: (message: ConnectLiveMessage) => {
        if (message.status === 'connected')
          connectedNow(message.connected_phone_masked, message.at);
        else if (message.status === 'expired' || message.status === 'revoked')
          goneNow(message.status);
      },
    });
  }, [waiting, token, api, socket, connectedNow, goneNow]);

  const left = waiting && page ? remaining(page.expires_at, now) : null;
  const inviter = page?.inviter_name ?? null;

  const brand = page?.brand ?? null;

  return (
    <div className="cn" style={brandStyle(brand)}>
      <header className="cn-top">
        <BrandMark brand={brand} pending={agency !== null && view.kind === 'loading'} />
        {left && (
          <span className="valid">
            <Icon name="lock" />
            <span className="wide">Link válido por mais {left}</span>
            <span className="narrow">Válido por {left}</span>
          </span>
        )}
      </header>
      <main className="cn-mid">
        {!online && view.kind !== 'gone' && view.kind !== 'connected' && (
          <div className="banner warn" role="status">
            <span className="bi">
              <Icon name="wifi" />
            </span>
            <span className="bt">
              <b>Sem internet neste {phoneDevice ? 'celular' : 'computador'}.</b> Tentando de novo…
            </span>
          </div>
        )}
        {body()}
      </main>
    </div>
  );

  function body(): ReactNode {
    switch (view.kind) {
      case 'loading':
        return (
          <section className="cx one" aria-busy="true" aria-label="Carregando o link">
            <div className="skel title" />
            <div className="qrbox skel">
              <div className="shimmer" />
            </div>
          </section>
        );
      case 'failed':
        return view.retryAt !== null ? (
          <Result pose="esperando" title="Muitas tentativas seguidas">
            <p>Espere um pouco: tentamos de novo em {clock((view.retryAt - now) / 1000)}.</p>
          </Result>
        ) : (
          <Result pose="preocupado" title="Não conseguimos abrir este link agora">
            <p>Confira se a internet está funcionando e tente de novo.</p>
            <button type="button" className="btn pri lg" onClick={() => setAttempt((n) => n + 1)}>
              Tentar de novo
            </button>
          </Result>
        );
      case 'gone':
        return (
          <Gone
            reason={view.reason}
            inviter={inviter}
            expiresAt={page?.expires_at ?? null}
            now={now}
          />
        );
      case 'connected':
        return view.fresh ? (
          <Result pose="comemorando" title="Pronto, conectado!" fine={page ? fine(inviter) : null}>
            <p>
              O WhatsApp da {page?.instance_name ?? 'sua empresa'} já está ligado{' '}
              {systemOf(inviter)}.<span className="wide"> Pode fechar esta página.</span>
            </p>
            {view.masked && <div className="num">{view.masked}</div>}
            <span className="status s-ok">
              <span className="dot" />
              {view.at ? `Conectado às ${hour(view.at)}` : 'Conectado'}
            </span>
            <p className="narrow close">Pode fechar esta página.</p>
          </Result>
        ) : (
          <Result title="Este WhatsApp já está conectado" badge>
            <p>
              {[view.masked, view.at && `desde ${dayAndHour(view.at)}`].filter(Boolean).join(' · ')}
              {view.masked || view.at ? '. ' : ''}Não precisa fazer mais nada.
            </p>
          </Result>
        );
      case 'waiting': {
        if (!page || !token) return null;
        if (method === 'code') {
          return (
            <section className="cx code" aria-label="Conectar com código">
              <CodePanel
                token={token}
                api={api}
                online={online}
                phoneDevice={phoneDevice}
                inviter={inviter}
                instanceName={page.instance_name}
                onSwitch={() => setMethod('qr')}
                onConnected={(masked) => connectedNow(masked)}
                onGone={goneNow}
              />
            </section>
          );
        }
        return (
          <section className="cx qr" aria-label="Conectar com QR code">
            <Mascot pose="espiando" className="peek" />
            <div className="cx-head">
              <p className="who">{whoAsked(inviter)}</p>
              <h1>Conecte o WhatsApp da {page.instance_name}</h1>
            </div>
            <QrPanel
              token={token}
              api={api}
              online={online}
              onSwitch={() => setMethod('code')}
              onConnected={(masked) => connectedNow(masked)}
              onGone={goneNow}
            />
            <ol className="howto">
              <li>
                <span>
                  Abra o <b>WhatsApp</b> no celular deste número
                </span>
              </li>
              <li>
                <span>
                  Toque em <b>⋮ › Aparelhos conectados › Conectar aparelho</b> (no iPhone:{' '}
                  <b>Configurações</b>)
                </span>
              </li>
              <li>
                <span>
                  Aponte a câmera para o código <span className="wide">ao lado</span>
                  <span className="narrow">acima</span>
                </span>
              </li>
            </ol>
            <p className="fine">{fine(inviter)}</p>
          </section>
        );
      }
    }
  }
}

function gone(reason: GoneKind): View {
  return { kind: 'gone', reason };
}

function fine(inviter: string | null): ReactNode {
  return (
    <>
      O Zapet conecta seu WhatsApp {systemOf(inviter)}, que passa a enviar e receber mensagens por
      ele. Para desconectar, vá em <b>WhatsApp › Aparelhos conectados</b> e toque em sair.
    </>
  );
}

function Result({
  pose,
  title,
  badge,
  fine: fineText,
  children,
}: {
  readonly pose?: 'comemorando' | 'esperando' | 'preocupado';
  readonly title: string;
  /** "Conectado" acima do título (folha S1, já conectado). */
  readonly badge?: boolean;
  readonly fine?: ReactNode;
  readonly children: ReactNode;
}) {
  return (
    <section className="cx one" aria-live="polite">
      {pose && <Mascot pose={pose} className="m" />}
      {badge && (
        <span className="status s-ok badge">
          <span className="dot" />
          Conectado
        </span>
      )}
      <h1>{title}</h1>
      {children}
      {fineText && <p className="fine">{fineText}</p>}
    </section>
  );
}

function Gone({
  reason,
  inviter,
  expiresAt,
  now,
}: {
  readonly reason: GoneKind;
  readonly inviter: string | null;
  readonly expiresAt: string | null;
  readonly now: number;
}) {
  if (reason === 'expired') {
    return (
      <Result pose="preocupado" title="Este link expirou">
        <p>
          Por segurança, links de conexão valem 24 horas. Peça um novo{' '}
          {inviter ? (
            <>
              para a <b>{inviter}</b>, que te enviou este.
            </>
          ) : (
            'para quem te enviou este.'
          )}
        </p>
        {expiresAt && (
          <span className="status s-idle">
            <span className="dot" />
            Expirou {when(expiresAt, now)}
          </span>
        )}
      </Result>
    );
  }
  if (reason === 'revoked') {
    return (
      <Result pose="preocupado" title="Este link não vale mais">
        <p>
          {inviter ? (
            <>
              A <b>{inviter}</b> cancelou este link. Peça um novo para ela.
            </>
          ) : (
            'Quem te enviou cancelou este link. Peça um novo para essa pessoa.'
          )}
        </p>
      </Result>
    );
  }
  return (
    <Result title="Não achamos este link">
      <p>
        Confira se ele veio inteiro na mensagem. Se continuar, peça um novo para quem te enviou.
      </p>
    </Result>
  );
}

/**
 * Marca de quem gerou o link (F7-02, Agentes 3+): logo e nome no topo. Os valores chegam já
 * validados pela API; a página ainda confere antes de usar (nada de CSS ou HTML livre).
 */
function BrandMark({
  brand,
  pending,
}: {
  readonly brand: ConnectBrand | null;
  /** Endereço de agência ainda carregando: nada no lugar da marca. */
  readonly pending: boolean;
}) {
  if (pending) return <span className="wm" aria-hidden="true" />;
  const logo = brand?.logo_url && safeImageUrl(brand.logo_url) ? brand.logo_url : null;
  if (!brand || (!brand.name && !logo)) return <span className="wm">zapet</span>;
  return (
    <span className="brand">
      {logo && <img src={logo} alt={brand.name ? '' : 'Logo'} />}
      {brand.name && <span className="bn">{brand.name}</span>}
    </span>
  );
}

function safeImageUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' || parsed.hostname === 'localhost';
  } catch {
    return false;
  }
}

/** Cor de destaque da conta nos botões, só se for um hex válido (o contraste a API já garantiu). */
function brandStyle(brand: ConnectBrand | null): CSSProperties | undefined {
  const color = brand?.accent_color;
  const on = brand?.accent_on;
  if (!color || !on || !BRAND_COLOR_PATTERN.test(color) || !BRAND_COLOR_PATTERN.test(on)) {
    return undefined;
  }
  return {
    '--color-primary': color,
    '--color-primary-hover': `color-mix(in srgb, ${color} 88%, ${on})`,
    '--color-primary-pressed': `color-mix(in srgb, ${color} 78%, ${on})`,
    '--color-on-primary': on,
  } as CSSProperties;
}
