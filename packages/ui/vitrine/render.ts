// Vitrine: os quadros de design/guide-components.html renderizados com as peças deste pacote.
// O desenho é a fonte. Aqui só trocamos o que o pacote entrega:
//   1. as folhas de estilo passam a ser as de `css/`;
//   2. os ícones desenhados à mão viram os do Lucide (mesmos ids `#i-…`);
//   3. o mascote sai em WebP;
//   4. o tema é aplicado antes da primeira pintura e o botão do guia salva a escolha.
// Qualquer coisa que o guia use e o pacote não tenha derruba o build, em vez de sair errada.
import { iconSymbol, isIconName } from '../src/icons.ts';
import { isMascotPose, mascotFile } from '../src/mascot.ts';
import { THEME_ATTRIBUTE, THEME_STORAGE_KEY, themeInitScript } from '../src/theme.ts';

const STYLESHEETS = ['tokens.css', 'components.css'] as const;

const GUIDE_TOGGLE =
  " onclick=\"document.documentElement.dataset.theme = document.documentElement.dataset.theme === 'dark' ? '' : 'dark'\"";

// `?theme=dark` ou `?theme=light` força o tema, como nas pranchas de design (shell.js).
const queryThemeScript = `(function(){var t=new URLSearchParams(location.search).get('theme');if(t==='dark'||t==='light')document.documentElement.setAttribute(${JSON.stringify(THEME_ATTRIBUTE)},t)})()`;

const toggleScript = `document.querySelector('[data-theme-toggle]').addEventListener('click',function(){var r=document.documentElement;var t=r.getAttribute(${JSON.stringify(THEME_ATTRIBUTE)})==='dark'?'light':'dark';r.setAttribute(${JSON.stringify(THEME_ATTRIBUTE)},t);try{localStorage.setItem(${JSON.stringify(THEME_STORAGE_KEY)},t)}catch(e){}})`;

function replaceOnce(html: string, search: string, replacement: string): string {
  const first = html.indexOf(search);
  if (first === -1 || html.indexOf(search, first + 1) !== -1) {
    throw new Error(`O guia mudou: esperava exatamente uma ocorrência de ${search}`);
  }
  return html.replace(search, () => replacement);
}

function useLucide(html: string): string {
  const defined = new Set<string>();
  const out = html.replace(
    /<symbol id="i-([a-z0-9-]+)"[^>]*>[\s\S]*?<\/symbol>/g,
    (_symbol, name: string) => {
      if (!isIconName(name)) throw new Error(`Ícone sem par no Lucide: i-${name}`);
      defined.add(name);
      return iconSymbol(name);
    },
  );
  for (const [, name] of out.matchAll(/href="#i-([a-z0-9-]+)"/g)) {
    if (name === undefined || !defined.has(name)) {
      throw new Error(`O guia usa #i-${name}, que não está no sprite`);
    }
  }
  return out;
}

function useWebp(html: string): string {
  return html.replace(/src="mascote\/([a-z]+)\.png"/g, (_src, pose: string) => {
    if (!isMascotPose(pose)) throw new Error(`Pose do mascote desconhecida: ${pose}`);
    return `src="mascote/${mascotFile(pose)}"`;
  });
}

export function renderVitrine(guideHtml: string): string {
  let html = guideHtml.replaceAll('\r\n', '\n');
  for (const sheet of STYLESHEETS) {
    html = replaceOnce(
      html,
      `<link rel="stylesheet" href="${sheet}">`,
      `<link rel="stylesheet" href="css/${sheet}">`,
    );
  }
  html = replaceOnce(
    html,
    '<meta charset="utf-8">',
    `<meta charset="utf-8">\n<!-- Gerado de design/guide-components.html por packages/ui/vitrine. Não edite. -->\n<script>${themeInitScript}</script>\n<script>${queryThemeScript}</script>`,
  );
  html = replaceOnce(html, GUIDE_TOGGLE, ' data-theme-toggle');
  html = replaceOnce(html, '</body>', `<script>${toggleScript}</script>\n</body>`);
  return useWebp(useLucide(html));
}
