// Ícones: um conjunto só, Lucide (DESIGN.md, D-111).
// As chaves são os nomes usados nos quadros de design (`#i-<nome>`); o valor é o ícone do Lucide.
// Tamanho, traço e cor vêm de `svg.ic` em components.css.
import {
  ArrowRight,
  Book,
  Bot,
  Calendar,
  ChartNoAxesColumn,
  Check,
  CheckCheck,
  ChevronDown,
  CircleAlert,
  Clock,
  Copy,
  Ellipsis,
  ExternalLink,
  Eye,
  File,
  House,
  type IconNode,
  Image,
  Inbox,
  KeyRound,
  Link,
  List,
  Lock,
  MapPin,
  Mic,
  Monitor,
  Pause,
  Pencil,
  Play,
  Plug,
  Plus,
  RotateCw,
  Route,
  Send,
  Smartphone,
  Smile,
  Sparkle,
  Sticker,
  StretchHorizontal,
  Tag,
  Trash2,
  Type,
  Upload,
  User,
  Users,
  Video,
  Webhook,
  Wifi,
  X,
} from 'lucide';

export const icons = {
  alert: CircleAlert,
  arrow: ArrowRight,
  book: Book,
  bot: Bot,
  btns: StretchHorizontal,
  cal: Calendar,
  check: Check,
  chev: ChevronDown,
  clock: Clock,
  copy: Copy,
  dcheck: CheckCheck,
  edit: Pencil,
  ext: ExternalLink,
  eye: Eye,
  file: File,
  home: House,
  hook: Webhook,
  image: Image,
  inbox: Inbox,
  key: KeyRound,
  link: Link,
  list: List,
  lock: Lock,
  mic: Mic,
  monitor: Monitor,
  more: Ellipsis,
  pause: Pause,
  phone: Smartphone,
  pin: MapPin,
  play: Play,
  plug: Plug,
  plus: Plus,
  poll: ChartNoAxesColumn,
  refresh: RotateCw,
  route: Route,
  send: Send,
  smile: Smile,
  spark: Sparkle,
  sticker: Sticker,
  tag: Tag,
  text: Type,
  trash: Trash2,
  upload: Upload,
  user: User,
  users: Users,
  video: Video,
  wifi: Wifi,
  x: X,
} as const satisfies Record<string, IconNode>;

export type IconName = keyof typeof icons;

export const iconNames = Object.keys(icons) as IconName[];

const VIEW_BOX = '0 0 24 24';

export function isIconName(name: string): name is IconName {
  return Object.hasOwn(icons, name);
}

/** Id do símbolo no sprite: `<svg class="ic"><use href="#i-check"/></svg>`. */
export function iconSymbolId(name: IconName): string {
  return `i-${name}`;
}

function escapeAttr(value: string | number): string {
  return String(value).replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;');
}

function shapes(name: IconName): string {
  const node: IconNode = icons[name];
  return node
    .map(([tag, attrs]) => {
      const pairs = Object.entries(attrs)
        .filter((pair): pair is [string, string | number] => pair[1] !== undefined)
        .map(([key, value]) => ` ${key}="${escapeAttr(value)}"`)
        .join('');
      return `<${tag}${pairs}/>`;
    })
    .join('');
}

export function iconSymbol(name: IconName): string {
  return `<symbol id="${iconSymbolId(name)}" viewBox="${VIEW_BOX}">${shapes(name)}</symbol>`;
}

/** Os `<symbol>` dos ícones pedidos (todos, se nada for passado), para montar um sprite. */
export function iconSymbols(names: readonly IconName[] = iconNames): string {
  return names.map(iconSymbol).join('');
}

/** Sprite invisível para colocar uma vez no começo do <body>. */
export function iconSprite(names: readonly IconName[] = iconNames): string {
  return `<svg width="0" height="0" style="position:absolute" aria-hidden="true"><defs>${iconSymbols(names)}</defs></svg>`;
}

/** Ícone avulso, sem depender do sprite. Decorativo por padrão; passe `label` quando ele fala sozinho. */
export function iconSvg(name: IconName, options: { label?: string } = {}): string {
  const a11y =
    options.label === undefined
      ? 'aria-hidden="true"'
      : `role="img" aria-label="${escapeAttr(options.label)}"`;
  return `<svg class="ic" viewBox="${VIEW_BOX}" ${a11y}>${shapes(name)}</svg>`;
}
