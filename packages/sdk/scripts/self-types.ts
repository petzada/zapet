// Pós-build: põe `// @ts-self-types="./<arquivo>.d.ts"` no topo de cada .js de dist/.
//
// Pelo npm (`npm:zapet`), Deno e Supabase acham os tipos pelo package.json. Importando os
// arquivos direto (URL, caminho local, CDN), o Deno só acha os tipos de um .js com esse
// pragma: sem ele, tudo vira `any`. Os exemplos em examples/ usam esse caminho.
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const DIST = fileURLToPath(new URL('../dist', import.meta.url));

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    return statSync(full).isDirectory() ? walk(full) : [full];
  });
}

let count = 0;
for (const file of walk(DIST)) {
  if (!file.endsWith('.js')) continue;
  const source = readFileSync(file, 'utf8');
  if (source.startsWith('// @ts-self-types=')) continue;
  const types = `./${basename(file, '.js')}.d.ts`;
  writeFileSync(file, `// @ts-self-types="${types}"\n${source}`);
  count++;
}
process.stdout.write(`@ts-self-types em ${count} arquivo(s) de dist/.\n`);
