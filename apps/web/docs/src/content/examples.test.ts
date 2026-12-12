// Os exemplos dos guias conferidos contra a OpenAPI de `@zapet/contracts` (a fonte da verdade):
//
// - Todo `curl` aponta para uma rota e um método que existem, com parâmetros de query, de path e
//   de header declarados nela, e com o corpo JSON válido no schema do `requestBody`.
// - Todo bloco ```json é um payload da API: precisa passar em algum schema de
//   `components.schemas`. O que não é da API REST (resultado de tool do MCP, configuração de
//   ferramenta) vai em ```jsonc e só precisa ser JSON válido.
// - Os links internos caem numa página (e numa seção) que existe.
// - Nenhum texto nomeia um modelo de IA: o do Agência é só "modelo de ponta" (repositório público).
import openapiText from '@zapet/contracts/openapi.yaml?raw';
import { Ajv2020, type ValidateFunction } from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import { getTableOfContents } from 'fumadocs-core/content/toc';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { SITE } from '../config.ts';
import { type DocPage, guidePages } from './pages.ts';
import { LLMS_FULL_PATH, LLMS_PATH, OPENAPI_PATH, REFERENCE_PATH } from './paths.ts';
import { findPage, llmsFull } from './source.ts';

type Json = Record<string, unknown>;

const doc = parse(openapiText) as Json;
const components = doc.components as { schemas: Json; parameters: Json };
const SCHEMAS_ID = 'https://docs.zapet.local/schemas';

const ajv = new Ajv2020({ strict: false, allErrors: true });
addFormats(ajv);
const toDefs = (value: unknown) =>
  JSON.parse(
    JSON.stringify(value).replaceAll('"#/components/schemas/', `"${SCHEMAS_ID}#/$defs/`),
  ) as Json;
ajv.addSchema({ $id: SCHEMAS_ID, $defs: toDefs(components.schemas) });
const compile = (schema: unknown): ValidateFunction => ajv.compile(toDefs(schema));

function resolve(value: unknown): Json {
  let node = value as Json;
  while (typeof node.$ref === 'string') {
    let target: unknown = doc;
    for (const part of node.$ref.slice(2).split('/')) target = (target as Json)[part];
    node = target as Json;
  }
  return node;
}

interface Block {
  readonly lang: string;
  readonly code: string;
}

function codeBlocks(markdown: string): Block[] {
  return [...markdown.matchAll(/^```(\w*)\n([\s\S]*?)^```$/gm)].map((match) => ({
    lang: match[1] ?? '',
    code: match[2] ?? '',
  }));
}

/** Separa um comando de shell em palavras, respeitando aspas simples e duplas. */
function shellWords(command: string): string[] {
  const words: string[] = [];
  let current = '';
  let quote: string | null = null;
  let started = false;
  for (const char of command.replace(/\\\n/g, ' ')) {
    if (quote) {
      if (char === quote) quote = null;
      else current += char;
    } else if (char === "'" || char === '"') {
      quote = char;
      started = true;
    } else if (/\s/.test(char)) {
      if (started) words.push(current);
      current = '';
      started = false;
    } else {
      current += char;
      started = true;
    }
  }
  if (quote) throw new Error(`Aspas sem fechar em: ${command}`);
  if (started) words.push(current);
  return words;
}

interface Curl {
  readonly method: string;
  readonly url: URL;
  readonly headers: Record<string, string>;
  readonly body: string | null;
}

function parseCurl(command: string): Curl {
  const words = shellWords(command);
  expect(words[0], command).toBe('curl');
  let method: string | null = null;
  let url: string | null = null;
  let body: string | null = null;
  const headers: Record<string, string> = {};
  for (let i = 1; i < words.length; i++) {
    const word = words[i] ?? '';
    if (word === '-X') method = words[++i] ?? null;
    else if (word === '-H') {
      const [name, ...rest] = (words[++i] ?? '').split(':');
      headers[(name ?? '').trim().toLowerCase()] = rest.join(':').trim();
    } else if (word === '-d') body = words[++i] ?? null;
    else if (word.startsWith('http')) url = word;
    else throw new Error(`Opção do curl que o teste não conhece: ${word}`);
  }
  if (url === null) throw new Error(`curl sem URL: ${command}`);
  return { method: method ?? (body === null ? 'GET' : 'POST'), url: new URL(url), headers, body };
}

