// Só para testes: valida respostas da API contra a OpenAPI de `@zapet/contracts` (PLANO §1.2
// regra 1, teste de contrato). Lê o YAML publicado pelo pacote, não uma cópia.
import openapiYaml from '@zapet/contracts/openapi.yaml?raw';
import { Ajv2020, type ValidateFunction } from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import { parse } from 'yaml';

type JsonObject = { [key: string]: unknown };

const SCHEMAS_ID = 'https://contracts.zapet.local/schemas';

const doc = parse(openapiYaml) as JsonObject;
const components = doc.components as { schemas: Record<string, unknown> };
const defs = JSON.parse(
  JSON.stringify(components.schemas).replaceAll('"#/components/schemas/', '"#/$defs/'),
) as Record<string, unknown>;

const ajv = new Ajv2020({ strict: true, allErrors: true });
addFormats(ajv);
ajv.addSchema({ $id: SCHEMAS_ID, $defs: defs });

/** Validador de `components.schemas.<name>`. */
export function schema(name: string): ValidateFunction {
  const validate = ajv.getSchema(`${SCHEMAS_ID}#/$defs/${name}`);
  if (!validate) throw new Error(`Schema ${name} não existe na OpenAPI.`);
  return validate;
}

/** Content-type e schema que a OpenAPI declara para `GET <path>` com o status dado. */
export function declaredResponse(
  path: string,
  status: string,
): { contentType: string; schemaRef: string } {
  const paths = doc.paths as Record<string, Record<string, JsonObject>>;
  const responses = paths[path]?.get?.responses as Record<string, JsonObject> | undefined;
  let response = responses?.[status];
  if (!response) throw new Error(`GET ${path} não declara ${status}.`);
  if (typeof response.$ref === 'string') {
    const name = response.$ref.replace('#/components/responses/', '');
    response = (doc.components as { responses: Record<string, JsonObject> }).responses[name];
  }
  const content = (response?.content ?? {}) as Record<string, { schema: { $ref: string } }>;
  const [contentType, media] = Object.entries(content)[0] ?? [];
  if (!contentType || !media) throw new Error(`GET ${path} ${status} sem content.`);
  return { contentType, schemaRef: media.schema.$ref.replace('#/components/schemas/', '') };
}
