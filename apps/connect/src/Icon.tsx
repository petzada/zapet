// Ícone do conjunto do @zapet/ui (Lucide). Tamanho, traço e cor vêm de `svg.ic` (components.css).
import { type IconName, icons } from '@zapet/ui';
import { createElement } from 'react';

export function Icon({ name }: { readonly name: IconName }) {
  const shapes = icons[name].map(([tag, attrs], index) =>
    createElement(tag, { ...attrs, key: index }),
  );
  return (
    <svg className="ic" viewBox="0 0 24 24" aria-hidden="true">
      {shapes}
    </svg>
  );
}
