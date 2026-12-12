// A fonte única da doc (D-51): toda página é Markdown com título e descrição. As telas
// do Fumadocs, o `llms.txt` e o `llms-full.txt` leem esta mesma lista.
//
// - Guias: arquivos `.md` em `content/`, com `{{marcadores}}` no lugar de endereços.
// - Erros: gerados do catálogo de `@zapet/contracts` (um por `code`).
import { ERROR_CODES } from '@zapet/contracts';
import { frontmatter } from 'fumadocs-core/content/md/frontmatter';
import { SITE, type SiteUrls } from '../config.ts';
import {
  ERRORS_INDEX_DESCRIPTION,
  ERRORS_INDEX_TITLE,
  errorPageDescription,
  errorPageMarkdown,
  errorPageTitle,
  errorsIndexMarkdown,
} from './errors.ts';
import { errorPagePath, errorsIndexPath, REFERENCE_PATH } from './paths.ts';
import { PRICING_PLACEHOLDERS } from './pricing.ts';

export interface DocPage {
  /** Caminho virtual do arquivo, ex.: `errors/not_found.md`. */
  readonly file: string;
  readonly title: string;
  readonly description: string;
  /** Corpo em Markdown, sem o título. */
  readonly markdown: string;
}

/**
 * Troca os `{{marcadores}}` de um guia pelos endereços da configuração e pelos números de plano
 * de `@zapet/pricing` (franquia, tolerância, retenção), para nenhum guia ter preço ou limite solto.
 */
export function fillPlaceholders(text: string, site: SiteUrls = SITE): string {
  const values: Record<string, string> = {
    site: site.site,
    docs: site.docs,
    api: site.api,
    app: site.app,
    errors: errorsIndexPath(),
    reference: REFERENCE_PATH,
    ...PRICING_PLACEHOLDERS,
  };
  return text.replace(/\{\{(\w+)\}\}/g, (_match, name: string) => {
    const value = values[name];
    if (value === undefined) throw new Error(`Marcador desconhecido na doc: {{${name}}}`);
    return value;
  });
}

/** Lê um guia `.md` com frontmatter (`title` e `description` obrigatórios). */
export function parseGuide(file: string, raw: string, site: SiteUrls = SITE): DocPage {
  const { data, content } = frontmatter(raw.replace(/\r\n/g, '\n'));
  const meta = (data ?? {}) as { title?: unknown; description?: unknown };
  if (typeof meta.title !== 'string' || typeof meta.description !== 'string') {
    throw new Error(`O guia ${file} precisa de title e description no frontmatter.`);
  }
  return {
    file,
    title: meta.title,
    description: fillPlaceholders(meta.description, site),
    markdown: fillPlaceholders(content.trim(), site),
  };
}

const GUIDE_FILES = import.meta.glob<string>('../../content/**/*.md', {
  query: '?raw',
  import: 'default',
  eager: true,
});

/** `/errors/not_found` vira `errors/not_found.md`. */
const fileOf = (path: string) => `${path.replace(/^\//, '')}.md`;

export function guidePages(site: SiteUrls = SITE): DocPage[] {
  return Object.entries(GUIDE_FILES)
    .map(([path, raw]) => parseGuide(path.replace(/^.*\/content\//, ''), raw, site))
    .sort((a, b) => a.file.localeCompare(b.file));
}

export function errorPages(): DocPage[] {
  return [
    {
      file: `${errorsIndexPath().slice(1)}/index.md`,
      title: ERRORS_INDEX_TITLE,
      description: ERRORS_INDEX_DESCRIPTION,
      markdown: errorsIndexMarkdown(),
    },
    ...ERROR_CODES.map((code) => ({
      file: fileOf(errorPagePath(code)),
      title: errorPageTitle(code),
      description: errorPageDescription(code),
      markdown: errorPageMarkdown(code),
    })),
  ];
}

export function allPages(site: SiteUrls = SITE): DocPage[] {
  return [...guidePages(site), ...errorPages()];
}
