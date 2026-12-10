// O desenho do site (design/telas/site.html) mostra o celular como um quadro `.sph` de 375 px,
// e as regras do celular em `@zapet/ui/shell.css` são escritas como `.sph .peça { … }`.
// No site de verdade o celular é uma largura de tela, não um quadro. Este plugin reescreve,
// no build, cada regra `.sph …` como `@media (max-width) { .site … }`, no mesmo lugar do
// arquivo (a ordem das regras continua a do desenho). Assim o celular usa exatamente os
// valores do kit, sem copiar nenhum para o app.
import type { Plugin } from 'vite';

/** Até esta largura vale o desenho do celular (quadros 05 e 07). O site.css usa o mesmo corte. */
export const MOBILE_MAX_WIDTH = 1023;
export const MOBILE_QUERY = `(max-width: ${MOBILE_MAX_WIDTH}px)`;

const PHONE = /\.sph\b/;
// Do quadro do celular (`.sph` sozinho) só o texto vale para a página: largura, raio,
// sombra e fundo são a moldura do aparelho na prancha.
const FRAME_KEEPS = new Set(['font-size', 'line-height']);

function toSiteSelector(selector: string): string {
  return selector
    .trim()
    .replace(/\.sph\.site\b/g, '.site')
    .replace(/\.sph\b/g, '.site');
}

function frameDeclarations(body: string): string {
  return body
    .split(';')
    .map((declaration) => declaration.trim())
    .filter((declaration) => FRAME_KEEPS.has(declaration.split(':')[0]?.trim() ?? ''))
    .join('; ');
}

function rewriteRule(prelude: string, block: string): string {
  const selectors = prelude.split(',').map((selector) => selector.trim());
  const phone = selectors.filter((selector) => PHONE.test(selector));
  if (phone.length === 0) return `${prelude}${block}`;

  const body = block.slice(1, -1).trim();
  const out: string[] = [];
  const desktop = selectors.filter((selector) => !PHONE.test(selector));
  if (desktop.length > 0) out.push(`${desktop.join(', ')} { ${body} }`);

  const site = phone.map(toSiteSelector);
  const frame = site.filter((selector) => selector === '.site');
  const pieces = site.filter((selector) => selector !== '.site');
  const inner: string[] = [];
  const kept = frameDeclarations(body);
  if (frame.length > 0 && kept !== '') inner.push(`.site { ${kept} }`);
  if (pieces.length > 0) inner.push(`${pieces.join(', ')} { ${body} }`);
  if (inner.length > 0) out.push(`@media ${MOBILE_QUERY} { ${inner.join(' ')} }`);
  return out.join(' ');
}

export function responsiveShell(css: string): string {
  let out = '';
  let i = 0;
  while (i < css.length) {
    const space = css.slice(i).match(/^\s+/)?.[0];
    if (space !== undefined) {
      out += space;
      i += space.length;
      continue;
    }
    if (css.startsWith('/*', i)) {
      const end = css.indexOf('*/', i);
      const stop = end === -1 ? css.length : end + 2;
      out += css.slice(i, stop);
      i = stop;
      continue;
    }
    const open = css.indexOf('{', i);
    if (open === -1) {
      out += css.slice(i);
      break;
    }
    let depth = 1;
    let close = open + 1;
    while (close < css.length && depth > 0) {
      const char = css[close];
      if (char === '{') depth += 1;
      else if (char === '}') depth -= 1;
      close += 1;
    }
    const prelude = css.slice(i, open);
    const block = css.slice(open, close);
    // Regras com @ (keyframes, media) passam como estão.
    out += prelude.startsWith('@') ? `${prelude}${block}` : rewriteRule(prelude, block);
    i = close;
  }
  return out;
}

const SHELL_CSS = /[\\/]ui[\\/]css[\\/]shell\.css(\?.*)?$/;

export function responsiveShellPlugin(): Plugin {
  return {
    name: 'zapet:responsive-shell',
    enforce: 'pre',
    transform(code, id) {
      if (!SHELL_CSS.test(id)) return null;
      return { code: responsiveShell(code), map: null };
    },
  };
}
