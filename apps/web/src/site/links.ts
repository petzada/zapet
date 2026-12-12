// Para onde cada link do site leva. Um destino que ainda não existe fica `undefined`
// e o item aparece como texto, sem link quebrado. Cada um entra na fatia que cria a página.
// As páginas legais vêm de `LEGAL_DOCUMENTS` (`@zapet/contracts`), o mesmo lugar da versão.

import { LEGAL_DOCUMENTS } from '@zapet/contracts';

/** Id do formulário do topo; o campo de e-mail é `<id>-email`. */
export const WAITLIST_ID = 'lista';
export const WAITLIST_FIELD_ID = `${WAITLIST_ID}-email`;

export const LINKS: {
  how: string;
  pricing: string;
  waitlist: string;
  privacy: string;
  docs: string | undefined;
  terms: string;
  dpa: string;
  refund: string;
  contact: string | undefined;
} = {
  how: '#como',
  pricing: '#precos',
  waitlist: `#${WAITLIST_ID}`,
  /** Política de privacidade (F1-06). */
  privacy: LEGAL_DOCUMENTS.privacy.path,
  /** A doc (docs.<domínio>) chega na F5-05. */
  docs: undefined,
  /** Termos de uso, DPA e política de reembolso (F4-09). */
  terms: LEGAL_DOCUMENTS.terms.path,
  dpa: LEGAL_DOCUMENTS.dpa.path,
  refund: LEGAL_DOCUMENTS.refund.path,
  /** Sem canal de contato definido ainda; o chat vendedor chega na F6-04. */
  contact: undefined,
};
