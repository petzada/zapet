import type { MetaFunction } from 'react-router';
import { DPA_DOCUMENT } from './dpa.ts';
import { LegalPage } from './LegalPage.tsx';
import { legalMeta } from './meta.ts';

export const meta: MetaFunction = () => legalMeta(DPA_DOCUMENT);

export default function Dpa() {
  return <LegalPage doc={DPA_DOCUMENT} />;
}
