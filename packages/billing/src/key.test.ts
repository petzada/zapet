import { describe, expect, it } from 'vitest';
import {
  chargeKey,
  correlationIdFor,
  GatewayError,
  isValidCnpj,
  isValidCpf,
  keyFromCorrelationId,
  keyFromMetadata,
  METADATA_MARK,
  markOf,
  markOfCorrelationId,
  metadataFor,
  normalizeCellphone,
  normalizePayer,
  parseChargeKey,
  randomChargeKey,
  sanitizeText,
} from './index.js';
import { SYNTHETIC_PAYER, syntheticCpf } from './testing/payer.js';

describe('chave da cobrança', () => {
  it('monta e lê a chave com a marca zapet_cobranca (D-126)', () => {
    const key = chargeKey({ purpose: 'monthly', ref: 'sub_1', attempt: '2027-01:2' });
    expect(key).toBe('zapet:monthly:sub_1:2027-01:2');
    expect(parseChargeKey(key)).toEqual({ purpose: 'monthly', ref: 'sub_1', attempt: '2027-01:2' });
    expect(metadataFor(key)).toEqual({ zapet_cobranca: key });
    expect(METADATA_MARK).toBe('zapet_cobranca');
  });

  it('chaves aleatórias são distintas', () => {
    expect(randomChargeKey('validation', 'sub_1')).not.toBe(randomChargeKey('validation', 'sub_1'));
  });

  it('recusa partes fora do formato', () => {
    expect(() => chargeKey({ purpose: 'monthly', ref: 'a:b', attempt: '1' })).toThrow(GatewayError);
    expect(() => chargeKey({ purpose: 'monthly', ref: 'sub', attempt: '' })).toThrow(GatewayError);
    expect(() => chargeKey({ purpose: 'pix' as never, ref: 'sub', attempt: '1' })).toThrow(
      GatewayError,
    );
    expect(() => metadataFor('cartao:x:adesao:y')).toThrow(GatewayError);
    expect(parseChargeKey('cartao:x:adesao:y')).toBeNull();
    expect(parseChargeKey('zapet:monthly:sub')).toBeNull();
  });

  it('classifica a metadata de webhooks', () => {
    const key = randomChargeKey('extra', 'sub_1');
    expect(markOf({ zapet_cobranca: key })).toBe('ours');
    expect(markOf({ garimpo_cobranca: 'cartao:1:adesao:2' })).toBe('foreign');
    expect(markOf({ zapet_cobranca: 'forjada' })).toBe('foreign');
    expect(markOf({})).toBe('absent');
    expect(markOf(null)).toBe('absent');
    expect(markOf('texto')).toBe('absent');
    expect(keyFromMetadata({ zapet_cobranca: key })).toBe(key);
    expect(keyFromMetadata({ zapet_cobranca: 1 })).toBeNull();
  });
});

describe('titular', () => {
  it('valida CPF e CNPJ pelos dígitos verificadores', () => {
    expect(isValidCpf(syntheticCpf('123456789'))).toBe(true);
    expect(isValidCpf('123.456.789-00')).toBe(false);
    expect(isValidCpf('111.111.111-11')).toBe(false);
    expect(isValidCnpj('11.222.333/0001-81')).toBe(true);
    expect(isValidCnpj('11.222.333/0001-80')).toBe(false);
    expect(isValidCnpj('00000000000000')).toBe(false);
  });

  it('normaliza celular com e sem 55', () => {
    expect(normalizeCellphone('+55 (11) 99999-0000')).toBe('11999990000');
    expect(normalizeCellphone('(11) 3333-4444')).toBe('1133334444');
    expect(normalizeCellphone('999')).toBeNull();
  });

  it('troca caracteres tipográficos que o AbacatePay recusa', () => {
    expect(sanitizeText('“Plano” — Pro… ’x’​')).toBe('"Plano" - Pro... \'x\'');
  });

  it('normalizePayer só deixa dígitos e diz qual campo falhou, sem o valor', () => {
    expect(
      normalizePayer({ ...SYNTHETIC_PAYER, taxId: '123.456.789-09', cellphone: '(11) 99999-0000' }),
    ).toEqual({ ...SYNTHETIC_PAYER, taxId: '12345678909', cellphone: '11999990000' });
    for (const [field, value] of [
      ['name', ' '],
      ['email', 'sem-arroba'],
      ['taxId', '12345678900'],
      ['cellphone', '12'],
    ] as const) {
      const error = (() => {
        try {
          normalizePayer({ ...SYNTHETIC_PAYER, [field]: value });
        } catch (e) {
          return e as GatewayError;
        }
        return undefined;
      })();
      expect(error?.kind).toBe('invalid_input');
      expect(error?.message).not.toContain(value.trim() || '#');
    }
  });
});

describe('marca da Woovi no correlationID (D-126)', () => {
  it('a chave vira zapet-... e volta igual', () => {
    const key = chargeKey({ purpose: 'monthly', ref: 'sub_1', attempt: '2027-01:2' });
    const correlationId = correlationIdFor(key);
    expect(correlationId).toBe('zapet-monthly:sub_1:2027-01:2');
    expect(keyFromCorrelationId(correlationId)).toBe(key);
    expect(markOfCorrelationId(correlationId)).toBe('ours');
  });

  it('o que não tem o prefixo, ou não forma uma chave, é de outro sistema', () => {
    expect(markOfCorrelationId('garimpo-conta-1')).toBe('foreign');
    expect(markOfCorrelationId('zapet-inventado')).toBe('foreign');
    expect(markOfCorrelationId('')).toBe('absent');
    expect(markOfCorrelationId(undefined)).toBe('absent');
    expect(keyFromCorrelationId('zapet-inventado')).toBeNull();
    expect(() => correlationIdFor('garimpo:cartao:x')).toThrow(GatewayError);
  });
});
