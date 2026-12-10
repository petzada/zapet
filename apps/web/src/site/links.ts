// Para onde cada link do site leva. Um destino que ainda não existe fica `undefined`
// e o item aparece como texto, sem link quebrado. Cada um entra na fatia que cria a página.

/** Id do formulário do topo; o campo de e-mail é `<id>-email`. */
export const WAITLIST_ID = 'lista';
export const WAITLIST_FIELD_ID = `${WAITLIST_ID}-email`;

export const LINKS: {
  how: string;
  pricing: string;
  waitlist: string;
  privacy: string;
  docs: string | undefined;
  terms: string | undefined;
  contact: string | undefined;
} = {
  how: '#como',
  pricing: '#precos',
  waitlist: `#${WAITLIST_ID}`,
  /** A página chega na F1-06, antes do site ir ao ar (F1-05). */
  privacy: '/privacidade',
  /** A doc (docs.<domínio>) chega na F5-05. */
  docs: undefined,
  /** Termos de uso chegam na F4-09. */
  terms: undefined,
  /** Sem canal de contato definido ainda; o chat vendedor chega na F6-04. */
  contact: undefined,
};
