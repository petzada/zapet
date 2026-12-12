// Só para testes: catálogos da flag `signup.open` (F2-14) com o cadastro aberto ou fechado.
// Os testes de outras fatias, que criam contas à vontade, usam o cadastro aberto.
import type { SignupFlagDefinitions } from './gate.js';

export const OPEN_SIGNUP_FLAGS = {
  'signup.open': { description: 'Teste: cadastro aberto.', rollout: { mode: 'on' } },
} as const satisfies SignupFlagDefinitions;

export const CLOSED_SIGNUP_FLAGS = {
  'signup.open': { description: 'Teste: cadastro fechado.', rollout: { mode: 'off' } },
} as const satisfies SignupFlagDefinitions;
