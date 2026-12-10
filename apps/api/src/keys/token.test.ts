import { describe, expect, it } from 'vitest';
import { generateApiKey, hashApiKey, parseApiKey, SECRET_LENGTH } from './token.js';

describe('formato das API keys (D-18, D-57)', () => {
  it('gera zp_<modo>_ + 32 caracteres base62, com prefixo visível de 4 e hash SHA-256', async () => {
    for (const mode of ['test', 'live'] as const) {
      const generated = await generateApiKey(mode);
      expect(generated.key).toMatch(new RegExp(`^zp_${mode}_[0-9A-Za-z]{${SECRET_LENGTH}}$`));
      expect(generated.prefix).toBe(generated.key.slice(0, `zp_${mode}_`.length + 4));
      expect(generated.hash).toMatch(/^[0-9a-f]{64}$/);
      expect(generated.hash).toBe(await hashApiKey(generated.key));
      expect(parseApiKey(generated.key)).toBe(mode);
    }
  });

  it('cada key é nova', async () => {
    const keys = await Promise.all(Array.from({ length: 200 }, () => generateApiKey('test')));
    expect(new Set(keys.map((k) => k.key)).size).toBe(keys.length);
    expect(new Set(keys.map((k) => k.hash)).size).toBe(keys.length);
  });

  it('hash conhecido (SHA-256 em hex minúsculo)', async () => {
    expect(await hashApiKey('abc')).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    );
  });

  it('recusa o que não tem o formato de uma key do Zapet', () => {
    const body = 'A'.repeat(SECRET_LENGTH);
    expect(parseApiKey(`zp_live_${body}`)).toBe('live');
    for (const raw of [
      '',
      `zp_prod_${body}`,
      `zp_live_${body}A`,
      `zp_live_${body.slice(1)}`,
      `ZP_LIVE_${body}`,
      `zp_live_${body.slice(1)}-`,
      ` zp_live_${body}`,
      `sk_live_${body}`,
    ]) {
      expect(parseApiKey(raw), raw).toBeNull();
    }
  });
});
