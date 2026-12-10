// Normalização do `to` do envio (D-19): telefone em qualquer formato ou `chat_id`.
//
// Regras do telefone:
// - Com `+` (ou `00`) na frente: DDI explícito, número internacional em E.164.
// - 10 ou 11 dígitos: Brasil, com DDD. Com 11, o número começa com 9 (celular).
// - `0` + DDD + número (`011 99999-9999`): prefixo de discagem do Brasil, o `0` sai.
// - 12 ou 13 dígitos começando com `55`: Brasil com DDI, sem o `+`.
// - Qualquer outra coisa é ambígua e vira `422 invalid_phone` com um `hint` do que corrigir.
//
// O texto da entrada pode voltar no `detail` da resposta (é do próprio cliente), mas nunca vai
// para log (PLANO §1.2 regra 5).
import { isE164 } from '@zapet/provider';
import { ApiError } from '../errors.js';

export type NormalizedRecipient =
  | { readonly kind: 'phone'; readonly phone: string }
  | { readonly kind: 'chat'; readonly chatId: string };

/** DDDs válidos do Brasil (Anatel). */
const BRAZIL_AREA_CODES = new Set([
  11, 12, 13, 14, 15, 16, 17, 18, 19, 21, 22, 24, 27, 28, 31, 32, 33, 34, 35, 37, 38, 41, 42, 43,
  44, 45, 46, 47, 48, 49, 51, 53, 54, 55, 61, 62, 63, 64, 65, 66, 67, 68, 69, 71, 73, 74, 75, 77,
  79, 81, 82, 83, 84, 85, 86, 87, 88, 89, 91, 92, 93, 94, 95, 96, 97, 98, 99,
]);

const CHAT_ID_RE = /^chat_[A-Za-z0-9]+$/;
/** Separadores aceitos num telefone digitado por gente. */
const SEPARATORS_RE = /[\s().\-/]/g;
const MAX_INPUT_LENGTH = 64;

const HINT_FORMAT = 'Use DDD + número, ex.: 11 99999-9999, ou +DDI para outros países.';
const HINT_MISSING_AREA = 'Faltou o DDD. Use DDD + número, ex.: 11 99999-9999.';

/** `to` do envio: `chat_...` ou telefone normalizado para E.164. */
export function normalizeRecipient(raw: unknown): NormalizedRecipient {
  if (typeof raw !== 'string' || raw.trim() === '') {
    throw new ApiError('validation_failed', {
      detail: 'O campo `to` é obrigatório.',
      hint: 'Envie `to` com o telefone (ex.: "11 99999-9999") ou um `chat_id` recebido num evento.',
    });
  }
  const value = raw.trim();
  if (value.startsWith('chat_')) {
    if (!CHAT_ID_RE.test(value)) {
      throw new ApiError('validation_failed', {
        detail: 'O `chat_id` em `to` está malformado.',
        hint: 'Copie o `chat_id` exatamente como veio no evento, ex.: chat_5V8kQ2.',
      });
    }
    return { kind: 'chat', chatId: value };
  }
  return { kind: 'phone', phone: normalizePhone(value) };
}

/** Telefone em qualquer formato (D-19) → E.164, ou `422 invalid_phone` com `hint`. */
export function normalizePhone(raw: string): string {
  const value = raw.trim();
  const shown = value.length > MAX_INPUT_LENGTH ? `${value.slice(0, MAX_INPUT_LENGTH)}…` : value;
  const compact = value.replace(SEPARATORS_RE, '');

  let international = false;
  let digits = compact;
  if (digits.startsWith('+')) {
    international = true;
    digits = digits.slice(1);
  } else if (digits.startsWith('00')) {
    international = true;
    digits = digits.slice(2);
  }
  if (!/^\d+$/.test(digits)) {
    throw invalidPhone(`"${shown}" não parece um telefone.`, HINT_FORMAT);
  }

  if (international) {
    const phone = `+${digits}`;
    if (!isE164(phone)) {
      throw invalidPhone(
        `"${shown}" não é um número internacional válido.`,
        'Depois do + vem o DDI e o número, de 8 a 15 dígitos, ex.: +55 11 99999-9999.',
      );
    }
    if (digits.startsWith('55')) return brazil(digits.slice(2), shown);
    return phone;
  }

  if (digits.length === 10 || digits.length === 11) return brazil(digits, shown);
  if (digits.startsWith('0') && (digits.length === 11 || digits.length === 12)) {
    return brazil(digits.slice(1), shown);
  }
  if ((digits.length === 12 || digits.length === 13) && digits.startsWith('55')) {
    return brazil(digits.slice(2), shown);
  }
  if (digits.length === 8 || digits.length === 9) {
    throw invalidPhone(`"${shown}" não tem DDD.`, HINT_MISSING_AREA);
  }
  throw invalidPhone(`"${shown}" não parece um telefone.`, HINT_FORMAT);
}

/** DDD + número do Brasil (10 ou 11 dígitos) → `+55...`. */
function brazil(national: string, shown: string): string {
  if (national.length !== 10 && national.length !== 11) {
    throw invalidPhone(`"${shown}" não é um número do Brasil válido.`, HINT_FORMAT);
  }
  const areaCode = Number(national.slice(0, 2));
  if (!BRAZIL_AREA_CODES.has(areaCode)) {
    throw invalidPhone(
      `"${shown}" tem um DDD que não existe (${national.slice(0, 2)}).`,
      'Confira o DDD, ex.: 11 para São Paulo, 21 para o Rio de Janeiro.',
    );
  }
  const subscriber = national.slice(2);
  if (subscriber.length === 9 && !subscriber.startsWith('9')) {
    throw invalidPhone(
      `"${shown}" tem 11 dígitos, mas celular com 9 dígitos começa com 9.`,
      'Confira o número: DDD + 9 + 8 dígitos, ex.: 11 99999-9999.',
    );
  }
  if (subscriber.startsWith('0') || subscriber.startsWith('1')) {
    throw invalidPhone(`"${shown}" não é um número do Brasil válido.`, HINT_FORMAT);
  }
  return `+55${national}`;
}

function invalidPhone(detail: string, hint: string): ApiError {
  return new ApiError('invalid_phone', { detail, hint });
}
