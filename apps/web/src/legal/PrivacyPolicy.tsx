import { LegalPage } from './LegalPage.tsx';
import { PRIVACY_DOCUMENT } from './privacy.ts';

/** Página /privacidade (F1-06), no molde comum das páginas legais. */
export function PrivacyPolicy() {
  return <LegalPage doc={PRIVACY_DOCUMENT} />;
}
