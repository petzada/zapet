// Paginação por cursor (D-50, D-93.14): `starting_after`, `ending_before` e `since`,
// ordem decrescente por padrão. Os valores batem com `components.parameters` da OpenAPI.
import type { ListEnvelope } from './generated/schemas.js';

export const PAGE_LIMIT_DEFAULT = 50;
export const PAGE_LIMIT_MAX = 100;

export interface PaginationParams {
  limit?: number;
  /** `id` do último item recebido: traz a página seguinte (itens mais antigos). */
  starting_after?: string;
  /** `id` do primeiro item recebido: traz a página anterior (itens mais novos). */
  ending_before?: string;
  /** ISO 8601 UTC: só itens criados a partir deste instante. */
  since?: string;
}

/** Lista paginada com o tipo dos itens. */
export interface Page<T> extends ListEnvelope {
  data: T[];
}
