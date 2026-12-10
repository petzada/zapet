import type { MetaFunction } from 'react-router';
import { Landing } from '../site/Landing.tsx';

const TITLE = 'Zapet · Seu app conversando no WhatsApp em 5 minutos';
const DESCRIPTION =
  'Uma API simples para o seu app mandar e receber mensagens no WhatsApp. Cole um prompt no Lovable, Bolt, Cursor ou Claude Code e a sua IA escreve o código. Entre na lista de espera do beta.';
const URL = 'https://zapet.com.br/';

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

export default function Home() {
  return <Landing />;
}
