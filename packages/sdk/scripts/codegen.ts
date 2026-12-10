// Gera o texto de src/generated/openapi.ts a partir da OpenAPI de @zapet/contracts (D-25).
//
// Diferenças em relação aos tipos internos de @zapet/contracts:
// - Enums de string saem ABERTOS (`'a' | 'b' | (string & {})`, D-93.15): evento, status, tipo
//   ou `code` novo dentro da v1 não quebra o `switch` exaustivo de quem usa o SDK (D-48).
// - Além dos schemas, sai o mapa de operações (`OPERATIONS`): método, path, parâmetros de
//   path e de query, corpo e resposta de sucesso de cada `operationId`. A camada à mão
//   (src/resources.ts) só liga nomes amigáveis a essas operações.
//
// Não faz parte do pacote publicado: roda no build do monorepo (`pnpm generate`).
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { compile } from 'json-schema-to-typescript';
import { parse } from 'yaml';

export const OPENAPI_PATH = fileURLToPath(new URL('../../contracts/openapi.yaml', import.meta.url));
export const GENERATED_PATH = fileURLToPath(
  new URL('../src/generated/openapi.ts', import.meta.url),
);

type JsonObject = { [key: string]: unknown };

const HEADER = `// ARQUIVO GERADO por scripts/generate.ts a partir de packages/contracts/openapi.yaml.
// Não edite à mão: mude a OpenAPI e rode \`pnpm --filter zapet generate\`.
`;

const HTTP_METHODS = ['get', 'post', 'put', 'patch', 'delete'] as const;

export function readOpenApi(): JsonObject {
  return parse(readFileSync(OPENAPI_PATH, 'utf8')) as JsonObject;
}

function componentSchemas(doc: JsonObject): Record<string, JsonObject> {
  const components = doc.components as { schemas?: Record<string, JsonObject> } | undefined;
  return components?.schemas ?? {};
}

