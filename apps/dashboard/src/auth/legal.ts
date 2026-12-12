// Versões dos textos que a Entrada manda aceitar (F2-16). Ponto único do painel: as rotas de
// cadastro (`/auth/signup/*`) recusam outra versão, então elas têm de bater com as da API.
//
// TROCA PENDENTE: quando o PR #145 (F4-09) entrar, a versão dos termos passa a morar em
// `@zapet/contracts` (`packages/contracts/src/legal.ts`, `CURRENT_TERMS_VERSION`) e sobe para
// `2026-12-12`. Aí esta linha vira
//   export { CURRENT_TERMS_VERSION as SIGNUP_TERMS_VERSION } from '@zapet/contracts';
// e o teste "contrato com a API" de `beta.test.tsx` deixa de ler `apps/api/src/auth/terms.ts`.
// Até lá, o teste confere que a cópia é a vigente na API e quebra se as duas se separarem.

/** Versão dos termos aceitos no cadastro pelo convite: `CURRENT_TERMS_VERSION` da API. */
export const SIGNUP_TERMS_VERSION = '2026-12-10';

/**
 * Versão do texto de aceite do "Pedir convite": `WAITLIST_CONSENT_VERSION` de
 * `apps/api/src/waitlist/routes.ts` (a mesma lista de espera do site). Muda junto com o texto.
 */
export const INVITE_CONSENT_VERSION = '2026-12-10';
