// Menu do avatar (conta.html, quadro 08): abre pelo card do rodapé da barra lateral.
// Em cima, quem está logado; depois Conta, Perfil, Notificações e Time e marca (F7-02); no meio, o tema;
// embaixo, ajuda, documentação, status e Sair (sem confirmação).
import { getThemeChoice, setThemeChoice, type ThemeChoice } from '@zapet/ui';
import { type RefObject, useState } from 'react';
import { Link } from 'react-router';
import { Icon } from './Icon';
import { externalLinks, paths } from './paths';
import { Segmented, type SegmentedOption } from './Segmented';
import type { Me } from './session';
import { useMenu } from './useMenu';

const THEME_OPTIONS: readonly SegmentedOption<ThemeChoice>[] = [
  { value: 'light', label: 'Claro' },
  { value: 'dark', label: 'Escuro' },
  { value: 'system', label: 'Sistema' },
];

export interface AvatarMenuProps {
  readonly id: string;
  readonly user: Me['user'];
  readonly invoiceOpen: boolean;
  readonly anchor: RefObject<HTMLElement | null>;
  /** Estável (useCallback). */
  readonly onClose: () => void;
  readonly onSignOut: () => void;
}

export function AvatarMenu({ id, user, invoiceOpen, anchor, onClose, onSignOut }: AvatarMenuProps) {
  const [theme, setTheme] = useState<ThemeChoice>(getThemeChoice);
  const { menuRef, onKeyDown } = useMenu(true, onClose, anchor);

  function chooseTheme(choice: ThemeChoice): void {
    setThemeChoice(choice);
    setTheme(choice);
  }

  return (
    <div
      ref={menuRef}
      id={id}
      className="menu amenu"
      role="menu"
      aria-label="Conta"
      onKeyDown={onKeyDown}
    >
      <div className="me">
        <b>{user.name.trim() || user.email}</b>
        <span>{user.email}</span>
      </div>
      <div className="msep" />
      <Link className="mi" role="menuitem" to={paths.conta} onClick={onClose}>
        <Icon name="file" />
        Conta e faturas
        {invoiceOpen && <span className="rdot" role="img" aria-label="Fatura em aberto" />}
      </Link>
      <Link className="mi" role="menuitem" to={paths.perfil} onClick={onClose}>
        <Icon name="user" />
        Perfil
      </Link>
      <Link className="mi" role="menuitem" to={paths.notificacoes} onClick={onClose}>
        <Icon name="alert" />
        Notificações
      </Link>
      <Link className="mi" role="menuitem" to={paths.time} onClick={onClose}>
        <Icon name="users" />
        Time e marca
      </Link>
      <div className="mlabel">Tema</div>
      <div className="theme">
        <Segmented label="Tema" value={theme} options={THEME_OPTIONS} onChange={chooseTheme} />
      </div>
      <div className="msep" />
      <Link className="mi" role="menuitem" to={paths.ajuda} onClick={onClose}>
        <Icon name="smile" />
        Ajuda e suporte
      </Link>
      {externalLinks.docs && (
        <a
          className="mi"
          role="menuitem"
          href={externalLinks.docs}
          target="_blank"
          rel="noreferrer"
          onClick={onClose}
        >
          <Icon name="book" />
          Documentação
          <span className="why">
            <Icon name="ext" label="Abre em outra aba" />
          </span>
        </a>
      )}
      {externalLinks.status && (
        <a
          className="mi"
          role="menuitem"
          href={externalLinks.status}
          target="_blank"
          rel="noreferrer"
          onClick={onClose}
        >
          <Icon name="wifi" />
          Status do serviço
          <span className="why">
            <Icon name="ext" label="Abre em outra aba" />
          </span>
        </a>
      )}
      <div className="msep" />
      <button type="button" className="mi" role="menuitem" onClick={onSignOut}>
        <Icon name="arrow" />
        Sair
      </button>
    </div>
  );
}
