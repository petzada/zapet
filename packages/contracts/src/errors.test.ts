import { describe, expect, it } from 'vitest';
import { buildProblem, ERROR_CATALOG, ERROR_CODES, isErrorCode, problemTypeUrl } from './errors.js';
import { createValidator } from './test-helpers.js';

const validateProblem = createValidator().schema('Problem');

describe('catálogo de erros', () => {
  it('tem exatamente os `code` do enum da OpenAPI', () => {
    expect(Object.keys(ERROR_CATALOG).sort()).toEqual([...ERROR_CODES].sort());
  });

  it('cobre os erros já decididos na spec', () => {
    expect(ERROR_CODES).toEqual(
      expect.arrayContaining([
        'invalid_phone',
        'instance_disconnected',
        'instance_mode_mismatch',
        'idempotency_key_reused',
        'payment_required',
        'quota_exceeded',
        'account_suspended',
        'browser_requests_blocked',
        'rate_limited',
        'provider_unavailable',
      ]),
    );
  });

  it.each(ERROR_CODES)('buildProblem(%s) gera um problem+json válido', (code) => {
    const problem = buildProblem({
      code,
      detail: 'Detalhe de teste.',
      instance: '/v1/health',
      request_id: 'req_test1',
      hint: 'Dica de teste.',
    });
    expect(validateProblem(problem)).toBe(true);
    expect(problem.type).toBe(problemTypeUrl(code));
    expect(problem.status).toBe(ERROR_CATALOG[code].status);
  });

  it('buildProblem só inclui hint e retry_after quando informados', () => {
    const problem = buildProblem({
      code: 'rate_limited',
      detail: 'x',
      instance: '/v1/health',
      request_id: 'req_1',
    });
    expect(problem).not.toHaveProperty('hint');
    expect(problem).not.toHaveProperty('retry_after');
    expect(
      buildProblem({
        code: 'rate_limited',
        detail: 'x',
        instance: '/v1/health',
        request_id: 'req_1',
        retry_after: 1,
      }).retry_after,
    ).toBe(1);
  });

  it('isErrorCode reconhece só o catálogo', () => {
    expect(isErrorCode('invalid_phone')).toBe(true);
    expect(isErrorCode('toString')).toBe(false);
    expect(isErrorCode('unknown_code')).toBe(false);
    expect(isErrorCode(42)).toBe(false);
  });
});
