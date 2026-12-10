// `pnpm generate`: grava src/generated/schemas.ts a partir da OpenAPI.
// `pnpm generate --check`: só confere se o arquivo commitado está em dia (falha se divergir).
import { readFileSync, writeFileSync } from 'node:fs';
import { generateTypes } from './codegen.ts';
import { GENERATED_TYPES_PATH } from './openapi.ts';

const output = await generateTypes();

if (process.argv.includes('--check')) {
  if (readFileSync(GENERATED_TYPES_PATH, 'utf8') !== output) {
    process.stderr.write('src/generated/schemas.ts está desatualizado: rode `pnpm generate`.\n');
    process.exitCode = 1;
  }
} else {
  writeFileSync(GENERATED_TYPES_PATH, output);
  process.stdout.write(`Gerado: ${GENERATED_TYPES_PATH}\n`);
}