interface Operation {
  readonly template: string;
  readonly params: Record<string, string>;
  readonly operation: Json;
  readonly parameters: Json[];
}

function findOperation(path: string, method: string): Operation | null {
  for (const [template, item] of Object.entries(doc.paths as Json)) {
    const names: string[] = [];
    const pattern = template.replace(/\{(\w+)\}/g, (_match, name: string) => {
      names.push(name);
      return '([^/]+)';
    });
    const match = new RegExp(`^${pattern}$`).exec(path);
    if (!match) continue;
    const pathItem = item as Json;
    const operation = pathItem[method.toLowerCase()] as Json | undefined;
    if (!operation) return null;
    const params = Object.fromEntries(names.map((name, i) => [name, match[i + 1] ?? '']));
    const parameters = [
      ...((pathItem.parameters as unknown[] | undefined) ?? []),
      ...((operation.parameters as unknown[] | undefined) ?? []),
    ].map(resolve);
    return { template, params, operation, parameters };
  }
  return null;
}

/** Parâmetro declarado na operação, ex.: (`query`, `q`). */
function parameter(op: Operation, location: string, name: string): Json | undefined {
  return op.parameters.find(
    (param) => param.in === location && String(param.name).toLowerCase() === name.toLowerCase(),
  );
}

function checkCurl(page: DocPage, command: string): string {
  const curl = parseCurl(command);
  const where = `${page.file}: ${curl.method} ${curl.url.pathname}`;
  expect(curl.url.origin, where).toBe(SITE.api);

  const op = findOperation(curl.url.pathname, curl.method);
  expect(op, `${where} não existe na OpenAPI`).not.toBeNull();
  if (!op) return where;

  for (const [name, value] of Object.entries(op.params)) {
    if (value.startsWith('$')) continue; // variável de ambiente do exemplo
    const param = parameter(op, 'path', name);
    expect(param, `${where}: path {${name}}`).toBeDefined();
    const validate = compile(param?.schema);
    expect(validate(value), `${where}: {${name}}=${value} ${ajv.errorsText(validate.errors)}`).toBe(
      true,
    );
  }

  for (const [name, value] of curl.url.searchParams) {
    const param = parameter(op, 'query', name);
    expect(param, `${where}: ?${name} não é parâmetro da rota`).toBeDefined();
    const schema = resolve(param?.schema) as { type?: string };
    const typed = schema.type === 'integer' ? Number(value) : value;
    const validate = compile(param?.schema);
    expect(validate(typed), `${where}: ?${name}=${value} ${ajv.errorsText(validate.errors)}`).toBe(
      true,
    );
  }

  for (const name of Object.keys(curl.headers)) {
    if (name === 'authorization' || name === 'content-type') continue;
    expect(parameter(op, 'header', name), `${where}: header ${name}`).toBeDefined();
  }
  expect(curl.headers.authorization, `${where}: sem a key`).toBe('Bearer $ZAPET_API_KEY');

  const requestBody = op.operation.requestBody ? resolve(op.operation.requestBody) : undefined;
  if (!requestBody) {
    expect(curl.body, `${where}: a rota não tem corpo`).toBeNull();
    return where;
  }
  expect(curl.body, `${where}: a rota pede corpo`).not.toBeNull();
  expect(curl.headers['content-type'], where).toBe('application/json');
  const schema = (requestBody.content as Json)['application/json'] as { schema: unknown };
  const validate = compile(schema.schema);
  const body: unknown = JSON.parse(curl.body ?? '');
  expect(validate(body), `${where}: corpo ${ajv.errorsText(validate.errors)}`).toBe(true);
  return where;
}

/** Schemas que aceitam qualquer objeto não provam nada: ficam fora da conferência do ```json. */
const STRICT_SCHEMAS = Object.keys(components.schemas)
  .map((name) => ({ name, validate: ajv.getSchema(`${SCHEMAS_ID}#/$defs/${name}`) }))
  .filter(
    (entry): entry is { name: string; validate: ValidateFunction } =>
      entry.validate !== undefined && !entry.validate({ __qualquer_coisa__: true }),
  );

function matchingSchemas(value: unknown): string[] {
  return STRICT_SCHEMAS.filter((entry) => entry.validate(value)).map((entry) => entry.name);
}

