// Monta a vitrine em dist/vitrine: index.html + css/ + mascote/. Abra o index.html no navegador.
import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { renderVitrine } from './render.ts';

const pkg = new URL('../', import.meta.url);
const guide = new URL('../../design/guide-components.html', pkg);
const out = new URL('dist/vitrine/', pkg);

mkdirSync(out, { recursive: true });
writeFileSync(new URL('index.html', out), renderVitrine(readFileSync(guide, 'utf8')));
for (const dir of ['css', 'mascote']) {
  cpSync(fileURLToPath(new URL(`${dir}/`, pkg)), fileURLToPath(new URL(`${dir}/`, out)), {
    recursive: true,
  });
}
