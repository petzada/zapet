import { describe, expect, it } from 'vitest';
import { fakeSiteverify } from './testing/siteverify.js';
import {
  TURNSTILE_TEST_SECRET_FAIL,
  TURNSTILE_TEST_SECRET_PASS,
  TURNSTILE_TEST_TOKEN,
  verifyTurnstile,
} from './turnstile.js';

describe('verifyTurnstile (D-101)', () => {
  it('aprova o token confirmado pelo siteverify e manda o IP', async () => {
    const fetch = fakeSiteverify();
    expect(
      await verifyTurnstile({
        secret: TURNSTILE_TEST_SECRET_PASS,
        token: TURNSTILE_TEST_TOKEN,
        remoteIp: '192.0.2.1',
        fetch,
      }),
    ).toBe(true);
    expect(fetch.calls[0]?.get('remoteip')).toBe('192.0.2.1');
  });

  it('recusa com o secret de teste que sempre falha', async () => {
    const fetch = fakeSiteverify();
    expect(
      await verifyTurnstile({
        secret: TURNSTILE_TEST_SECRET_FAIL,
        token: TURNSTILE_TEST_TOKEN,
        fetch,
      }),
    ).toBe(false);
  });

  it('falha fechada: sem token, token enorme, erro de rede ou resposta não 2xx', async () => {
    const base = { secret: TURNSTILE_TEST_SECRET_PASS, fetch: fakeSiteverify() };
    expect(await verifyTurnstile({ ...base, token: undefined })).toBe(false);
    expect(await verifyTurnstile({ ...base, token: '   ' })).toBe(false);
    expect(await verifyTurnstile({ ...base, token: 'x'.repeat(2049) })).toBe(false);
    const offline = async () => {
      throw new TypeError('rede fora');
    };
    expect(await verifyTurnstile({ ...base, token: TURNSTILE_TEST_TOKEN, fetch: offline })).toBe(
      false,
    );
    const broken = async () => new Response('erro', { status: 500 });
    expect(await verifyTurnstile({ ...base, token: TURNSTILE_TEST_TOKEN, fetch: broken })).toBe(
      false,
    );
  });
});