function isObject(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Enum de string vira union aberta (D-93.15), em qualquer profundidade do schema. */
function openEnums(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(openEnums);
  if (!isObject(node)) return node;
  if (node.type === 'string' && Array.isArray(node.enum)) {
    const { enum: values, type: _type, ...rest } = node;
    const union = (values as string[]).map((v) => `'${v}'`).join(' | ');
    return { ...rest, tsType: `${union} | (string & {})` };
  }
  return Object.fromEntries(Object.entries(node).map(([k, v]) => [k, openEnums(v)]));
}

function asJsonSchemaDefs(doc: JsonObject): Record<string, unknown> {
  const text = JSON.stringify(componentSchemas(doc)).replaceAll(
    '"#/components/schemas/',
    '"#/$defs/',
  );
  return openEnums(JSON.parse(text)) as Record<string, unknown>;
}

/** Valores conhecidos de cada enum (`<Nome>Values`), úteis para validar ou listar. */
function enumValueLists(doc: JsonObject): string {
  const lines: string[] = [];
  for (const [name, schema] of Object.entries(componentSchemas(doc))) {
    if (schema.type !== 'string' || !Array.isArray(schema.enum)) continue;
    lines.push(
      `/** Valores de \`${name}\` conhecidos nesta versão do SDK. Outros podem chegar (D-48). */`,
      `export const ${name}Values = ${JSON.stringify(schema.enum)} as const;`,
    );
  }
  return lines.join('\n');
}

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

function resolveRef<T>(doc: JsonObject, value: unknown): T {
  if (isObject(value) && typeof value.$ref === 'string') {
    const path = value.$ref.replace(/^#\//, '').split('/');
    let node: unknown = doc;
    for (const key of path) node = (node as JsonObject)[key];
    return node as T;
  }
  return value as T;
}

function schemaName(schema: unknown): string | null {
  if (isObject(schema) && typeof schema.$ref === 'string') {
    return schema.$ref.replace('#/components/schemas/', '');
  }
  return null;
}

function pascal(operationId: string): string {
  return operationId.charAt(0).toUpperCase() + operationId.slice(1);
}

function tsTypeOfParam(schema: JsonObject): string {
  if (schema.type === 'integer' || schema.type === 'number') return 'number';
  if (schema.type === 'boolean') return 'boolean';
  return 'string';
}

interface Parameter {
  name: string;
  in: 'path' | 'query' | 'header';
  required?: boolean;
  description?: string;
  schema: JsonObject;
}

interface Operation {
  id: string;
  method: string;
  path: string;
  pathParams: string[];
  query: Parameter[];
  headers: string[];
  body: string | null;
  bodyRequired: boolean;
  response: string | null;
}

/** Operações de `paths` (os `webhooks` ficam de fora: quem chama é o Zapet). */
export function operations(doc: JsonObject): Operation[] {
  const out: Operation[] = [];
  const paths = (doc.paths ?? {}) as Record<string, JsonObject>;
  for (const [path, item] of Object.entries(paths)) {
    const shared = (item.parameters as unknown[] | undefined) ?? [];
    for (const method of HTTP_METHODS) {
      const op = item[method] as JsonObject | undefined;
      if (!op) continue;
      const params = [...shared, ...((op.parameters as unknown[] | undefined) ?? [])].map((p) =>
        resolveRef<Parameter>(doc, p),
      );
      const body = resolveRef<JsonObject | undefined>(doc, op.requestBody);
      const bodySchema = (body?.content as JsonObject | undefined)?.['application/json'] as
        | JsonObject
        | undefined;
      const responses = (op.responses ?? {}) as Record<string, unknown>;
      let response: string | null = null;
      for (const [status, raw] of Object.entries(responses)) {
        if (!/^2\d\d$/.test(status)) continue;
        const res = resolveRef<JsonObject>(doc, raw);
        const json = (res.content as JsonObject | undefined)?.['application/json'] as
          | JsonObject
          | undefined;
        const name = schemaName(json?.schema);
        if (name) {
          response = name;
          break;
        }
      }
      out.push({
        id: String(op.operationId),
        method: method.toUpperCase(),
        path,
        pathParams: params.filter((p) => p.in === 'path').map((p) => p.name),
        query: params.filter((p) => p.in === 'query'),
        headers: params.filter((p) => p.in === 'header').map((p) => p.name),
        body: schemaName(bodySchema?.schema),
        bodyRequired: body?.required === true,
        response,
      });
    }
  }
  return out;
}

function operationsSource(doc: JsonObject): string {
  const ops = operations(doc);
  const lines: string[] = [];
  for (const op of ops) {
    if (op.query.length === 0) continue;
    lines.push(`/** Parâmetros de query de \`${op.id}\`. */`);
    lines.push(`export interface ${pascal(op.id)}Query {`);
    for (const p of op.query) {
      const doc = p.description?.trim().replace(/\s*\n\s*/g, ' ');
      if (doc) lines.push(`  /** ${doc} */`);
      lines.push(`  ${p.name}${p.required ? '' : '?'}: ${tsTypeOfParam(p.schema)};`);
    }
    lines.push('}');
  }
  lines.push('', '/** Cada operação da API v1, como está na OpenAPI. */');
  lines.push('export const OPERATIONS = {');
  for (const op of ops) {
    lines.push(
      `  ${op.id}: { method: '${op.method}', path: '${op.path}', pathParams: ${JSON.stringify(op.pathParams)}, query: ${JSON.stringify(op.query.map((p) => p.name))}, headers: ${JSON.stringify(op.headers)} },`,
    );
  }
  lines.push('} as const;', '');
  lines.push('export type OperationId = keyof typeof OPERATIONS;', '');
  lines.push('/** Tipos de entrada e saída de cada operação. `undefined` = sem corpo. */');
  lines.push('export interface OperationTypes {');
  for (const op of ops) {
    const query = op.query.length > 0 ? `${pascal(op.id)}Query` : 'never';
    const body = op.body ?? 'never';
    lines.push(
      `  ${op.id}: { query: ${query}; body: ${body}; bodyRequired: ${op.bodyRequired}; response: ${op.response ?? 'undefined'} };`,
    );
  }
  lines.push('}');
  return lines.join('\n');
}

function formatWithBiome(source: string): string {
  const require = createRequire(import.meta.url);
  const biome = require.resolve('@biomejs/biome/bin/biome');
  return execFileSync(process.execPath, [biome, 'format', `--stdin-file-path=${GENERATED_PATH}`], {
    input: source,
    encoding: 'utf8',
  });
}

export async function generateSource(): Promise<string> {
  const doc = readOpenApi();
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
  return formatWithBiome(
    `${HEADER}\n${stripRootNoise(types).trim()}\n\n${enumValueLists(doc)}\n\n${operationsSource(doc)}\n`,
  );
}
