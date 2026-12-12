import { LEGAL_DOCUMENTS } from '@zapet/contracts';
import type { MetaDescriptor } from 'react-router';
import { SITE } from '../site/config.ts';
import type { LegalDocument } from './document.ts';

/** Título, descrição, canonical e Open Graph de uma página legal. */
export function legalMeta(doc: LegalDocument): MetaDescriptor[] {
  const info = LEGAL_DOCUMENTS[doc.id];
  const title = `${info.title} · Zapet`;
  const url = `${SITE.siteUrl}${info.path}`;
  return [
    { title },
    { name: 'description', content: doc.description },
    { tagName: 'link', rel: 'canonical', href: url },
    { property: 'og:type', content: 'website' },
    { property: 'og:site_name', content: 'Zapet' },
    { property: 'og:locale', content: 'pt_BR' },
    { property: 'og:url', content: url },
    { property: 'og:title', content: title },
    { property: 'og:description', content: doc.description },
  ];
}
