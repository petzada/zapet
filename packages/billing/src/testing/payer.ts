// Titular sintético para testes: nenhum dado de pessoa real (repositório público, D-110).
import type { PixPayer } from '../pix.js';
import type { Payer } from '../types.js';

/** Completa 9 dígitos com os verificadores de CPF. */
export function syntheticCpf(base9: string): string {
  const digits = base9.split('').map(Number);
  for (const size of [9, 10]) {
    let sum = 0;
    for (let i = 0; i < size; i++) sum += (digits[i] ?? 0) * (size + 1 - i);
    const rest = (sum * 10) % 11;
    digits.push(rest === 10 ? 0 : rest);
  }
  return digits.join('');
}

export const SYNTHETIC_PAYER: Payer = {
  name: 'Titular de Teste Zapet',
  email: 'contrato@example.com',
  taxId: syntheticCpf('123456789'),
  cellphone: '11999990000',
};

/** O mesmo titular sintético com endereço (o Pix Automático exige). Endereço de um marco público. */
export const SYNTHETIC_PIX_PAYER: PixPayer = {
  ...SYNTHETIC_PAYER,
  address: {
    zipcode: '01001000',
    street: 'Praça da Sé',
    number: 's/n',
    neighborhood: 'Sé',
    city: 'São Paulo',
    state: 'SP',
  },
};
