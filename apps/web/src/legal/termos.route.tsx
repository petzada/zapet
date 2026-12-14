import type { MetaFunction } from 'react-router';
import { LegalPage } from './LegalPage.tsx';
import { legalMeta } from './meta.ts';
import { TERMS_DOCUMENT } from './terms.ts';

export const meta: MetaFunction = () => legalMeta(TERMS_DOCUMENT);

export default function Termos() {
  return <LegalPage doc={TERMS_DOCUMENT} />;
}
