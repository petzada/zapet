import { type IconName, iconSymbolId } from '@zapet/ui';

/** Ícones que a landing usa. O sprite do root.tsx só carrega estes. */
export const SITE_ICONS = [
  'alert',
  'check',
  'chev',
  'clock',
  'copy',
  'plus',
  'spark',
] as const satisfies readonly IconName[];

export type SiteIcon = (typeof SITE_ICONS)[number];

/** Ícone decorativo do sprite. Tamanho, traço e cor vêm de `svg.ic` (components.css). */
export function Icon({ name }: { name: SiteIcon }) {
  return (
    <svg className="ic" aria-hidden="true" focusable="false">
      <use href={`#${iconSymbolId(name)}`} />
    </svg>
  );
}
