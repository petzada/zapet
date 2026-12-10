// Ícone do conjunto do @zapet/ui (Lucide). Tamanho, traço e cor vêm de `svg.ic` (components.css).
import { type IconName, icons } from '@zapet/ui';
import { createElement } from 'react';

export interface IconProps {
  readonly name: IconName;
  /** Só quando o ícone fala sozinho; sem isso ele é decorativo. */
  readonly label?: string;
}

export function Icon({ name, label }: IconProps) {
  const shapes = icons[name].map(([tag, attrs], index) =>
    createElement(tag, { ...attrs, key: index }),
  );
  return label === undefined ? (
    <svg className="ic" viewBox="0 0 24 24" aria-hidden="true">
      {shapes}
    </svg>
  ) : (
    <svg className="ic" viewBox="0 0 24 24" role="img" aria-label={label}>
      {shapes}
    </svg>
  );
}
