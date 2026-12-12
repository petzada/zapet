// Subconjunto de JSON Schema para validar a resposta do sistema do cliente (`customer_api`).
// O cliente define o formato que o sistema dele devolve; o que não passa não chega ao modelo.
// Pequeno de propósito (sem dependência nova): `type`, `properties`, `required`, `items`,
// `enum`, `maxLength`, `additionalProperties` (booleano). Profundidade e tamanho limitados.

export const MAX_SCHEMA_BYTES = 8 * 1024;
export const MAX_SCHEMA_DEPTH = 6;

const TYPES = new Set(['object', 'array', 'string', 'number', 'integer', 'boolean', 'null']);
const KEYS = new Set([
  'type',
  'properties',
  'required',
  'items',
  'enum',
  'maxLength',
  'additionalProperties',
  'description',
  'title',
]);

export type ResponseSchema = Readonly<Record<string, unknown>>;

/** O schema está no subconjunto aceito? Devolve o motivo em pt-BR, ou `null` se está ok. */
export function schemaProblem(schema: unknown): string | null {
  if (JSON.stringify(schema ?? null).length > MAX_SCHEMA_BYTES) {
    return `\`response_schema\` pode ter até ${MAX_SCHEMA_BYTES / 1024} KB.`;
  }
  return check(schema, 'response_schema', 0);
}

function check(schema: unknown, at: string, depth: number): string | null {
  if (depth > MAX_SCHEMA_DEPTH) return `\`${at}\` passa de ${MAX_SCHEMA_DEPTH} níveis.`;
  if (!isObject(schema)) return `\`${at}\` precisa ser um objeto.`;
  for (const key of Object.keys(schema)) {
    if (!KEYS.has(key)) {
      return `\`${at}.${key}\` não é aceito. Use só: ${[...KEYS].join(', ')}.`;
    }
  }
  const types = typesOf(schema.type);
  if (types === null) return `\`${at}.type\` precisa ser um tipo do JSON ou uma lista deles.`;
  if (schema.properties !== undefined) {
    if (!isObject(schema.properties)) return `\`${at}.properties\` precisa ser um objeto.`;
    for (const [name, sub] of Object.entries(schema.properties)) {
      const problem = check(sub, `${at}.properties.${name}`, depth + 1);
      if (problem) return problem;
    }
  }
  if (
    schema.required !== undefined &&
    (!Array.isArray(schema.required) || !schema.required.every((r) => typeof r === 'string'))
  ) {
    return `\`${at}.required\` precisa ser uma lista de nomes.`;
  }
  if (schema.items !== undefined) {
    const problem = check(schema.items, `${at}.items`, depth + 1);
    if (problem) return problem;
  }
  if (schema.enum !== undefined && (!Array.isArray(schema.enum) || schema.enum.length === 0)) {
    return `\`${at}.enum\` precisa ser uma lista com ao menos um valor.`;
  }
  if (
    schema.maxLength !== undefined &&
    (!Number.isInteger(schema.maxLength) || (schema.maxLength as number) < 0)
  ) {
    return `\`${at}.maxLength\` precisa ser um inteiro.`;
  }
  if (
    schema.additionalProperties !== undefined &&
    typeof schema.additionalProperties !== 'boolean'
  ) {
    return `\`${at}.additionalProperties\` precisa ser \`true\` ou \`false\`.`;
  }
  return null;
}

/** O valor segue o schema (já conferido por `schemaProblem`)? */
export function matchesSchema(schema: ResponseSchema, value: unknown): boolean {
  const types = typesOf(schema.type);
  if (types !== null && types.length > 0 && !types.some((t) => isType(t, value))) return false;
  if (Array.isArray(schema.enum) && !schema.enum.some((e) => deepEqual(e, value))) return false;
  if (typeof value === 'string' && typeof schema.maxLength === 'number') {
    if (value.length > schema.maxLength) return false;
  }
  if (isObject(value)) {
    const properties = isObject(schema.properties) ? schema.properties : {};
    if (Array.isArray(schema.required)) {
      for (const name of schema.required) if (!Object.hasOwn(value, name as string)) return false;
    }
    for (const [name, item] of Object.entries(value)) {
      const sub = properties[name];
      if (sub === undefined) {
        if (schema.additionalProperties === false) return false;
        continue;
      }
      if (!matchesSchema(sub as ResponseSchema, item)) return false;
    }
  }
  if (Array.isArray(value) && isObject(schema.items)) {
    if (!value.every((item) => matchesSchema(schema.items as ResponseSchema, item))) return false;
  }
  return true;
}

function typesOf(raw: unknown): string[] | null {
  if (raw === undefined) return [];
  const list = Array.isArray(raw) ? raw : [raw];
  if (list.length === 0 || !list.every((t) => typeof t === 'string' && TYPES.has(t))) return null;
  return list as string[];
}

function isType(type: string, value: unknown): boolean {
  switch (type) {
    case 'object':
      return isObject(value);
    case 'array':
      return Array.isArray(value);
    case 'string':
      return typeof value === 'string';
    case 'number':
      return typeof value === 'number' && Number.isFinite(value);
    case 'integer':
      return Number.isInteger(value);
    case 'boolean':
      return typeof value === 'boolean';
    case 'null':
      return value === null;
    default:
      return false;
  }
}

function deepEqual(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
