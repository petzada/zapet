// Log estruturado para os Workers Logs da Cloudflare (D-73). Uma linha JSON por evento, só
// com metadados: nunca corpo de webhook, token, chat id, e-mail ou texto de alerta.

export interface LogEntry {
  readonly level: 'error' | 'warn' | 'info';
  readonly event: string;
  /** Recurso do webhook do Sentry (`event_alert`, `metric_alert`...). */
  readonly resource?: string;
  /** Status HTTP de uma chamada de saída (Telegram, Sentry, MillionSend). */
  readonly status?: number;
  /** Quantidade (ex.: issues no resumo). */
  readonly count?: number;
  /** Só o nome da classe do erro (ex.: `TypeError`), nunca a mensagem. */
  readonly error_name?: string;
}

export type Logger = (entry: LogEntry) => void;

export const consoleLogger: Logger = (entry) => {
  // biome-ignore lint/suspicious/noConsole: os Workers Logs leem o console do Worker.
  console.log(JSON.stringify(entry));
};
