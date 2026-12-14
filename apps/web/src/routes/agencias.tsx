import type { MetaFunction } from 'react-router';
import { AudiencePage } from '../site/AudiencePage.tsx';
import { AUDIENCE_PAGES } from '../site/content.ts';
import { audienceMeta } from './audience.ts';

const PAGE = AUDIENCE_PAGES.agencias;

export const meta: MetaFunction = () => audienceMeta(PAGE);

export default function Agencias() {
  return <AudiencePage page={PAGE} />;
}
