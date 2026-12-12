import type { MetaDescriptor } from 'react-router';
import { SITE } from '../site/config.ts';
import type { AudiencePage } from '../site/content.ts';

/** Meta de uma página por público (D-144), no mesmo formato da página inicial. */
export function audienceMeta(page: AudiencePage): MetaDescriptor[] {
  const url = `${SITE.siteUrl}${page.path}`;
  return [
    { title: page.meta.title },
    { name: 'description', content: page.meta.description },
    { tagName: 'link', rel: 'canonical', href: url },
    { property: 'og:type', content: 'website' },
    { property: 'og:site_name', content: 'Zapet' },
    { property: 'og:locale', content: 'pt_BR' },
    { property: 'og:url', content: url },
    { property: 'og:title', content: page.meta.title },
    { property: 'og:description', content: page.meta.description },
  ];
}
