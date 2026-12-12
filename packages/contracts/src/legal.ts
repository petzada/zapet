// Documentos legais do Zapet (F1-06, F4-09; D-60, D-61, D-93.16, D-112): onde cada um mora no site
// e a versão vigente. É o ponto único que o site (as páginas), a API (o clickwrap do cadastro,
// F2-01) e o checkout (F4-03) leem. A versão é a data do texto (`AAAA-MM-DD`) e muda por PR junto
// com ele.
//
// O aceite ativo grava uma versão só, a dos termos de uso. Os termos incorporam a política de
// privacidade, o DPA e a política de reembolso, então quem muda qualquer um deles muda também a
// versão dos termos, e quem aceitou a anterior é pedido a aceitar de novo.

export type LegalDocumentId = 'terms' | 'privacy' | 'dpa' | 'refund';

export interface LegalDocumentInfo {
  /** Caminho da página no site (`https://<domínio><path>`). */
  readonly path: string;
  /** Nome do documento, como aparece no título da página e nos links. */
  readonly title: string;
  /** Versão vigente: a data do texto, `AAAA-MM-DD`. */
  readonly version: string;
}

export const LEGAL_DOCUMENTS = {
  terms: { path: '/termos', title: 'Termos de uso', version: '2026-12-12' },
  privacy: { path: '/privacidade', title: 'Política de privacidade', version: '2026-12-10' },
  dpa: { path: '/dpa', title: 'Acordo de tratamento de dados (DPA)', version: '2026-12-12' },
  refund: { path: '/reembolso', title: 'Política de reembolso', version: '2026-12-12' },
} as const satisfies Record<LegalDocumentId, LegalDocumentInfo>;

/**
 * Versão que o clickwrap grava (cadastro e checkout). Quem aceitou outra versão é pedido a aceitar
 * de novo.
 */
export const CURRENT_TERMS_VERSION: string = LEGAL_DOCUMENTS.terms.version;
