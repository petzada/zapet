// Barra lateral (`side()` em design/telas/shell.js): wordmark, seletor de projeto,
// modo Teste/Produção, navegação e o card da conta, que abre o menu do avatar.
import type { RefObject } from 'react';
import { NavLink } from 'react-router';
import { Icon } from './Icon';
import { ProjectSwitcher } from './ProjectSwitcher';
import { externalLinks, navItems, pageTitles, paths } from './paths';
import type { Mode } from './prefs';
import { Segmented, type SegmentedOption } from './Segmented';
import type { Me } from './session';
import { initials, type Workspace } from './workspace';

const MODE_OPTIONS: readonly SegmentedOption<Mode>[] = [
  { value: 'test', label: 'Teste', tone: 'test' },
  { value: 'live', label: 'Produção', tone: 'live' },
];

export interface SidebarProps {
  /** `null` enquanto a conta carrega: a lateral e o seletor de modo já aparecem. */
  readonly account: { readonly me: Me; readonly workspace: Workspace } | null;
  readonly mode: Mode;
  readonly onModeChange: (mode: Mode) => void;
  readonly projectId: string | null;
  readonly onProjectChange: (id: string) => void;
  readonly menuId: string;
  readonly menuOpen: boolean;
  readonly onToggleMenu: () => void;
  readonly whoRef: RefObject<HTMLButtonElement | null>;
}

function alertsLabel(count: number): string {
  return count === 1 ? '1 instância pede atenção' : `${count} instâncias pedem atenção`;
}

export function Sidebar(props: SidebarProps) {
  const { account, mode, menuOpen } = props;
  const alerts = account?.workspace.instanceAlerts ?? 0;

  return (
    <aside className="side">
      <div className="wm">zapet</div>
      <ProjectSwitcher
        projects={account?.workspace.projects ?? null}
        projectId={props.projectId}
        onChange={props.onProjectChange}
      />
      <Segmented label="Modo" value={mode} options={MODE_OPTIONS} onChange={props.onModeChange} />
      <nav aria-label="Principal">
        {navItems.map((item) => (
          <NavLink
            key={item.key}
            to={paths[item.key]}
            end={item.key === 'inicio'}
            className={({ isActive }) => (isActive ? 'nav s' : 'nav')}
          >
            <Icon name={item.icon} />
            {pageTitles[item.key]}
            {item.key === 'instancias' && alerts > 0 && (
              <span className="badge" role="img" aria-label={alertsLabel(alerts)}>
                {alerts}
              </span>
            )}
          </NavLink>
        ))}
        {externalLinks.docs ? (
          <a className="nav" href={externalLinks.docs} target="_blank" rel="noreferrer">
            <Icon name="book" />
            Documentação
            <span className="ext">
              <Icon name="ext" label="Abre em outra aba" />
            </span>
          </a>
        ) : (
          <span className="nav">
            <Icon name="book" />
            Documentação
          </span>
        )}
      </nav>
      {account ? (
        <button
          ref={props.whoRef}
          type="button"
          className={menuOpen ? 'who o' : 'who'}
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          aria-controls={menuOpen ? props.menuId : undefined}
          onClick={props.onToggleMenu}
        >
          <div className={account.workspace.invoiceOpen ? 'avt dot' : 'avt'} aria-hidden="true">
            {initials(account.me.user.name || account.me.user.email)}
          </div>
          <div>
            <b>{account.workspace.orgName}</b>
            <span>{account.workspace.planLabel}</span>
          </div>
        </button>
      ) : (
        <div className="who" aria-busy="true">
          <div className="avt" />
          <div>
            <div className="sk" />
            <div className="sk" />
          </div>
        </div>
      )}
    </aside>
  );
}
