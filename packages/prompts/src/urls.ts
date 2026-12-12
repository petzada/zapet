// Endereços públicos citados nos prompts. O domínio vem de quem chama (o projeto vai trocar de
// domínio, como a doc em apps/web/docs/src/config.ts); o padrão é o de hoje.
import { MCP_SERVER_PATH } from '@zapet/contracts';

export const DEFAULT_DOMAIN = 'zapet.dev';

export interface PromptUrls {
  /** Base da API, sem barra no fim. */
  readonly api: string;
  /** Servidor MCP remoto (F5-03). */
  readonly mcp: string;
  /** Documentação. */
  readonly docs: string;
  /** A documentação inteira em texto, para a IA ler. */
  readonly llmsFull: string;
  /** O contrato em OpenAPI 3.1. */
  readonly openapi: string;
  /** Painel. */
  readonly app: string;
}

const DOMAIN_PATTERN = /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/;

export function promptUrls(domain: string = DEFAULT_DOMAIN): PromptUrls {
  const root = domain
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/\/+$/, '');
  if (!DOMAIN_PATTERN.test(root)) throw new Error(`Domínio inválido: "${domain}"`);
  const api = `https://api.${root}`;
  const docs = `https://docs.${root}`;
  return {
    api,
    mcp: `${api}${MCP_SERVER_PATH}`,
    docs,
    llmsFull: `${docs}/llms-full.txt`,
    openapi: `${docs}/openapi.yaml`,
    app: `https://app.${root}`,
  };
}
