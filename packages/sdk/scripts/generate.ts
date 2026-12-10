// `pnpm generate`: grava src/generated/openapi.ts a partir da OpenAPI de @zapet/contracts.
// `pnpm generate --check`: só confere se o arquivo commitado está em dia (falha se divergir).
import { readFileSync, writeFileSync } from 'node:fs';
import { GENERATED_PATH, generateSource } from './codegen.ts';

const output = await generateSource();

if (process.argv.includes('--check')) {
  if (readFileSync(GENERATED_PATH, 'utf8') !== output) {
    process.stderr.write('src/generated/openapi.ts está desatualizado: rode `pnpm generate`.\n');
    process.exitCode = 1;
  }
} else {
  writeFileSync(GENERATED_PATH, output);
  process.stdout.write(`Gerado: ${GENERATED_PATH}\n`);
}
