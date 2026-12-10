// O molde único dos e-mails (DESIGN.md, "E-mails"; quadros de `design/telas/emails.html`):
// marca, título que é a notícia, um parágrafo, um botão, o link em texto e o rodapé com o motivo.
//
// Cada e-mail é uma lista de blocos. O mesmo conteúdo vira HTML (tabelas e estilo inline, que é o
// que Gmail, Outlook e Apple Mail entendem) e texto puro, com os links inteiros.
//
// - Cores e medidas vêm de `tokens.ts` (espelho conferido de `@zapet/ui/tokens.css`).
// - Modo escuro: `prefers-color-scheme` troca para os tokens do tema escuro; o botão segue legível.
// - Celular (até 600 px): menos respiro, título menor e o botão ocupa a largura (quadro 07).
// - Imagens bloqueadas: o mascote tem `alt` e nada depende dele.

import { isSafeUrl } from './config.js';
import { escapeHtml } from './format.js';
import { dark, fixed, light } from './tokens.js';

/** Trecho de texto: comum, negrito, link (`strong`: em negrito) ou sem quebra de linha (telefone). */
export type Inline =
  | string
  | { readonly b: string }
  | { readonly a: string; readonly href: string; readonly strong?: boolean }
  | { readonly nowrap: string };

export type Block =
  /** Faixa pequena em caixa alta acima do título ("Cobrança · dia 2"). `danger` no vermelho. */
  | { readonly type: 'step'; readonly text: string; readonly tone?: 'neutral' | 'danger' }
  | { readonly type: 'mascot'; readonly alt: string }
  | { readonly type: 'title'; readonly text: string }
  | { readonly type: 'paragraph'; readonly parts: readonly Inline[]; readonly muted?: boolean }
  /** Parágrafo com barra lateral: o que parou. */
  | { readonly type: 'alert'; readonly parts: readonly Inline[]; readonly tone?: 'danger' | 'warn' }
  /** Tabela rótulo → valor. `total` destaca a última linha. */
  | {
      readonly type: 'table';
      readonly rows: readonly (readonly [string, string])[];
      readonly total?: boolean;
    }
  | { readonly type: 'steps'; readonly items: readonly string[] }
  /** Lista de itens com detalhe em mono (números que caíram). */
  | {
      readonly type: 'items';
      readonly rows: readonly { readonly title: string; readonly detail: string }[];
    }
  | {
      readonly type: 'button';
      readonly label: string;
      readonly href: string;
      readonly variant?: 'primary' | 'secondary';
    }
  /** "Se o botão não abrir, copie este endereço". */
  | { readonly type: 'fallback'; readonly href: string }
  | { readonly type: 'footer'; readonly lines: readonly (readonly Inline[])[] };

export interface EmailContent {
  readonly subject: string;
  /** Texto de pré-visualização da caixa de entrada (a linha cinza abaixo do assunto). */
  readonly preheader: string;
  readonly blocks: readonly Block[];
}

export interface RenderedEmail {
  readonly subject: string;
  readonly preheader: string;
  readonly html: string;
  readonly text: string;
}

/** Medidas próprias do quadro `emails.html` que não têm token (texto de e-mail é maior). */
const board = {
  wordmark: '20px',
  body: '15px',
  bodyLeading: '24px',
  smallLeading: '20px',
  footer: '12px',
  footerLeading: '18px',
  stepSize: '11px',
  stepTracking: '0.06em',
  mono: '11px',
  itemMono: '12px',
  totalSize: '16px',
  alertBar: '3px',
  stepGap: '6px',
  mascot: 96,
  width: 600,
  narrowTitle: '21px',
  narrowTitleLeading: '27px',
} as const;

const c = light;
const f = fixed;

// ------------------------------------------------------------------------------------------------
// Texto puro
// ------------------------------------------------------------------------------------------------

function inlineText(parts: readonly Inline[]): string {
  return parts
    .map((p) => {
      if (typeof p === 'string') return p;
      if ('b' in p) return p.b;
      if ('nowrap' in p) return p.nowrap;
      return `${p.a} (${p.href})`;
    })
    .join('');
}

