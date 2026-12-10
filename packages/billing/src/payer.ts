// Dados do titular: validação antes de chegar ao gateway e normalização de texto.
// Portado de `garimpo/shared/pagamento/abacatepay` (D-127), com CNPJ (cliente do Zapet é empresa).
import { GatewayError } from './errors.js';
import type { Payer } from './types.js';

export function onlyDigits(value: string): string {
  return value.replace(/\D/g, '');
}

/** CPF com dígitos verificadores corretos. */
export function isValidCpf(value: string): boolean {
  const cpf = onlyDigits(value);
  if (cpf.length !== 11 || /^(\d)\1{10}$/.test(cpf)) return false;
  const digit = (upTo: number) => {
    let sum = 0;
    for (let i = 0; i < upTo; i++) sum += Number(cpf[i]) * (upTo + 1 - i);
    const rest = (sum * 10) % 11;
    return rest === 10 ? 0 : rest;
  };
  return digit(9) === Number(cpf[9]) && digit(10) === Number(cpf[10]);
}

/** CNPJ numérico com dígitos verificadores corretos. */
export function isValidCnpj(value: string): boolean {
  const cnpj = onlyDigits(value);
  if (cnpj.length !== 14 || /^(\d)\1{13}$/.test(cnpj)) return false;
  const digit = (upTo: number) => {
    const weights =
      upTo === 12 ? [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2] : [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2];
    let sum = 0;
    for (let i = 0; i < upTo; i++) sum += Number(cnpj[i]) * (weights[i] ?? 0);
    const rest = sum % 11;
    return rest < 2 ? 0 : 11 - rest;
  };
  return digit(12) === Number(cnpj[12]) && digit(13) === Number(cnpj[13]);
}

/** Celular brasileiro com DDD (10 ou 11 dígitos), com ou sem o 55. Devolve só os dígitos. */
export function normalizeCellphone(value: string): string | null {
  let digits = onlyDigits(value);
  if ((digits.length === 12 || digits.length === 13) && digits.startsWith('55')) {
    digits = digits.slice(2);
  }
  return digits.length === 10 || digits.length === 11 ? digits : null;
}

/**
 * O AbacatePay recusa caracteres tipográficos em textos ("Disallowed character", D-127).
 * Normaliza antes de enviar.
 */
export function sanitizeText(value: string): string {
  return value
    .replace(/[‒-―−]/g, '-')
    .replace(/[‘’‚′]/g, "'")
    .replace(/[“”„″]/g, '"')
    .replace(/…/g, '...')
    .replace(/[   ]/g, ' ')
    .replace(/[​-‍﻿]/g, '')
    .trim();
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * Valida e normaliza o titular. Lança `GatewayError` `invalid_input` (nada foi enviado). A
 * mensagem diz qual campo falhou, nunca o valor.
 */
export function normalizePayer(payer: Payer): Payer {
  const name = sanitizeText(payer.name).slice(0, 150);
  if (name.length < 2) throw new GatewayError('invalid_input', 'Nome do titular ausente.');
  const email = payer.email.trim();
  if (!EMAIL.test(email)) throw new GatewayError('invalid_input', 'E-mail do titular inválido.');
  const taxId = onlyDigits(payer.taxId);
  if (!isValidCpf(taxId) && !isValidCnpj(taxId)) {
    throw new GatewayError('invalid_input', 'CPF ou CNPJ do titular inválido.');
  }
  const cellphone = normalizeCellphone(payer.cellphone);
  if (!cellphone) throw new GatewayError('invalid_input', 'Celular do titular inválido.');
  return { name, email, taxId, cellphone };
}
