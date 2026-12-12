// Formas de resultado das tools do MCP (F5-03): JSON no texto (para qualquer cliente) e em
// `structuredContent`; erro esperado como problem+json completo (D-21) com `isError: true`.
import type { Problem } from '@zapet/contracts';

export type Content =
  | { type: 'text'; text: string }
  | { type: 'image'; data: string; mimeType: string };

export interface ToolResult {
  [key: string]: unknown;
  content: Content[];
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
}

/** Resultado de sucesso: JSON no texto (para qualquer cliente) e em `structuredContent`. */
export function ok(body: Record<string, unknown>): ToolResult {
  return { content: [{ type: 'text', text: JSON.stringify(body) }], structuredContent: body };
}

/** Erro como resultado de tool: o problem+json completo (D-21). */
export function problemResult(problem: Problem): ToolResult {
  return {
    isError: true,
    content: [{ type: 'text', text: JSON.stringify(problem) }],
    structuredContent: { ...problem },
  };
}
