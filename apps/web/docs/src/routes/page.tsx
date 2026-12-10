import { createMarkdownRenderer } from 'fumadocs-core/content/md';
import { getTableOfContents } from 'fumadocs-core/content/toc';
import { remarkGfm } from 'fumadocs-core/mdx-plugins/remark-gfm';
import { remarkHeading } from 'fumadocs-core/mdx-plugins/remark-heading';
import { DocsBody, DocsDescription, DocsPage, DocsTitle } from 'fumadocs-ui/layouts/docs/page';
import defaultMdxComponents from 'fumadocs-ui/mdx';
import { useMemo } from 'react';
import { type MetaFunction, useLocation } from 'react-router';
import { SITE } from '../config.ts';
import { DOCS_TITLE, findPage } from '../content/source.ts';

// Tabelas (GFM) e âncoras nos títulos. Só plugins síncronos: a página inteira sai no
// HTML do build, sem esperar nada no navegador.
const { Markdown } = createMarkdownRenderer({ remarkPlugins: [remarkGfm, remarkHeading] });

export const meta: MetaFunction = ({ location }) => {
  const page = findPage(location.pathname);
  if (!page) return [{ title: `Página não encontrada · ${DOCS_TITLE}` }];
  const title = `${page.data.title} · ${DOCS_TITLE}`;
  const description = page.data.description;
  const url = `${SITE.docs}${page.url}`;
  return [
    { title },
    { name: 'description', content: description },
    { tagName: 'link', rel: 'canonical', href: url },
    { property: 'og:type', content: 'article' },
    { property: 'og:site_name', content: DOCS_TITLE },
    { property: 'og:locale', content: 'pt_BR' },
    { property: 'og:url', content: url },
    { property: 'og:title', content: title },
    { property: 'og:description', content: description },
  ];
};

export default function Page() {
  const { pathname } = useLocation();
  const page = findPage(pathname);
  const markdown = page?.data.markdown ?? '';
  const toc = useMemo(() => getTableOfContents(markdown), [markdown]);

  if (!page) {
    return (
      <DocsPage>
        <DocsTitle>Essa página não existe</DocsTitle>
        <DocsDescription>O endereço pode ter mudado ou ter sido digitado errado.</DocsDescription>
        <DocsBody>
          <p>
            <a href="/">Voltar para o início da documentação</a>
          </p>
        </DocsBody>
      </DocsPage>
    );
  }

  return (
    <DocsPage toc={toc}>
      <DocsTitle>{page.data.title}</DocsTitle>
      <DocsDescription>{page.data.description}</DocsDescription>
      <DocsBody>
        <Markdown components={defaultMdxComponents}>{markdown}</Markdown>
      </DocsBody>
    </DocsPage>
  );
}
