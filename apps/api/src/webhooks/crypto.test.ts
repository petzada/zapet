import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  decryptSecret,
  encryptSecret,
  generateSecret,
  secretPrefix,
  signWebhook,
  verifyWebhookSignature,
} from './crypto.js';

const MASTER = 'k'.repeat(48);
const CONTEXT = {
  tenantId: '11111111-1111-4111-8111-111111111111',
  endpointId: '22222222-2222-4222-8222-222222222222',
};

describe('segredo e assinatura do webhook (D-24)', () => {
  it('gera segredos whsec_ aleatórios com prefixo visível curto', () => {
    const a = generateSecret();
    const b = generateSecret();
    expect(a).toMatch(/^whsec_[A-Za-z0-9_-]{43}$/);
    expect(a).not.toBe(b);
    expect(secretPrefix(a)).toBe(a.slice(0, 10));
  });

  it('cifra com AES-GCM amarrado ao endpoint: abre só com a mesma chave e o mesmo contexto', async () => {
    const secret = generateSecret();
    const sealed = await encryptSecret(MASTER, secret, CONTEXT);
    expect(sealed).toMatch(/^v1:/);
    expect(sealed).not.toContain(secret);
    expect(await decryptSecret(MASTER, sealed, CONTEXT)).toBe(secret);
    await expect(
      decryptSecret(MASTER, sealed, { ...CONTEXT, endpointId: crypto.randomUUID() }),
    ).rejects.toThrow();
    await expect(decryptSecret('x'.repeat(48), sealed, CONTEXT)).rejects.toThrow();
    await expect(encryptSecret('curta', secret, CONTEXT)).rejects.toThrow();
  });

  it('assina t=<unix>,v1=<hmac hex> sobre "<t>.<corpo>", igual ao HMAC do Node', async () => {
    const secret = generateSecret();
    const body = JSON.stringify({ id: 'evt_1', type: 'message.received', texto: 'olá' });
    const header = await signWebhook(secret, body, 1_765_000_000);
    const expected = createHmac('sha256', secret).update(`1765000000.${body}`).digest('hex');
    expect(header).toBe(`t=1765000000,v1=${expected}`);
    expect(header).toMatch(/^t=\d+,v1=[0-9a-f]{64}$/);
  });

  it('verifica: aceita a assinatura certa e recusa corpo, segredo, formato ou t fora da tolerância', async () => {
    const secret = generateSecret();
    const body = '{"id":"evt_1"}';
    const header = await signWebhook(secret, body, 1_000);
    expect(await verifyWebhookSignature(secret, header, body, { nowSeconds: 1_100 })).toBe(true);
    expect(await verifyWebhookSignature(secret, header, `${body} `, { nowSeconds: 1_100 })).toBe(
      false,
    );
    expect(
      await verifyWebhookSignature(generateSecret(), header, body, { nowSeconds: 1_100 }),
    ).toBe(false);
    expect(await verifyWebhookSignature(secret, 'v1=abc', body, { nowSeconds: 1_100 })).toBe(false);
    // Replay: o mesmo corpo e assinatura 10 minutos depois.
    expect(await verifyWebhookSignature(secret, header, body, { nowSeconds: 1_600 })).toBe(false);
  });
});
