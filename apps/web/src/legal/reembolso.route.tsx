import type { MetaFunction } from 'react-router';
import { LegalPage } from './LegalPage.tsx';
import { legalMeta } from './meta.ts';
import { REFUND_DOCUMENT } from './refund.ts';

export const meta: MetaFunction = () => legalMeta(REFUND_DOCUMENT);

export default function Reembolso() {
  return <LegalPage doc={REFUND_DOCUMENT} />;
}
