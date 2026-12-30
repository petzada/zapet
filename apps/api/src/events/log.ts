// Log do consumidor de eventos (Workers Logs, D-73). Só metadados: ids opacos, nome do evento
// do fornecedor, contagens e códigos. Nunca telefone, nome, LID, JID ou conteúdo (D-40).

export interface EventsLogEntry {
  readonly level: 'error' | 'warn' | 'info';
  readonly event: string;
  /** `ing_...` da entrega do ingress. */
  readonly ingress_id?: string;
  /** Referência opaca da instância no fornecedor (`zp_<ulid>`). */
  readonly instance_ref?: string;
  readonly provider_event?: string;
  readonly count?: number;
  /** Nome do status e campos presentes de um `messages.update` que não virou evento. */
  readonly status_hint?: string;
  readonly types?: Readonly<Record<string, number>>;
  /** `statusReason` cru de uma queda, para confirmar o mapeamento da D-93.7. */
  readonly disconnect_code?: number;
  /** Só o nome da classe do erro, nunca a mensagem. */
  readonly error_name?: string;
}

export type EventsLogger = (entry: EventsLogEntry) => void;

export const consoleEventsLogger: EventsLogger = (entry) => {
  // biome-ignore lint/suspicious/noConsole: os Workers Logs leem o console do Worker.
  console.log(JSON.stringify(entry));
};
