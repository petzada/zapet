// Caminhos da doc. Os das páginas de erro saem do `type` que a API devolve
// (`problemTypeUrl`), então o link do problem+json sempre cai numa página que existe.
// Arquivo leve de propósito: o `react-router.config.ts` importa daqui.
import { ERROR_CODES, type ErrorCode, problemTypeUrl } from '@zapet/contracts';

export const HOME_PATH = '/';
export const REFERENCE_PATH = '/reference';
export const LLMS_PATH = '/llms.txt';
export const LLMS_FULL_PATH = '/llms-full.txt';
export const OPENAPI_PATH = '/openapi.yaml';

/** Caminho da página de um `code`, ex.: `/errors/instance_disconnected`. */
export function errorPagePath(code: ErrorCode): string {
  return new URL(problemTypeUrl(code)).pathname;
}

/** Índice do catálogo: a pasta das páginas de erro, ex.: `/errors`. */
export function errorsIndexPath(): string {
  return new URL('.', problemTypeUrl('not_found')).pathname.replace(/\/$/, '');
}

/** Tudo que vira arquivo no build: páginas, arquivos para agentes de IA e a OpenAPI. */
export function prerenderPaths(): string[] {
  return [
    HOME_PATH,
    errorsIndexPath(),
    ...ERROR_CODES.map(errorPagePath),
    REFERENCE_PATH,
    LLMS_PATH,
    LLMS_FULL_PATH,
    OPENAPI_PATH,
  ];
}
