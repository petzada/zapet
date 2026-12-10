// @zapet/ui: tokens e peças do design.
// CSS: `@zapet/ui/tokens.css`, `@zapet/ui/components.css` e `@zapet/ui/shell.css` (nesta ordem).
// Mascote: `@zapet/ui/mascote/<pose>.webp`.
export type { IconName } from './icons.ts';
export {
  iconNames,
  iconSprite,
  iconSvg,
  iconSymbol,
  iconSymbolId,
  iconSymbols,
  icons,
  isIconName,
} from './icons.ts';
export type { MascotPose, MascotPoseInfo } from './mascot.ts';
export { isMascotPose, mascot, mascotFile, mascotPoses } from './mascot.ts';
export type { Theme, ThemeChoice } from './theme.ts';
export {
  applyTheme,
  DEFAULT_THEME_CHOICE,
  getThemeChoice,
  isThemeChoice,
  resolveTheme,
  setThemeChoice,
  THEME_ATTRIBUTE,
  THEME_STORAGE_KEY,
  themeInitScript,
  watchSystemTheme,
} from './theme.ts';
