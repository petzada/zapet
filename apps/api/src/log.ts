// Log estruturado para os Workers Logs da Cloudflare (D-73). Uma linha JSON por evento, só
// com metadados: nunca corpo de requisição, conteúdo de mensagem ou texto de erro (D-40).

export interface LogEntry {
  readonly level: 'error' | 'warn' | 'info';
  readonly event: string;
  readonly request_id: string;
  readonly method: string;
  readonly route: string;
  readonly status: number;
  /** Só o nome da classe do erro (ex.: `TypeError`), nunca a mensagem. */
  readonly error_name?: string;
  /** Texto fixo do adapter do fornecedor (operação, status HTTP, nomes de campo), sem valores. */
  readonly reason?: string;
}

export type Logger = (entry: LogEntry) => void;

export const consoleLogger: Logger = (entry) => {
  // biome-ignore lint/suspicious/noConsole: os Workers Logs leem o console do Worker.
  console.log(JSON.stringify(entry));
};
