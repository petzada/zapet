// Seletor de projeto no topo da barra lateral (D-80). Contexto global do painel:
// quem tem um projeto só vê "Meu projeto"; com mais de um, dá para ver todos juntos.
import { useCallback, useId, useRef, useState } from 'react';
import { Icon } from './Icon';
import { useMenu } from './useMenu';
import { ALL_PROJECTS, ALL_PROJECTS_LABEL, type Project } from './workspace';

export interface ProjectSwitcherProps {
  /** `null` enquanto a conta carrega. */
  readonly projects: readonly Project[] | null;
  readonly projectId: string | null;
  readonly onChange: (id: string) => void;
}

export function ProjectSwitcher({ projects, projectId, onChange }: ProjectSwitcherProps) {
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLButtonElement | null>(null);
  const menuId = useId();
  const close = useCallback(() => setOpen(false), []);
  const { menuRef, onKeyDown } = useMenu(open, close, anchor);

  if (!projects) {
    return (
      <div className="projbox">
        <button type="button" className="proj" aria-busy="true" disabled>
          <span className="pl">Projeto</span>
          <b className="sk" />
          <Icon name="chev" />
        </button>
      </div>
    );
  }

  const options: readonly Project[] =
    projects.length > 1 ? [{ id: ALL_PROJECTS, name: ALL_PROJECTS_LABEL }, ...projects] : projects;
  const current = options.find((option) => option.id === projectId) ?? options[0];

  function choose(id: string): void {
    onChange(id);
    close();
    anchor.current?.focus();
  }

  return (
    <div className="projbox">
      <button
        ref={anchor}
        type="button"
        className="proj"
        title="Trocar de projeto"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        onClick={() => setOpen((value) => !value)}
      >
        <span className="pl">Projeto</span>
        <b>{current?.name}</b>
        <Icon name="chev" />
      </button>
      {open && (
        <div
          ref={menuRef}
          id={menuId}
          className="menu"
          role="menu"
          aria-label="Projetos"
          onKeyDown={onKeyDown}
        >
          {options.map((option) => {
            const selected = option.id === current?.id;
            return (
              <button
                key={option.id}
                type="button"
                className="mi"
                role="menuitemradio"
                aria-checked={selected}
                onClick={() => choose(option.id)}
              >
                <span className="t">{option.name}</span>
                {selected && (
                  <span className="cur">
                    <Icon name="check" />
                  </span>
                )}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
