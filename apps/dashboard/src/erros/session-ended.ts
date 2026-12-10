// Aviso de sessão encerrada. Quem chama a API avisa aqui quando recebe 401 no meio do uso
// (`reportSessionEnded()`); a camada de erros abre o modal por cima da tela, sem desmontar
// a página, e fecha sozinha quando a sessão volta (`clearSessionEnded()`).
import { useSyncExternalStore } from 'react';

export type SessionEndReason = 'expired' | 'signed_out_elsewhere';

export interface SessionEnded {
  readonly reason: SessionEndReason;
  /** Quando alguém clicou em "Sair de todos os aparelhos", se a API disser. */
  readonly at?: Date;
}

let current: SessionEnded | null = null;
const listeners = new Set<() => void>();

function set(next: SessionEnded | null): void {
  if (current === next) return;
  current = next;
  for (const notify of listeners) notify();
}

export function reportSessionEnded(reason: SessionEndReason = 'expired', at?: Date): void {
  // O primeiro motivo fica: várias chamadas falhando juntas não trocam o texto do modal.
  if (current) return;
  set(at ? { reason, at } : { reason });
}

export function clearSessionEnded(): void {
  set(null);
}

export function getSessionEnded(): SessionEnded | null {
  return current;
}

function subscribe(notify: () => void): () => void {
  listeners.add(notify);
  return () => {
    listeners.delete(notify);
  };
}

export function useSessionEnded(): SessionEnded | null {
  return useSyncExternalStore(subscribe, getSessionEnded, getSessionEnded);
}
