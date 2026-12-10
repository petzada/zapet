// A verificação do SDK é provada contra a implementação que assina as entregas de verdade
// (apps/api/src/webhooks/crypto.ts), só importada aqui no teste: o pacote publicado não a usa.
import { describe, expect, it, vi } from 'vitest';
import { ZapetWebhookVerificationError } from './errors.js';
import { Webhooks, Zapet } from './index.js';

/** O que o teste usa de apps/api/src/webhooks/crypto.ts (tipado aqui: o tsconfig do SDK não
 * compila o Worker, que usa os tipos da Cloudflare). */
interface ServerCrypto {
  generateSecret(): string;
  signWebhook(secret: string, body: string, timestampSeconds: number): Promise<string>;
  verifyWebhookSignature(
    secret: string,
    header: string | null | undefined,
    body: string,
    options?: { nowSeconds?: number },
  ): Promise<boolean>;
}
const SERVER_CRYPTO = new URL('../../../apps/api/src/webhooks/crypto.ts', import.meta.url).href;
const { generateSecret, signWebhook, verifyWebhookSignature } = (await import(
  /* @vite-ignore */ SERVER_CRYPTO
)) as ServerCrypto;

const event = {
  id: 'evt_1',
  type: 'message.received',
  created_at: '2026-12-10T14:32:08Z',
  livemode: false,
  project_id: 'proj_1',
  instance_id: 'inst_1',
  connected_phone: null,
  api_version: 'v1',
  from_me: false,
  source: 'phone',
  redelivered: false,
  data: { chat: { chat_id: 'chat_1' }, message: { id: 'msg_1', text: 'Olá, ação às 15h ✓' } },
};
const body = JSON.stringify(event);
const now = 1_765_000_000;

async function reason(promise: Promise<unknown>): Promise<string> {
  const error = await promise.catch((e: unknown) => e);
  expect(error).toBeInstanceOf(ZapetWebhookVerificationError);
  return (error as ZapetWebhookVerificationError).reason;
}

describe('webhooks.verify (D-24, D-25)', () => {
  it('aceita a assinatura gerada pela API do Zapet (Request e corpo cru)', async () => {
    const secret = generateSecret();
    const signature = await signWebhook(secret, body, now);
    const webhooks = new Webhooks(secret);

    const request = new Request('https://cliente.dev/webhook', {
      method: 'POST',
      headers: { 'Zapet-Signature': signature },
      body,
    });
    await expect(webhooks.verify(request, { nowSeconds: now })).resolves.toEqual(event);
    await expect(
      webhooks.verify({ payload: body, signature }, { nowSeconds: now + 299 }),
    ).resolves.toMatchObject({ id: 'evt_1' });
  });

  it('a assinatura do SDK (sign) passa na verificação da API', async () => {
    const secret = generateSecret();
    const header = await new Webhooks(secret).sign(body, { timestampSeconds: now });
    expect(header).toBe(await signWebhook(secret, body, now));
    expect(await verifyWebhookSignature(secret, header, body, { nowSeconds: now })).toBe(true);
  });

  it('recusa corpo alterado, segredo errado, replay e formato inválido', async () => {
    const secret = generateSecret();
    const signature = await signWebhook(secret, body, now);
    const webhooks = new Webhooks(secret);
    const opts = { nowSeconds: now };

    expect(await reason(webhooks.verify({ payload: `${body}\n`, signature }, opts))).toBe(
      'invalid_signature',
    );
    expect(
      await reason(new Webhooks(generateSecret()).verify({ payload: body, signature }, opts)),
    ).toBe('invalid_signature');
    expect(
      await reason(webhooks.verify({ payload: body, signature }, { nowSeconds: now + 301 })),
    ).toBe('timestamp_out_of_tolerance');
    expect(
      await reason(webhooks.verify({ payload: body, signature: `${signature},v0=abc` }, opts)),
    ).toBe('invalid_signature');
    expect(await reason(webhooks.verify({ payload: body, signature: null }, opts))).toBe(
      'missing_signature',
    );
  });

  it('tolerância configurável', async () => {
    const secret = generateSecret();
    const signature = await signWebhook(secret, body, now);
    await expect(
      new Webhooks(secret).verify(
        { payload: body, signature },
        { nowSeconds: now + 600, toleranceSeconds: 900 },
      ),
    ).resolves.toMatchObject({ id: 'evt_1' });
  });

  it('assinatura válida com corpo que não é evento: invalid_payload', async () => {
    const secret = generateSecret();
    const payload = '[1,2,3]';
    const signature = await signWebhook(secret, payload, now);
    expect(
      await reason(new Webhooks(secret).verify({ payload, signature }, { nowSeconds: now })),
    ).toBe('invalid_payload');
  });

  it('sem segredo: missing_secret (e verifySignature também lança)', async () => {
    vi.stubEnv('ZAPET_WEBHOOK_SECRET', '');
    const webhooks = new Webhooks();
    expect(await reason(webhooks.verify({ payload: body, signature: 't=1,v1=00' }))).toBe(
      'missing_secret',
    );
    await expect(webhooks.verifySignature(body, 't=1,v1=00')).rejects.toThrow(
      ZapetWebhookVerificationError,
    );
    vi.unstubAllEnvs();
  });

  it('verifySignature devolve boolean; segredo vem do construtor ou da env', async () => {
    const secret = generateSecret();
    const signature = await signWebhook(secret, body, now);
    const zapet = new Zapet({ apiKey: 'zp_test_x', webhookSecret: secret });
    expect(await zapet.webhooks.verifySignature(body, signature, { nowSeconds: now })).toBe(true);
    expect(await zapet.webhooks.verifySignature(`${body} `, signature, { nowSeconds: now })).toBe(
      false,
    );

    vi.stubEnv('ZAPET_WEBHOOK_SECRET', secret);
    expect(await new Webhooks().verifySignature(body, signature, { nowSeconds: now })).toBe(true);
    vi.unstubAllEnvs();
  });
});