const guides = guidePages();
/** Destinos que não são página de Markdown (têm rota própria, conferida em `paths.test.ts`). */
const FILE_PATHS: readonly string[] = [REFERENCE_PATH, LLMS_PATH, LLMS_FULL_PATH, OPENAPI_PATH];
const blocksOf = (page: DocPage) => codeBlocks(page.markdown);

describe('exemplos dos guias contra a OpenAPI', () => {
  it('os guias têm exemplos para conferir', () => {
    const curls = guides.flatMap(blocksOf).filter((block) => block.code.startsWith('curl'));
    expect(curls.length).toBeGreaterThanOrEqual(15);
  });

  it.each(guides.map((page) => [page.file, page] as const))(
    '%s: todo curl bate com uma rota, os parâmetros e o corpo do contrato',
    (_file, page) => {
      for (const block of blocksOf(page)) {
        if (!block.code.includes('curl ')) continue;
        expect(block.lang, page.file).toBe('bash');
        checkCurl(page, block.code.trim());
      }
    },
  );

  it.each(guides.map((page) => [page.file, page] as const))(
    '%s: todo ```json passa num schema da OpenAPI',
    (_file, page) => {
      for (const block of blocksOf(page).filter((b) => b.lang === 'json')) {
        const value: unknown = JSON.parse(block.code);
        expect(
          matchingSchemas(value),
          `${page.file}: nenhum schema aceita\n${block.code}`,
        ).not.toHaveLength(0);
      }
    },
  );

  it.each(guides.map((page) => [page.file, page] as const))(
    '%s: ```jsonc (fora da API REST) é JSON válido',
    (_file, page) => {
      for (const block of blocksOf(page).filter((b) => b.lang === 'jsonc')) {
        expect(() => JSON.parse(block.code), `${page.file}\n${block.code}`).not.toThrow();
      }
    },
  );

  it('a conferência pega exemplo errado (rota, campo e corpo)', () => {
    const page = guides[0] as DocPage;
    const curl = (rest: string) =>
      `curl -X POST "${SITE.api}${rest}" -H "Authorization: Bearer $ZAPET_API_KEY" -H "Content-Type: application/json"`;
    expect(() => checkCurl(page, `${curl('/v1/agentes')} -d '{}'`)).toThrow();
    expect(() =>
      checkCurl(
        page,
        `${curl('/v1/agents')} -d '{"instance_id": "inst_A1", "template": "vendas"}'`,
      ),
    ).toThrow();
    expect(() =>
      checkCurl(
        page,
        `${curl('/v1/agents')} -d '{"instance_id": "inst_A1", "template": "support"}'`,
      ),
    ).not.toThrow();
    expect(matchingSchemas({ id: 'agt_1', status: 'ligado' })).toHaveLength(0);
  });
});

describe('links e textos dos guias', () => {
  it.each(guides.map((page) => [page.file, page] as const))(
    '%s: todo link interno cai numa página e numa seção que existem',
    (_file, page) => {
      for (const match of page.markdown.matchAll(/\]\((\/[^)\s#]*)(?:#([^)\s]+))?\)/g)) {
        const [, path = '', anchor] = match;
        if (FILE_PATHS.includes(path)) continue;
        const target = findPage(path);
        expect(target, `${page.file}: link para ${path}`).toBeDefined();
        if (anchor && target) {
          const slugs = getTableOfContents(target.data.markdown).map((item) => item.url);
          expect(slugs, `${page.file}: âncora #${anchor} em ${path}`).toContain(`#${anchor}`);
        }
      }
    },
  );

  it('nenhum texto da doc nomeia um modelo de IA (o do Agência é só "modelo de ponta")', async () => {
    const text = await llmsFull();
    expect(text).not.toMatch(/\b(opus|sonnet|haiku|gpt-?\d|gemini|llama|mistral)\b/i);
    expect(text).not.toMatch(/\bclaude-[a-z0-9]/i);
    expect(text).toContain('modelo de ponta');
  });

  it('preço e limite dos guias vêm de @zapet/pricing (sem preço solto no Markdown)', () => {
    const raw = import.meta.glob<string>('../../content/**/*.md', {
      query: '?raw',
      import: 'default',
      eager: true,
    });
    expect(Object.keys(raw).length).toBe(guides.length);
    for (const [file, text] of Object.entries(raw)) {
      expect(text, file).not.toMatch(/R\$\s?\d/);
    }
  });
});
