// Liga a lista de páginas ao Fumadocs: o `loader` monta as URLs e a árvore do menu, e o
// `llms` do próprio Fumadocs gera o `llms.txt` e o `llms-full.txt` das mesmas páginas.
import { ERROR_CODES } from '@zapet/contracts';
import {
  loader,
  type MetaData,
  type PageData,
  type StaticSource,
  type VirtualFile,
} from 'fumadocs-core/source';
import { llms } from 'fumadocs-core/source/llms';
import { SITE, type SiteUrls } from '../config.ts';
import { allPages, type DocPage } from './pages.ts';
import { errorPagePath, errorsIndexPath, OPENAPI_PATH, REFERENCE_PATH } from './paths.ts';

export const DOCS_TITLE = 'Zapet Docs';
export const DOCS_SUMMARY =
  'Zapet é uma API de WhatsApp para quem constrói com IA. Esta documentação ensina a enviar e receber mensagens, montar agentes de IA que atendem o WhatsApp, usar grupos, o histórico e o MCP, e a tratar cada erro da API.';

const REFERENCE_TITLE = 'Referência da API';

interface DocPageData extends PageData {
  title: string;
  description: string;
  markdown: string;
}

interface DocConfig {
  pageData: DocPageData;
  metaData: MetaData;
}

type DocFile = VirtualFile<DocConfig>;

function virtualFiles(pages: readonly DocPage[]): DocFile[] {
  const errorsDir = errorsIndexPath().slice(1);
  const guides = pages
    .filter((page) => !page.file.includes('/') && page.file !== 'index.md')
    .map((page) => page.file.replace(/\.md$/, ''));
  return [
    {
      type: 'meta',
      path: 'meta.json',
      data: {
        title: DOCS_TITLE,
        description: DOCS_SUMMARY,
        pages: ['index', ...guides, errorsDir, `[${REFERENCE_TITLE}](${REFERENCE_PATH})`],
      },
    },
    {
      type: 'meta',
      path: `${errorsDir}/meta.json`,
      data: {
        title: 'Erros',
        defaultOpen: true,
        // Na ordem do catálogo, não em ordem alfabética.
        pages: [
          'index',
          ...ERROR_CODES.map((code) => errorPagePath(code).split('/').pop() ?? code),
        ],
      },
    },
    ...pages.map(
      (page): DocFile => ({
        type: 'page',
        path: page.file,
        data: { title: page.title, description: page.description, markdown: page.markdown },
      }),
    ),
  ];
}

/** Monta a fonte do Fumadocs. Sem argumento, usa o domínio da configuração. */
export function createSource(site: SiteUrls = SITE) {
  const input: StaticSource<DocConfig> = { files: virtualFiles(allPages(site)) };
  return loader(input, { baseUrl: '/' });
}

export const source = createSource();

export type DocsSource = typeof source;
export type SourcePage = DocsSource['$inferPage'];

/** Página pelo caminho da URL, com ou sem barra no fim. */
export function findPage(pathname: string): SourcePage | undefined {
  const clean = pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname;
  return source.getPageByUrl(clean);
}

/** Links internos (`/errors/...`) viram absolutos: o texto é lido fora do site. */
export function absoluteLinks(markdown: string, site: SiteUrls): string {
  return markdown.replace(/\]\((\/[^)\s]*)\)/g, (_match, path: string) => `](${site.docs}${path})`);
}

function agentFiles(site: SiteUrls) {
  return llms(site === SITE ? source : createSource(site), {
    renderUrl: (item) => `${site.docs}${item.url}`,
    renderPage: (page) =>
      [
        `# ${page.data.title}`,
        `URL: ${site.docs}${page.url}`,
        page.data.description,
        absoluteLinks(page.data.markdown, site),
      ].join('\n\n'),
  });
}

/** Conteúdo do `llms.txt`: o índice das páginas e o que mais um agente de IA precisa. */
export function llmsIndex(site: SiteUrls = SITE): string {
  const extras = [
    '## API',
    '',
    `- [OpenAPI 3.1](${site.docs}${OPENAPI_PATH}): o contrato da API em YAML.`,
    `- Endereço da API: ${site.api}`,
    '',
    '## Códigos de erro',
    '',
    `Catálogo fechado do campo \`code\` do problem+json: ${ERROR_CODES.map((code) => `\`${code}\``).join(', ')}.`,
  ];
  return `${agentFiles(site).index().trimEnd()}\n\n${extras.join('\n')}\n`;
}

/** Conteúdo do `llms-full.txt`: todas as páginas, inteiras, num arquivo só. */
export async function llmsFull(site: SiteUrls = SITE): Promise<string> {
  return `${(await agentFiles(site).full()).trimEnd()}\n`;
}
