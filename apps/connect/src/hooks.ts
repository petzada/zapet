// Pequenos ganchos da página: relógio, conexão do navegador e aba visível.
import { useEffect, useState, useSyncExternalStore } from 'react';

/** `Date.now()` que se atualiza a cada `everyMs` (para "válido por mais…" e contadores). */
export function useNow(everyMs: number, enabled = true): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!enabled) return;
    setNow(Date.now());
    const id = setInterval(() => setNow(Date.now()), everyMs);
    return () => clearInterval(id);
  }, [everyMs, enabled]);
  return now;
}

function subscribeOnline(notify: () => void): () => void {
  window.addEventListener('online', notify);
  window.addEventListener('offline', notify);
  return () => {
    window.removeEventListener('online', notify);
    window.removeEventListener('offline', notify);
  };
}

export function useOnline(): boolean {
  return useSyncExternalStore(
    subscribeOnline,
    () => navigator.onLine,
    () => true,
  );
}

function subscribeVisible(notify: () => void): () => void {
  document.addEventListener('visibilitychange', notify);
  return () => document.removeEventListener('visibilitychange', notify);
}

export function useVisible(): boolean {
  return useSyncExternalStore(
    subscribeVisible,
    () => document.visibilityState !== 'hidden',
    () => true,
  );
}
