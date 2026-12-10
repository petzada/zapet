// Log estruturado para os Workers Logs da Cloudflare (D-73). Uma linha JSON por evento, só
// com metadados: nunca corpo do webhook, conteúdo de mensagem, telefone, URL de mídia ou o
// segredo do ingress (D-40, PLANO §1.2 regra 5).

export interface LogEntry {
  readonly level: 'error' | 'warn' | 'info';
  readonly event: string;
  readonly request_id?: string;
  /** Id `ing_...` do evento recebido. */
  readonly ingress_id?: string;
  /** Ref opaca da instância (`zp_<ulid>`), nunca o número. */
  readonly instance_ref?: string;
  /** Nome do evento no fornecedor (ex.: `messages.upsert`). */
  readonly provider_event?: string;
  /** Status HTTP (da resposta do ingress ou de uma chamada de saída). */
  readonly status?: number;
  /** Quantidade (ex.: mídias, tentativas). */
  readonly count?: number;
  /** Duração em segundos (ex.: tempo de silêncio). */
  readonly seconds?: number;
  /** Só o nome da classe do erro (ex.: `TypeError`), nunca a mensagem. */
  readonly error_name?: string;
}

export type Logger = (entry: LogEntry) => void;

export const consoleLogger: Logger = (entry) => {
  // biome-ignore lint/suspicious/noConsole: os Workers Logs leem o console do Worker.
  console.log(JSON.stringify(entry));
};

export function errorName(error: unknown): string {
  return error instanceof Error ? error.name : typeof error;
}
