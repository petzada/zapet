import type { MouseEvent, ReactNode } from 'react';
import { LINKS, WAITLIST_FIELD_ID } from './links.ts';

/**
 * Leva ao formulário do topo e já deixa o cursor no campo de e-mail.
 * Sem JavaScript (ou depois de entrar na lista), é uma âncora comum para o formulário.
 */
export function WaitlistLink({ className, children }: { className: string; children: ReactNode }) {
  function onClick(event: MouseEvent<HTMLAnchorElement>): void {
    const field = document.getElementById(WAITLIST_FIELD_ID);
    if (field === null) return;
    event.preventDefault();
    field.scrollIntoView({ block: 'center' });
    field.focus({ preventScroll: true });
  }
  return (
    <a className={className} href={LINKS.waitlist} onClick={onClick}>
      {children}
    </a>
  );
}
