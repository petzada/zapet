import { describe, expect, it } from 'vitest';
import { emailProblem, submitWaitlist } from './waitlist.ts';

describe('emailProblem', () => {
  it('aceita e-mails certos, com espaço sobrando nas pontas', () => {
    expect(emailProblem('pessoa@exemplo.com.br')).toBeNull();
    expect(emailProblem('  pessoa.nome+tag@sub.exemplo.com  ')).toBeNull();
  });

  it('diz o que falta, em vez de só "inválido"', () => {
    expect(emailProblem('')).toBe('empty');
    expect(emailProblem('   ')).toBe('empty');
    expect(emailProblem('pessoa')).toBe('no-at');
    expect(emailProblem('@exemplo.com')).toBe('no-name');
    expect(emailProblem('pessoa@')).toBe('no-domain');
    expect(emailProblem('pessoa@.com')).toBe('no-domain');
    expect(emailProblem('pessoa@exemplo')).toBe('no-ending');
    expect(emailProblem('pessoa@exemplo.')).toBe('no-ending');
    expect(emailProblem('pessoa@exemplo.c')).toBe('no-ending');
  });

  it('recusa espaço no meio, dois @ e símbolo no domínio', () => {
    expect(emailProblem('pes soa@exemplo.com')).toBe('invalid');
    expect(emailProblem('pessoa@@exemplo.com')).toBe('invalid');
    expect(emailProblem('pessoa@exem_plo.com')).toBe('invalid');
  });
});

describe('submitWaitlist (antes da F1-04)', () => {
  it('não finge sucesso: nada é gravado, então responde falha', async () => {
    await expect(submitWaitlist('pessoa@exemplo.com')).resolves.toEqual({ status: 'failed' });
  });
});
