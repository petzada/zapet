// Comportamento dos menus da casca (conta.html, "Menu · teclado"):
// setas navegam, Esc fecha e devolve o foco a quem abriu, clicar fora fecha.
import { type KeyboardEvent, type RefObject, useEffect, useRef } from 'react';

const STOPS = '[role="menuitem"], [role="menuitemradio"], [role="radio"][aria-checked="true"]';

function stops(menu: HTMLElement | null): HTMLElement[] {
  return menu ? [...menu.querySelectorAll<HTMLElement>(STOPS)] : [];
}

export interface MenuBehavior {
  readonly menuRef: RefObject<HTMLDivElement | null>;
  readonly onKeyDown: (event: KeyboardEvent<HTMLDivElement>) => void;
}

/** `onClose` precisa ser estável (useCallback), senão o menu perde o foco a cada render. */
export function useMenu(
  open: boolean,
  onClose: () => void,
  anchor: RefObject<HTMLElement | null>,
): MenuBehavior {
  const menuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    stops(menuRef.current)[0]?.focus();
    const onPointerDown = (event: PointerEvent): void => {
      const target = event.target;
      if (!(target instanceof Node)) return;
      if (menuRef.current?.contains(target) || anchor.current?.contains(target)) return;
      onClose();
    };
    document.addEventListener('pointerdown', onPointerDown);
    return () => document.removeEventListener('pointerdown', onPointerDown);
  }, [open, onClose, anchor]);

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>): void {
    if (event.key === 'Escape') {
      event.preventDefault();
      onClose();
      anchor.current?.focus();
      return;
    }
    if (event.key === 'Tab') {
      onClose();
      return;
    }
    const items = stops(menuRef.current);
    const last = items.length - 1;
    const current = items.indexOf(document.activeElement as HTMLElement);
    let next: number;
    if (event.key === 'ArrowDown') next = current >= last ? 0 : current + 1;
    else if (event.key === 'ArrowUp') next = current <= 0 ? last : current - 1;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = last;
    else return;
    event.preventDefault();
    items[next]?.focus();
  }

  return { menuRef, onKeyDown };
}