export function renderText(content: EmailContent): string {
  const out: string[] = ['Zapet'];
  const buttons = new Set<string>();
  let previous: Block['type'] | null = null;
  for (const block of content.blocks) {
    switch (block.type) {
      case 'step':
        out.push('', block.text.toUpperCase());
        break;
      case 'mascot':
        break;
      case 'title':
        // Logo abaixo da faixa ("COBRANÇA · DIA 2"), sem linha em branco no meio.
        if (previous === 'step') out.push(block.text);
        else out.push('', block.text);
        break;
      case 'paragraph':
      case 'alert':
        out.push('', inlineText(block.parts));
        break;
      case 'table':
        out.push('', ...block.rows.map(([label, value]) => `${label}: ${value}`));
        break;
      case 'steps':
        out.push('', ...block.items.map((item, i) => `${i + 1}. ${item}`));
        break;
      case 'items':
        out.push('', ...block.rows.map((row) => `- ${row.title} (${row.detail})`));
        break;
      case 'button':
        buttons.add(block.href);
        out.push('', `${block.label}: ${block.href}`);
        break;
      case 'fallback':
        if (!buttons.has(block.href)) out.push('', block.href);
        break;
      case 'footer':
        out.push('', '--', ...block.lines.map(inlineText));
        break;
    }
    if (block.type !== 'mascot') previous = block.type;
  }
  return `${out
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()}\n`;
}

// ------------------------------------------------------------------------------------------------
// HTML
// ------------------------------------------------------------------------------------------------

/**
 * Link e imagem só em `https` (ou `http://localhost` no desenvolvimento): uma URL vinda de dado
 * (`javascript:`, `data:`) nunca vira link clicável. Lança `RangeError` sem a URL (pode ter token).
 */
export function safeHref(href: string): string {
  if (!isSafeUrl(href)) throw new RangeError('link do e-mail precisa ser https');
  return escapeHtml(href);
}

function inlineHtml(parts: readonly Inline[], linkColor: string): string {
  return parts
    .map((p) => {
      if (typeof p === 'string') return escapeHtml(p);
      if ('b' in p) return `<b>${escapeHtml(p.b)}</b>`;
      if ('nowrap' in p) return `<span style="white-space:nowrap">${escapeHtml(p.nowrap)}</span>`;
      const weight = p.strong ? `font-weight:${f['weight-bold']};` : '';
      return `<a href="${safeHref(p.href)}" style="color:${linkColor};${weight}text-decoration:underline" class="zp-link">${escapeHtml(p.a)}</a>`;
    })
    .join('');
}

// Aspas simples: a pilha de fontes vai dentro de `style="…"`.
const inlineFont = (stack: string): string => stack.replaceAll('"', "'");
const font = `font-family:${inlineFont(f['font-sans'])}`;
const mono = `font-family:${inlineFont(f['font-mono'])}`;

function row(inner: string, top: string = f['space-4']): string {
  return `<tr><td style="padding-top:${top}">${inner}</td></tr>`;
}

function button(block: Extract<Block, { type: 'button' }>): string {
  const primary = (block.variant ?? 'primary') === 'primary';
  const bg = primary ? c['color-primary'] : c['color-fill-1'];
  const fg = primary ? c['color-on-primary'] : c['color-text'];
  const ring = primary ? '' : `border:1px solid ${c['color-border']};`;
  // O contorno do secundário é por dentro no quadro (`inset`): a borda de 1 px sai do padding.
  const padY = primary ? 14 : 13;
  const cls = primary ? 'zp-btn-pri' : 'zp-btn-sec';
  // Botão "à prova de bala": célula com fundo + link com padding. 14 + 20 + 14 = 48 px (control-lg).
  return `<table role="presentation" border="0" cellpadding="0" cellspacing="0" class="zp-btn-wrap"><tr><td align="center" bgcolor="${bg}" class="${cls}" style="border-radius:${f['radius-full']};background:${bg};${ring}"><a href="${safeHref(block.href)}" class="${cls}-a" style="display:inline-block;padding:${padY}px ${f['space-6']};${font};font-size:${f['text-body']};line-height:${f['leading-body']};font-weight:${f['weight-bold']};color:${fg};text-decoration:none;border-radius:${f['radius-full']};white-space:nowrap">${escapeHtml(block.label)}</a></td></tr></table>`;
}

