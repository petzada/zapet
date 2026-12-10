// Formatos do DESIGN.md: hora `14h32`, data curta `09/12`. E o `req_` que vai para o suporte.

const two = (value: number): string => String(value).padStart(2, '0');

export function formatHour(date: Date): string {
  return `${two(date.getHours())}h${two(date.getMinutes())}`;
}

export function formatDayMonth(date: Date): string {
  return `${two(date.getDate())}/${two(date.getMonth() + 1)}`;
}

/**
 * Código da requisição que falhou, quando o erro traz um (`requestId` ou `request_id`).
 * Só o código sai daqui: a mensagem e o resto do erro nunca vão para a tela.
 */
export function requestIdOf(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null) return undefined;
  const bag = error as { requestId?: unknown; request_id?: unknown };
  const id = bag.requestId ?? bag.request_id;
  return typeof id === 'string' && /^req_[A-Za-z0-9]+$/.test(id) ? id : undefined;
}
