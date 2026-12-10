import { DocsLayout } from 'fumadocs-ui/layouts/docs';
import { Outlet } from 'react-router';
import { SITE } from '../config.ts';
import { REFERENCE_PATH } from '../content/paths.ts';
import { DOCS_TITLE, source } from '../content/source.ts';

export default function DocsShell() {
  return (
    <DocsLayout
      tree={source.pageTree}
      nav={{ title: DOCS_TITLE, url: '/' }}
      links={[
        { text: 'Referência da API', url: REFERENCE_PATH },
        { text: 'Site do Zapet', url: SITE.site, external: true },
      ]}
      searchToggle={{ enabled: false }}
    >
      <Outlet />
    </DocsLayout>
  );
}