function blockHtml(block: Block, previous: Block['type'] | null): string {
  switch (block.type) {
    case 'step': {
      const color = block.tone === 'danger' ? c['color-danger-text'] : c['color-text-muted'];
      const cls = block.tone === 'danger' ? 'zp-danger-text' : 'zp-muted';
      return row(
        `<div class="${cls}" style="${font};font-size:${board.stepSize};line-height:16px;font-weight:${f['weight-heavy']};text-transform:uppercase;letter-spacing:${board.stepTracking};color:${color}">${escapeHtml(block.text)}</div>`,
      );
    }
    case 'mascot':
      return '';
    case 'title':
      return row(
        `<h1 class="zp-text zp-h1" style="margin:0;${font};font-size:${f['text-title']};line-height:${f['leading-title']};font-weight:${f['weight-heavy']};letter-spacing:${f['tracking-tight']};color:${c['color-text']}">${escapeHtml(block.text)}</h1>`,
        // A faixa cola no título (8 px); sem faixa, o respiro é o do molde (16 px).
        previous === 'step' ? f['space-2'] : f['space-4'],
      );
    case 'paragraph': {
      const color = block.muted ? c['color-text-muted'] : c['color-text'];
      const size = block.muted ? f['text-small'] : board.body;
      const leading = block.muted ? board.smallLeading : board.bodyLeading;
      return row(
        `<p class="${block.muted ? 'zp-muted' : 'zp-text'}" style="margin:0;${font};font-size:${size};line-height:${leading};color:${color}">${inlineHtml(block.parts, color)}</p>`,
      );
    }
    case 'alert': {
      const bar = block.tone === 'warn' ? c['color-warn'] : c['color-danger'];
      return row(
        `<table role="presentation" width="100%" border="0" cellpadding="0" cellspacing="0"><tr><td class="zp-text" style="border-left:${board.alertBar} solid ${bar};padding:${f['space-1']} 0 ${f['space-1']} ${f['space-3']};${font};font-size:${board.body};line-height:${board.bodyLeading};color:${c['color-text']}">${inlineHtml(block.parts, c['color-text'])}</td></tr></table>`,
      );
    }
    case 'table': {
      const last = block.rows.length - 1;
      const rows = block.rows
        .map(([label, value], i) => {
          const border = i === last ? '' : `border-bottom:1px solid ${c['color-divider']};`;
          const size = block.total && i === last ? board.totalSize : f['text-small'];
          return `<tr><td class="zp-muted zp-div" style="${border}padding:${f['space-2']} ${f['space-4']} ${f['space-2']} 0;${font};font-size:${f['text-small']};line-height:${f['leading-small']};color:${c['color-text-muted']};white-space:nowrap;vertical-align:top">${escapeHtml(label)}</td><td class="zp-text zp-div" align="right" style="${border}padding:${f['space-2']} 0;${font};font-size:${size};line-height:${f['leading-small']};font-weight:${f['weight-bold']};color:${c['color-text']};text-align:right;vertical-align:top;word-break:break-word;font-variant-numeric:tabular-nums">${escapeHtml(value)}</td></tr>`;
        })
        .join('');
      return row(
        `<table role="presentation" width="100%" border="0" cellpadding="0" cellspacing="0" bgcolor="${c['color-fill-1']}" class="zp-fill" style="background:${c['color-fill-1']};border-radius:${f['radius-md']}"><tr><td style="padding:${f['space-2']} ${f['space-4']}"><table role="presentation" width="100%" border="0" cellpadding="0" cellspacing="0">${rows}</table></td></tr></table>`,
      );
    }
    case 'steps': {
      const items = block.items
        .map(
          (item, i) =>
            `<li style="margin:0 0 ${i === block.items.length - 1 ? '0' : board.stepGap};${font};font-size:${board.body};line-height:22px;color:${c['color-text']}" class="zp-text">${escapeHtml(item)}</li>`,
        )
        .join('');
      return row(`<ol style="margin:0;padding-left:${f['space-5']}">${items}</ol>`);
    }
    case 'items': {
      const last = block.rows.length - 1;
      const rows = block.rows
        .map((r, i) => {
          const border = i === last ? '' : `border-bottom:1px solid ${c['color-divider']};`;
          return `<tr><td class="zp-text zp-div" style="${border}padding:${f['space-2']} ${f['space-3']} ${f['space-2']} 0;${font};font-size:${f['text-small']};line-height:${f['leading-small']};font-weight:${f['weight-bold']};color:${c['color-text']};vertical-align:top">${escapeHtml(r.title)}</td><td class="zp-muted zp-div" align="right" style="${border}padding:${f['space-2']} 0;${mono};font-size:${board.itemMono};line-height:${f['leading-small']};color:${c['color-text-muted']};white-space:nowrap;text-align:right;vertical-align:top">${escapeHtml(r.detail)}</td></tr>`;
        })
        .join('');
      return row(
        `<table role="presentation" width="100%" border="0" cellpadding="0" cellspacing="0">${rows}</table>`,
      );
    }
    case 'button':
      return row(button(block));
    case 'fallback':
      return row(
        `<div class="zp-muted" style="${font};font-size:${f['text-caption']};line-height:${board.footerLeading};color:${c['color-text-muted']}">Se o botão não abrir, copie este endereço:<br><a href="${safeHref(block.href)}" class="zp-text" style="${mono};font-size:${board.mono};color:${c['color-text']};text-decoration:underline;word-break:break-all">${escapeHtml(block.href)}</a></div>`,
      );
    case 'footer': {
      const lines = block.lines
        .map(
          (line, i) =>
            `<div${i === 0 ? '' : ` style="margin-top:${f['space-1']}"`}>${inlineHtml(line, c['color-text-muted'])}</div>`,
        )
        .join('');
      return row(
        `<div class="zp-muted zp-div" style="border-top:1px solid ${c['color-divider']};padding-top:${f['space-4']};${font};font-size:${board.footer};line-height:${board.footerLeading};color:${c['color-text-muted']}">${lines}</div>`,
      );
    }
  }
}

