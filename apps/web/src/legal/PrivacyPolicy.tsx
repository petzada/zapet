import type { ReactNode } from 'react';
import { LINKS } from '../site/links.ts';
import {
  type Block,
  type Inline,
  PRIVACY_INTRO,
  PRIVACY_POLICY_DATE_LABEL,
  PRIVACY_POLICY_VERSION,
  PRIVACY_SECTIONS,
} from './privacy.ts';
import './legal.css';

/**
 * Página /privacidade (F1-06). Mesma moldura do site (`.site`, `.snav`, `.sfoot` do @zapet/ui)
 * com o texto em largura de leitura. Os marcadores `[PREENCHER: ...]` aparecem destacados
 * até o fundador preencher.
 */
export function PrivacyPolicy() {
  return (
    <div className="site">
      <header className="snav">
        <a className="wm" href="/" aria-label="Zapet, início">
          zapet
        </a>
        <div className="r">
          <a className="btn sec" href="/">
            Voltar para o início
          </a>
        </div>
      </header>
      <main className="legal">
        <article>
          <header className="legal-head">
            <span className="eyebrow">Documento legal</span>
            <h1>Política de privacidade</h1>
            <p className="legal-ver">
              Versão de {PRIVACY_POLICY_DATE_LABEL} ·{' '}
              <span className="mono">{PRIVACY_POLICY_VERSION}</span>
            </p>
            <Blocks blocks={PRIVACY_INTRO} />
          </header>
          <nav className="legal-toc" aria-label="Seções da política">
            <ol>
              {PRIVACY_SECTIONS.map((section) => (
                <li key={section.id}>
                  <a href={`#${section.id}`}>{section.title}</a>
                </li>
              ))}
            </ol>
          </nav>
          {PRIVACY_SECTIONS.map((section) => (
            <section key={section.id} aria-labelledby={section.id}>
              <h2 id={section.id}>{section.title}</h2>
              <Blocks blocks={section.blocks} />
            </section>
          ))}
        </article>
      </main>
      <footer className="sfoot">
        <span className="wm">zapet</span>
        <span>© 2026 Zapet</span>
        <div className="r">
          {LINKS.terms === undefined ? (
            <span>Termos de uso</span>
          ) : (
            <a href={LINKS.terms}>Termos de uso</a>
          )}
          <a href={LINKS.privacy} aria-current="page">
            Privacidade
          </a>
        </div>
      </footer>
    </div>
  );
}

type Paragraph = string | readonly Inline[];

function isParagraph(block: Block): block is Paragraph {
  return typeof block === 'string' || Array.isArray(block);
}

function plain(value: Paragraph): string {
  return typeof value === 'string'
    ? value
    : value.map((item) => (typeof item === 'string' ? item : item.text)).join('');
}

/**
 * Chaves estáveis a partir do próprio texto (o conteúdo é fixo). Texto repetido ganha um
 * sufixo com a ocorrência.
 */
function keyed<T>(items: readonly T[], text: (item: T) => string): [string, T][] {
  const seen = new Map<string, number>();
  const out: [string, T][] = [];
  for (const item of items) {
    const base = text(item);
    const count = seen.get(base) ?? 0;
    seen.set(base, count + 1);
    out.push([count === 0 ? base : `${base}#${count}`, item]);
  }
  return out;
}

function blockText(block: Block): string {
  if (isParagraph(block)) return plain(block);
  if ('list' in block) return block.list.map(plain).join('|');
  if ('table' in block) return block.table.head.join('|');
  return block.h3;
}

function Blocks({ blocks }: { blocks: readonly Block[] }) {
  return keyed(blocks, blockText).map(([key, block]) => <BlockView key={key} block={block} />);
}

function BlockView({ block }: { block: Block }) {
  if (isParagraph(block)) return <p>{rich(block)}</p>;
  if ('list' in block) {
    return (
      <ul>
        {keyed(block.list, plain).map(([key, item]) => (
          <li key={key}>{rich(item)}</li>
        ))}
      </ul>
    );
  }
  if ('table' in block) {
    return (
      <div className="legal-table">
        <table>
          <thead>
            <tr>
              {block.table.head.map((cell) => (
                <th key={cell} scope="col">
                  {cell}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {keyed(block.table.rows, (row) => row.join('|')).map(([key, row]) => (
              <tr key={key}>
                {keyed(row, (cell) => cell).map(([cellKey, cell]) =>
                  cellKey === row[0] ? (
                    <th key={cellKey} scope="row">
                      {marks(cell)}
                    </th>
                  ) : (
                    <td key={cellKey}>{marks(cell)}</td>
                  ),
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  }
  return <h3>{block.h3}</h3>;
}

/** Texto com links, com os marcadores destacados. */
function rich(value: Paragraph): ReactNode {
  if (typeof value === 'string') return marks(value);
  return keyed(value, (item) => (typeof item === 'string' ? item : item.href)).map(([key, item]) =>
    typeof item === 'string' ? (
      <span key={key}>{marks(item)}</span>
    ) : (
      <a key={key} href={item.href} rel="noopener" target="_blank">
        {item.text}
      </a>
    ),
  );
}

/** Destaca `[PREENCHER: ...]` com `<mark>`, para o marcador não passar despercebido. */
export function marks(text: string): ReactNode {
  const parts = text.split(/(\[PREENCHER: [^\]]+\])/);
  if (parts.length === 1) return text;
  return keyed(parts, (part) => part).map(([key, part]) =>
    part.startsWith('[PREENCHER: ') ? (
      <mark key={key} className="fill">
        {part}
      </mark>
    ) : (
      part
    ),
  );
}
