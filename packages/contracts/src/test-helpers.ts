// Só para testes: validador Ajv (JSON Schema 2020-12) carregado com os schemas da OpenAPI.
import { Ajv2020, type ValidateFunction } from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import { asJsonSchemaDefs, type JsonObject, readOpenApi } from '../scripts/openapi.ts';

const SCHEMAS_ID = 'https://contracts.zapet.local/schemas';

export interface OpenApiValidator {
  doc: JsonObject;
  /** Valida contra `components.schemas.<name>`. */
  schema(name: string): ValidateFunction;
  /** Compila um schema da OpenAPI (com `$ref` para `#/components/schemas/...`). */
  compile(schema: unknown): ValidateFunction;
}

export function createValidator(): OpenApiValidator {
  const doc = readOpenApi();
  const ajv = new Ajv2020({ strict: true, allErrors: true });
  addFormats(ajv);
  ajv.addSchema({ $id: SCHEMAS_ID, $defs: asJsonSchemaDefs(doc) });

  return {
    doc,
    schema(name) {
      const validate = ajv.getSchema(`${SCHEMAS_ID}#/$defs/${name}`);
      if (!validate) throw new Error(`Schema ${name} não existe na OpenAPI.`);
      return validate;
    },
    compile(schema) {
      const text = JSON.stringify(schema).replaceAll(
        '"#/components/schemas/',
        `"${SCHEMAS_ID}#/$defs/`,
      );
      return ajv.compile(JSON.parse(text) as JsonObject);
    },
  };
}

/** Resolve um `$ref` local (`#/components/...`) dentro da OpenAPI. */
export function resolveRef(doc: JsonObject, value: unknown): unknown {
  if (typeof value !== 'object' || value === null || !('$ref' in value)) return value;
  const ref = (value as { $ref: string }).$ref;
  if (!ref.startsWith('#/')) throw new Error(`$ref externo não suportado: ${ref}`);
  let node: unknown = doc;
  for (const part of ref.slice(2).split('/')) {
    node = (node as JsonObject)[part];
  }
  return resolveRef(doc, node);
}

export interface MediaExample {
  /** Caminho JSON até o exemplo, para a mensagem do teste. */
  where: string;
  schema: unknown;
  value: unknown;
}

/**
 * Percorre a OpenAPI inteira e devolve todo exemplo de Media Type Object
 * (`content.<tipo>.examples`), com o schema que ele precisa respeitar.
 */
export function collectMediaExamples(doc: JsonObject): MediaExample[] {
  const found: MediaExample[] = [];
  const visit = (node: unknown, path: string): void => {
    if (typeof node !== 'object' || node === null) return;
    const obj = node as JsonObject;
    if ('schema' in obj && 'examples' in obj && typeof obj.examples === 'object') {
      for (const [name, example] of Object.entries(obj.examples as JsonObject)) {
        const resolved = resolveRef(doc, example) as { value?: unknown };
        found.push({
          where: `${path}/examples/${name}`,
          schema: obj.schema,
          value: resolved.value,
        });
      }
    }
    for (const [key, child] of Object.entries(obj)) visit(child, `${path}/${key}`);
  };
  visit(doc.paths, '#/paths');
  visit(doc.webhooks, '#/webhooks');
  visit((doc.components as JsonObject | undefined)?.responses, '#/components/responses');
  return found;
}