function darkCss(): string {
  const d = dark;
  return `@media (prefers-color-scheme: dark){
.zp-bg{background:${d['color-bg']}!important}
.zp-card{background:${d['color-surface']}!important;box-shadow:${d.shadow}!important}
.zp-text{color:${d['color-text']}!important}
.zp-muted,.zp-muted a{color:${d['color-text-muted']}!important}
.zp-danger-text{color:${d['color-danger-text']}!important}
.zp-fill{background:${d['color-fill-1']}!important}
.zp-div{border-color:${d['color-divider']}!important}
.zp-btn-pri{background:${d['color-primary']}!important}
.zp-btn-pri-a{color:${d['color-on-primary']}!important}
.zp-btn-sec{background:${d['color-fill-1']}!important;border-color:${d['color-border']}!important}
.zp-btn-sec-a{color:${d['color-text']}!important}
}`;
}

function narrowCss(): string {
  return `@media only screen and (max-width:${board.width}px){
.zp-outer{padding:${f['space-3']} 0!important}
.zp-pad{padding:${f['space-6']} ${f['space-5']} ${f['space-5']}!important}
.zp-h1{font-size:${board.narrowTitle}!important;line-height:${board.narrowTitleLeading}!important}
.zp-btn-wrap{width:100%!important}
.zp-btn-pri-a,.zp-btn-sec-a{display:block!important}
}`;
}

export function renderHtml(content: EmailContent, options: { mascotUrl?: string } = {}): string {
  const mascotBlock = content.blocks.find((b) => b.type === 'mascot');
  const mascot =
    mascotBlock && options.mascotUrl
      ? row(
          `<img src="${safeHref(options.mascotUrl)}" width="${board.mascot}" height="${board.mascot}" alt="${escapeHtml(mascotBlock.alt)}" style="display:block;width:${board.mascot}px;height:auto;border:0;${font};font-size:${f['text-caption']};color:${c['color-text-muted']}">`,
        )
      : '';
  const shown = content.blocks.filter((b) => b.type !== 'mascot');
  const body = shown.map((b, i) => blockHtml(b, shown[i - 1]?.type ?? null)).join('');
  const preheader = `<div style="display:none;max-height:0;overflow:hidden;opacity:0;mso-hide:all">${escapeHtml(content.preheader)}${'&#847;&zwnj;&nbsp;'.repeat(30)}</div>`;
  return `<!DOCTYPE html>
<html lang="pt-BR">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light dark">
<meta name="supported-color-schemes" content="light dark">
<meta name="x-apple-disable-message-reformatting">
<title>${escapeHtml(content.subject)}</title>
<style>
:root{color-scheme:light dark;supported-color-schemes:light dark}
body{margin:0;padding:0;-webkit-text-size-adjust:100%}
${darkCss()}
${narrowCss()}
</style>
</head>
<body class="zp-bg" style="margin:0;padding:0;background:${c['color-bg']}">
${preheader}
<table role="presentation" width="100%" border="0" cellpadding="0" cellspacing="0" bgcolor="${c['color-bg']}" class="zp-bg" style="background:${c['color-bg']}"><tr><td align="center" class="zp-outer" style="padding:${f['space-6']} ${f['space-3']}">
<table role="presentation" width="${board.width}" border="0" cellpadding="0" cellspacing="0" bgcolor="${c['color-surface']}" class="zp-card" style="width:100%;max-width:${board.width}px;background:${c['color-surface']};border-radius:${f['radius-lg']};box-shadow:${c.shadow}"><tr><td class="zp-pad" style="padding:${f['space-8']} ${f['space-8']} ${f['space-6']}">
<table role="presentation" width="100%" border="0" cellpadding="0" cellspacing="0">
<tr><td class="zp-text" style="${font};font-size:${board.wordmark};line-height:24px;font-weight:${f['weight-heavy']};letter-spacing:${f['tracking-tight']};color:${c['color-text']}">zapet</td></tr>
${mascot}${body}
</table>
</td></tr></table>
</td></tr></table>
</body>
</html>
`;
}

export function render(content: EmailContent, options: { mascotUrl?: string } = {}): RenderedEmail {
  return {
    subject: content.subject,
    preheader: content.preheader,
    html: renderHtml(content, options),
    text: renderText(content),
  };
}
