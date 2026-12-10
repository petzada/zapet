// Gera o texto de src/generated/schemas.ts a partir de `components.schemas` da OpenAPI.
//
// Usa json-schema-to-typescript, que gera texto sem depender da API do compilador
// (o TypeScript 7 do monorepo não expõe API JS, então o openapi-typescript não roda).
// A saída passa pelo formatador do Biome, para seguir o estilo do repositório.
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { compile } from 'json-schema-to-typescript';
import {
  asJsonSchemaDefs,
  componentSchemas,
  GENERATED_TYPES_PATH,
  type JsonObject,
  readOpenApi,
} from './openapi.ts';

const HEADER = `// ARQUIVO GERADO por scripts/generate.ts a partir de openapi.yaml. Não edite à mão.
// Para mudar um tipo, edite a OpenAPI e rode \`pnpm --filter @zapet/contracts generate\`.
`;

/** Enums de string viram também uma lista em tempo de execução (`<Nome>Values`). */
function enumValueLists(doc: JsonObject): string {
  const lines: string[] = [];
  for (const [name, schema] of Object.entries(componentSchemas(doc))) {
    const values = schema.enum;
    if (schema.type !== 'string' || !Array.isArray(values)) continue;
    lines.push(
      `export const ${name}Values = ${JSON.stringify(values)} as const satisfies readonly ${name}[];`,
    );
  }
  return lines.join('\n\n');
}

/** Tira o comentário "referenced by __Root" que o gerador põe em cada tipo. */
function stripRootNoise(types: string): string {
  return types
    .replace(/export interface __Root \{\s*\}\n?/, '')
    .replace(
      / \* This interface was referenced by `__Root`'s JSON-Schema\n \* via the `definition` "[^"]+"\.\n/g,
      '',
    )
    .replace(/(?: \*\s*\n)+(?= \*\/)/g, '')
    .replace(/\/\*\*\n \*\/\n/g, '');
}

function formatWithBiome(source: string): string {
  const require = createRequire(import.meta.url);
  const biome = require.resolve('@biomejs/biome/bin/biome');
  return execFileSync(
    process.execPath,
    [biome, 'format', `--stdin-file-path=${GENERATED_TYPES_PATH}`],
    {
      input: source,
      encoding: 'utf8',
    },
  );
}

export async function generateTypes(): Promise<string> {
  const doc = readOpenApi();
  // Raiz sintética só para carregar os $defs; o tipo dela é descartado.
  const root = {
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    title: '__Root',
    type: 'object' as const,
    additionalProperties: false,
    properties: {},
    $defs: asJsonSchemaDefs(doc),
  };
  const types = await compile(root, '__Root', {
    bannerComment: '',
    unreachableDefinitions: true,
    additionalProperties: false,
    strictIndexSignatures: true,
    format: false,
  });
  return formatWithBiome(`${HEADER}\n${stripRootNoise(types).trim()}\n\n${enumValueLists(doc)}\n`);
}
