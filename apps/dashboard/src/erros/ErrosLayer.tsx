// Camada de casos de borda em volta das páginas do painel: faixa de "sem conexão", toast de
// "conexão de volta" e o modal de sessão expirada (erros.html, quadro 06 e folha S1).
// Entra como rota sem caminho dentro da casca, então a página da rota nunca desmonta.
import { useEffect, useRef, useState } from 'react';
import { Outlet } from 'react-router';
import { Icon } from '../shell/Icon';
import { useShell } from '../shell/Shell';
import type { SessionApi } from '../shell/session';
import { type ReauthActions, SessionEndedModal } from './SessionEndedModal';
import {
  clearSessionEnded,
  getSessionEnded,
  reportSessionEnded,
  useSessionEnded,
} from './session-ended';
import { useOnline } from './useOnline';

/** Quanto o toast de "Conexão de volta" fica na tela. */
export const BACK_ONLINE_TOAST_MS = 4000;
/** Ao voltar para a aba, confere a sessão se a última conferência tem mais que isso. */
export const SESSION_RECHECK_MS = 5 * 60 * 1000;

export interface ErrosLayerProps {
  readonly session: SessionApi;
  readonly reauth?: ReauthActions;
}

/** Confere a sessão quando a pessoa volta para a aba: abre o modal se caiu, fecha se voltou. */
function useSessionWatch(session: SessionApi): void {
  useEffect(() => {
    let lastCheck = Date.now();
    let checking = false;

    async function check(): Promise<void> {
      if (checking || document.visibilityState !== 'visible') return;
      const ended = getSessionEnded() !== null;
      if (!ended && Date.now() - lastCheck < SESSION_RECHECK_MS) return;
      checking = true;
      try {
        const me = await session.me();
        lastCheck = Date.now();
        if (me) clearSessionEnded();
        else reportSessionEnded('expired');
      } catch {
        // Sem rede ou API fora: não é sessão expirada. A próxima volta à aba confere de novo.
      } finally {
        checking = false;
      }
    }

    const onChange = () => void check();
    window.addEventListener('focus', onChange);
    document.addEventListener('visibilitychange', onChange);
    return () => {
      window.removeEventListener('focus', onChange);
      document.removeEventListener('visibilitychange', onChange);
    };
  }, [session]);
}

export function ErrosLayer({ session, reauth }: ErrosLayerProps) {
  const { me } = useShell();
  const online = useOnline();
  const ended = useSessionEnded();
  const [backOnline, setBackOnline] = useState(false);
  const wasOffline = useRef(false);

  useSessionWatch(session);

  useEffect(() => {
    if (!online) {
      wasOffline.current = true;
      setBackOnline(false);
      return;
    }
    if (!wasOffline.current) return;
    wasOffline.current = false;
    setBackOnline(true);
    const timer = setTimeout(() => setBackOnline(false), BACK_ONLINE_TOAST_MS);
    return () => clearTimeout(timer);
  }, [online]);

  // O aviso não passa de uma conta para a próxima que abrir o painel nesta aba.
  useEffect(() => clearSessionEnded, []);

  return (
    <>
      {!online && (
        <div className="banner err erros-offline" role="alert">
          <span className="bi">
            <Icon name="wifi" />
          </span>
          <span className="bt">
            <b>Você está sem conexão.</b> Tentamos de novo assim que a internet voltar.
          </span>
        </div>
      )}
      <Outlet />
      <div className="toasts erros-toasts" role="status">
        {backOnline && (
          <div className="toast">
            <span className="tic ok">
              <Icon name="check" />
            </span>
            <div className="tb">
              <b>Conexão de volta</b>
              <span>Tudo sincronizado.</span>
            </div>
          </div>
        )}
      </div>
      {ended && (
        <SessionEndedModal ended={ended} email={me.user.email} {...(reauth && { reauth })} />
      )}
    </>
  );
}
