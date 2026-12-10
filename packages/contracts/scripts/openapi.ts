// Utilitários de build e teste: leem a OpenAPI e rodam o lint. Não fazem parte do pacote publicado.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createConfig, lint, type NormalizedProblem } from '@redocly/openapi-core';
import { parse } from 'yaml';

export const OPENAPI_PATH = fileURLToPath(new URL('../openapi.yaml', import.meta.url));
export const REDOCLY_CONFIG_PATH = fileURLToPath(new URL('../redocly.yaml', import.meta.url));
export const GENERATED_TYPES_PATH = fileURLToPath(
  new URL('../src/generated/schemas.ts', import.meta.url),
);

export type JsonObject = { [key: string]: unknown };

export function readOpenApi(): JsonObject {
  return parse(readFileSync(OPENAPI_PATH, 'utf8')) as JsonObject;
}

/** `components.schemas` da OpenAPI. */
export function componentSchemas(doc: JsonObject): Record<string, JsonObject> {
  const components = doc.components as { schemas?: Record<string, JsonObject> } | undefined;
  return components?.schemas ?? {};
}

/**
 * Copia os schemas trocando `#/components/schemas/X` por `#/$defs/X`, para que
 * ferramentas de JSON Schema (Ajv, gerador de tipos) resolvam as referências
 * dentro de um único documento JSON Schema 2020-12.
 */
export function asJsonSchemaDefs(doc: JsonObject): Record<string, unknown> {
  const text = JSON.stringify(componentSchemas(doc)).replaceAll(
    '"#/components/schemas/',
    '"#/$defs/',
  );
  return JSON.parse(text) as Record<string, unknown>;
}

export async function lintOpenApi(): Promise<NormalizedProblem[]> {
  const config = await createConfig(readFileSync(REDOCLY_CONFIG_PATH, 'utf8'), {
    configPath: REDOCLY_CONFIG_PATH,
  });
  return lint({ ref: OPENAPI_PATH, config });
}
