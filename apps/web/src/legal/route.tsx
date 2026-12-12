import type { MetaFunction } from 'react-router';
import { LegalPage } from './LegalPage.tsx';
import { legalMeta } from './meta.ts';
import { PRIVACY_DOCUMENT } from './privacy.ts';

export const meta: MetaFunction = () => legalMeta(PRIVACY_DOCUMENT);

export default function Privacidade() {
  return <LegalPage doc={PRIVACY_DOCUMENT} />;
}
