import type { MetaFunction } from 'react-router';
import { SITE } from '../site/config.ts';
import { LINKS } from '../site/links.ts';
import { PrivacyPolicy } from './PrivacyPolicy.tsx';

const TITLE = 'Política de privacidade · Zapet';
const DESCRIPTION =
  'Quais dados pessoais o Zapet trata, para quê, com quem compartilha, por quanto tempo guarda e como você exerce os seus direitos pela LGPD.';
const URL = `${SITE.siteUrl}${LINKS.privacy}`;

export const meta: MetaFunction = () => [
  { title: TITLE },
  { name: 'description', content: DESCRIPTION },
  { tagName: 'link', rel: 'canonical', href: URL },
  { property: 'og:type', content: 'website' },
  { property: 'og:site_name', content: 'Zapet' },
  { property: 'og:locale', content: 'pt_BR' },
  { property: 'og:url', content: URL },
  { property: 'og:title', content: TITLE },
  { property: 'og:description', content: DESCRIPTION },
];

export default function Privacidade() {
  return <PrivacyPolicy />;
}
