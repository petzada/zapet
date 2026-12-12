// QR do computador (quadro 01 e folha S1 de `conexao.html`): renova a cada `refresh_in` (20 s),
// vira esqueleto enquanto busca o novo, para depois de 5 renovações sem ninguém escanear e fica
// embaçado sem internet. Problema do QR fica no QR; problema do link sobe para a página.
import { CONNECT_QR_REFRESH_SECONDS } from '@zapet/contracts';
import { useEffect, useRef, useState } from 'react';
import { type ConnectApi, ConnectRequestError } from './api';
import { clock } from './copy';
import { useNow } from './hooks';

/** Renovações automáticas antes de pausar ("QR parado", folha S1). */
export const QR_MAX_RENEWALS = 5;

export interface PanelEvents {
  readonly onConnected: (masked: string | null) => void;
  readonly onGone: (kind: 'expired' | 'revoked' | 'not_found') => void;
}

type Problem = { readonly kind: 'error' } | { readonly kind: 'rate'; readonly until: number };

export function QrPanel({
  token,
  api,
  online,
  onSwitch,
  onConnected,
  onGone,
}: PanelEvents & {
  readonly token: string;
  readonly api: ConnectApi;
  readonly online: boolean;
  readonly onSwitch: () => void;
}) {
  const [request, setRequest] = useState(0);
  const [qr, setQr] = useState<string | null>(null);
  const [busy, setBusy] = useState(true);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [paused, setPaused] = useState(false);
  const [deadline, setDeadline] = useState<number | null>(null);
  const [period, setPeriod] = useState(CONNECT_QR_REFRESH_SECONDS);
  const renewals = useRef(0);
  const events = useRef({ onConnected, onGone });
  events.current = { onConnected, onGone };
  const now = useNow(1000, deadline !== null || problem?.kind === 'rate');

  // Busca o QR (na abertura, a cada renovação e ao voltar a internet).
  // biome-ignore lint/correctness/useExhaustiveDependencies: `request` só dispara a busca.
  useEffect(() => {
    if (!online || paused) return;
    let alive = true;
    setBusy(true);
    setDeadline(null);
    api.qr(token).then(
      (body) => {
        if (!alive) return;
        if (body.status === 'connected') {
          events.current.onConnected(body.connected_phone_masked);
          return;
        }
        const seconds = body.refresh_in > 0 ? body.refresh_in : CONNECT_QR_REFRESH_SECONDS;
        setQr(body.qr_code);
        setProblem(null);
        setPeriod(seconds);
        setDeadline(Date.now() + seconds * 1000);
        setBusy(false);
      },
      (error: unknown) => {
        if (!alive) return;
        setBusy(false);
        if (error instanceof ConnectRequestError) {
          const gone = error.linkProblem;
          if (gone) return events.current.onGone(gone);
          if (error.status === 429) {
            return setProblem({
              kind: 'rate',
              until: Date.now() + (error.retryAfter ?? CONNECT_QR_REFRESH_SECONDS) * 1000,
            });
          }
        }
        setProblem({ kind: 'error' });
      },
    );
    return () => {
      alive = false;
    };
  }, [api, token, online, paused, request]);

  // Fim do prazo do QR: renova, ou pausa depois de 5 renovações.
  useEffect(() => {
    if (deadline === null) return;
    const id = setTimeout(
      () => {
        if (renewals.current >= QR_MAX_RENEWALS) {
          setDeadline(null);
          setPaused(true);
          return;
        }
        renewals.current += 1;
        setRequest((value) => value + 1);
      },
      Math.max(0, deadline - Date.now()),
    );
    return () => clearTimeout(id);
  }, [deadline]);

  // 429: tenta de novo sozinho depois do `Retry-After`.
  useEffect(() => {
    if (problem?.kind !== 'rate') return;
    const id = setTimeout(
      () => setRequest((value) => value + 1),
      Math.max(0, problem.until - Date.now()),
    );
    return () => clearTimeout(id);
  }, [problem]);

  const resume = (): void => {
    renewals.current = 0;
    setPaused(false);
    setProblem(null);
    setRequest((value) => value + 1);
  };

  const loading = busy && online && !paused;
  const skeleton = (loading && problem === null) || (qr === null && problem === null);
  const blurred = !skeleton && (!online || paused || problem !== null);
  const left = deadline === null ? 0 : Math.max(0, (deadline - now) / 1000);

  return (
    <div className="cx-qr">
      <div
        className={`qrbox${skeleton ? ' skel' : ''}${blurred ? ' exp' : ''}`}
        aria-busy={skeleton}
      >
        {skeleton || qr === null ? (
          <div className="shimmer" />
        ) : (
          <img className="qr" src={qr} alt="QR code para escanear com o WhatsApp" />
        )}
        {online && paused && (
          <div className="over">
            <button type="button" className="btn pri sm" onClick={resume}>
              Mostrar novo código
            </button>
          </div>
        )}
        {online && !paused && problem?.kind === 'error' && (
          <div className="over">
            <button type="button" className="btn pri sm" onClick={resume}>
              Tentar de novo
            </button>
          </div>
        )}
      </div>
      {paused ? (
        <p className="qr-note">
          Pausamos para economizar. Clique quando estiver com o celular na mão.
        </p>
      ) : problem?.kind === 'error' ? (
        <p className="qr-note" role="alert">
          Não conseguimos gerar o código agora.
        </p>
      ) : problem?.kind === 'rate' ? (
        <p className="qr-note" role="status">
          Muitas tentativas seguidas. Novo código em {clock((problem.until - now) / 1000)}.
        </p>
      ) : (
        <span className="timer">
          <i>
            <b style={{ width: `${loading ? 4 : Math.round((left / period) * 100)}%` }} />
          </i>
          {loading ? 'novo código…' : `novo código em ${clock(left)}`}
        </span>
      )}
      <div className="live">
        <span className="status s-wait">
          <span className="dot" />
          Aguardando você escanear
        </span>
      </div>
      <button type="button" className="alt" onClick={onSwitch}>
        Está no celular? Use um código
      </button>
    </div>
  );
}
