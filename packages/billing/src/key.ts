// Chave da cobrança e marca do Zapet em `metadata` (D-126, D-127).
//
// A conta do AbacatePay é a mesma do Garimpo, e o AbacatePay manda todo evento da conta para todo
// webhook cadastrado. Toda cobrança do Zapet leva `metadata.zapet_cobranca = <chave>`; o que não
// tem a marca é de outro sistema e é descartado.
//
// A chave também é a idempotência: o AbacatePay ignora `externalId` no cartão, então a chave é
// gravada antes do envio e uma resposta perdida é conciliada pela listagem (`findChargesByKey`).
// Uma chave = uma tentativa. Nova tentativa (régua D0, D1, D2) = chave nova.
import { GatewayError } from './errors.js';
import type { WebhookMark } from './types.js';

/** Campo de `metadata` com a chave do Zapet. */
export const METADATA_MARK = 'zapet_cobranca';

/**
 * Para que serve a cobrança.
 * - `validation`: R$ 1,00 estornado na hora, no início do trial (D-114).
 * - `monthly`: mensalidade.
 * - `extra`: extra comprado no meio do ciclo (D-86).
 * - `upgrade`: diferença do upgrade, cobrada na hora.
 */
export type ChargePurpose = 'validation' | 'monthly' | 'extra' | 'upgrade';

export const CHARGE_PURPOSES: readonly ChargePurpose[] = [
  'validation',
  'monthly',
  'extra',
  'upgrade',
];

const PREFIX = 'zapet';
const REF = /^[A-Za-z0-9_-]{1,64}$/;
const ATTEMPT = /^[A-Za-z0-9_.:-]{1,100}$/;

export interface ChargeKeyParts {
  readonly purpose: ChargePurpose;
  /** Dono da cobrança no Zapet (a assinatura ou o tenant). Sem dado pessoal. */
  readonly ref: string;
  /**
   * O que distingue esta tentativa: o período e o número da tentativa na mensalidade
   * (`2027-01:1`), ou um id aleatório na cobrança com o cliente presente.
   */
  readonly attempt: string;
}

/** `zapet:<purpose>:<ref>:<attempt>`. Lança `invalid_input` se uma parte não cabe no formato. */
export function chargeKey(parts: ChargeKeyParts): string {
  if (!CHARGE_PURPOSES.includes(parts.purpose)) {
    throw new GatewayError('invalid_input', 'Finalidade de cobrança desconhecida.');
  }
  if (!REF.test(parts.ref))
    throw new GatewayError('invalid_input', 'Referência da cobrança inválida.');
  if (!ATTEMPT.test(parts.attempt)) {
    throw new GatewayError('invalid_input', 'Tentativa da cobrança inválida.');
  }
  return `${PREFIX}:${parts.purpose}:${parts.ref}:${parts.attempt}`;
}

/** Chave nova com tentativa aleatória (cobrança com o cliente presente). */
export function randomChargeKey(purpose: ChargePurpose, ref: string): string {
  return chargeKey({ purpose, ref, attempt: crypto.randomUUID() });
}

export function parseChargeKey(key: string): ChargeKeyParts | null {
  const [prefix, purpose, ref, ...rest] = key.split(':');
  const attempt = rest.join(':');
  if (prefix !== PREFIX || !purpose || !ref || !attempt) return null;
  if (!(CHARGE_PURPOSES as readonly string[]).includes(purpose)) return null;
  if (!REF.test(ref) || !ATTEMPT.test(attempt)) return null;
  return { purpose: purpose as ChargePurpose, ref, attempt };
}

/** A chave do Zapet em `metadata`, ou `null` se não há marca válida. */
export function keyFromMetadata(metadata: unknown): string | null {
  if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) return null;
  const value = (metadata as Record<string, unknown>)[METADATA_MARK];
  return typeof value === 'string' && parseChargeKey(value) ? value : null;
}

/** Classifica a `metadata` de um corpo de webhook (D-126). */
export function markOf(metadata: unknown): WebhookMark {
  if (keyFromMetadata(metadata)) return 'ours';
  if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) return 'absent';
  return Object.keys(metadata).length === 0 ? 'absent' : 'foreign';
}

/** `metadata` que vai em toda cobrança do Zapet. */
export function metadataFor(key: string): Record<string, string> {
  if (!parseChargeKey(key)) {
    throw new GatewayError('invalid_input', 'Chave de cobrança fora do formato do Zapet.');
  }
  return { [METADATA_MARK]: key };
}

// ------------------------------------------------------------------------------------------------
// Woovi: a marca vai no `correlationID` (D-126)
// ------------------------------------------------------------------------------------------------

/** Prefixo do `correlationID` de tudo que o Zapet cria na Woovi (cobrança, mandato, reembolso). */
export const CORRELATION_PREFIX = 'zapet-';

/**
 * `correlationID` da Woovi para uma chave: `zapet:monthly:sub_1:x` vira `zapet-monthly:sub_1:x`.
 * Lança `invalid_input` se a chave não é do Zapet (nada sai sem a marca).
 */
export function correlationIdFor(key: string): string {
  if (!parseChargeKey(key)) {
    throw new GatewayError('invalid_input', 'Chave de cobrança fora do formato do Zapet.');
  }
  return `${CORRELATION_PREFIX}${key.slice(PREFIX.length + 1)}`;
}

/** A chave do Zapet num `correlationID` da Woovi, ou `null` se não é do Zapet. */
export function keyFromCorrelationId(correlationId: unknown): string | null {
  if (typeof correlationId !== 'string' || !correlationId.startsWith(CORRELATION_PREFIX)) {
    return null;
  }
  const key = `${PREFIX}:${correlationId.slice(CORRELATION_PREFIX.length)}`;
  return parseChargeKey(key) ? key : null;
}

/** Classifica o `correlationID` de um corpo de webhook da Woovi (D-126). */
export function markOfCorrelationId(correlationId: unknown): WebhookMark {
  if (typeof correlationId !== 'string' || !correlationId) return 'absent';
  return keyFromCorrelationId(correlationId) ? 'ours' : 'foreign';
}
