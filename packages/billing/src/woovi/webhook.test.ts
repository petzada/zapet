import { afterEach, describe, expect, it } from 'vitest';
import { chargeKey, correlationIdFor } from '../key.js';
import {
  forgetWooviPublicKeys,
  generateWebhookKeyPair,
  isWooviPing,
  parseWooviWebhook,
  publicKeyDer,
  signWooviWebhook,
  verifyWooviWebhook,
} from './webhook.js';

const env = await generateWebhookKeyPair();
const rotated = await generateWebhookKeyPair();
const KEY = chargeKey({ purpose: 'monthly', ref: 'sub_1', attempt: '2027-03:1' });
const CORRELATION = correlationIdFor(KEY);

function keyList(keys: string[], counter: { calls: number }) {
  return {
    baseUrl: 'https://api.woovi.com',
    fetch: (async () => {
      counter.calls += 1;
      return new Response(JSON.stringify({ public_keys: keys.map((key) => ({ key })) }));
    }) as typeof fetch,
  };
}

afterEach(() => forgetWooviPublicKeys());

describe('assinatura do webhook da Woovi (RSA-SHA256 do corpo cru)', () => {
  it('confere com a chave do ambiente; corpo alterado ou sem assinatura é inválido', async () => {
    const request = await signWooviWebhook({ event: 'OPENPIX:CHARGE_COMPLETED' }, env.privateKey);
    expect(await verifyWooviWebhook(request, { publicKey: env.publicKeyPem })).toBe('authentic');
    expect(
      await verifyWooviWebhook(
        { ...request, rawBody: request.rawBody.replace('COMPLETED', 'EXPIRED') },
        { publicKey: env.publicKeyPem },
      ),
    ).toBe('invalid');
    expect(
      await verifyWooviWebhook(
        { ...request, headers: new Headers() },
        { publicKey: env.publicKeyPem },
      ),
    ).toBe('invalid');
    expect(await verifyWooviWebhook(request, { publicKey: undefined })).toBe('not_configured');
  });

  it('aceita a chave em PEM, em PEM com \\n escrito e em Base64 do PEM', async () => {
    const request = await signWooviWebhook({ event: 'x' }, env.privateKey);
    for (const form of [
      env.publicKeyPem,
      env.publicKeyPem.replace(/\n/g, '\\n'),
      btoa(env.publicKeyPem),
    ]) {
      expect(publicKeyDer(form)).not.toBeNull();
      expect(await verifyWooviWebhook(request, { publicKey: form })).toBe('authentic');
    }
  });

  it('rotação: a chave nova da lista vale; a lista fica em memória por 1 h', async () => {
    const request = await signWooviWebhook({ event: 'x' }, rotated.privateKey);
    const counter = { calls: 0 };
    const list = keyList([rotated.publicKeyPem], counter);
    expect(
      await verifyWooviWebhook(request, { publicKey: env.publicKeyPem, keyList: list, now: 0 }),
    ).toBe('authentic');
    expect(
      await verifyWooviWebhook(request, { publicKey: env.publicKeyPem, keyList: list, now: 1_000 }),
    ).toBe('authentic');
    expect(counter.calls).toBe(1);
    // Sem lista, a chave rotacionada não vale.
    expect(await verifyWooviWebhook(request, { publicKey: env.publicKeyPem })).toBe('invalid');
  });

  it('assinatura sem cara de RSA não faz o Zapet chamar a Woovi', async () => {
    const request = await signWooviWebhook({ event: 'x' }, env.privateKey);
    const headers = new Headers(request.headers);
    headers.set('x-webhook-signature', btoa('curta'));
    const counter = { calls: 0 };
    expect(
      await verifyWooviWebhook(
        { ...request, headers },
        { publicKey: env.publicKeyPem, keyList: keyList([], counter) },
      ),
    ).toBe('invalid');
    expect(counter.calls).toBe(0);
  });
});

describe('leitura dos eventos da Woovi', () => {
  const parse = (body: unknown) => parseWooviWebhook(JSON.stringify(body), true);

  it('mandato aprovado e recusado: id <evento>:<globalID>, marca pelo correlationID', () => {
    expect(
      parse({ event: 'PIX_AUTOMATIC_APPROVED', globalID: 'g1', correlationID: CORRELATION }),
    ).toEqual({
      id: 'PIX_AUTOMATIC_APPROVED:g1',
      type: 'PIX_AUTOMATIC_APPROVED',
      kind: 'mandate.approved',
      chargeId: null,
      mandateId: 'g1',
      reference: null,
      live: true,
      mark: 'ours',
    });
    expect(
      parse({ event: 'PIX_AUTOMATIC_REJECTED', globalID: 'g1', correlationID: 'garimpo-x-1' }),
    ).toMatchObject({ kind: 'mandate.rejected', mark: 'foreign' });
  });

  it('parcela paga e recusada apontam para installment:<globalID>', () => {
    expect(
      parse({
        event: 'PIX_AUTOMATIC_COBR_COMPLETED',
        globalID: 'i1',
        paymentSubscriptionGlobalID: 'g1',
        correlationID: CORRELATION,
        customer: { taxID: '***', email: '***' },
      }),
    ).toMatchObject({
      id: 'PIX_AUTOMATIC_COBR_COMPLETED:i1',
      kind: 'charge.paid',
      chargeId: 'installment:i1',
      mandateId: 'g1',
      mark: 'ours',
    });
    expect(
      parse({
        event: 'PIX_AUTOMATIC_COBR_REJECTED',
        globalID: 'i1',
        paymentSubscriptionGlobalID: 'g1',
      }),
    ).toMatchObject({ kind: 'charge.failed', mark: 'absent' });
    expect(parse({ event: 'PIX_AUTOMATIC_COBR_COMPLETED', globalID: 'i1' })).toBeNull();
  });

  it('QR avulso, devolução e contestação', () => {
    expect(
      parse({
        event: 'OPENPIX:CHARGE_COMPLETED',
        charge: { correlationID: CORRELATION, globalID: 'c1' },
      }),
    ).toMatchObject({
      id: 'OPENPIX:CHARGE_COMPLETED:c1',
      kind: 'charge.paid',
      chargeId: `charge:${CORRELATION}`,
    });
    expect(
      parse({
        event: 'PIX_TRANSACTION_REFUND_SENT_CONFIRMED',
        refundTransaction: { endToEndId: 'D1', correlationID: `${CORRELATION}:refund` },
        originalTransaction: { endToEndId: 'E1' },
      }),
    ).toMatchObject({
      kind: 'refund.confirmed',
      reference: 'E1',
      mark: 'ours',
      id: 'PIX_TRANSACTION_REFUND_SENT_CONFIRMED:D1',
    });
    expect(
      parse({
        event: 'OPENPIX:DISPUTE_CREATED',
        dispute: { endToEndId: 'E1', sentOrReceived: 'RECEIVED' },
      }),
    ).toMatchObject({ kind: 'charge.disputed', reference: 'E1', chargeId: null });
    expect(
      parse({
        event: 'OPENPIX:DISPUTE_CREATED',
        dispute: { endToEndId: 'E1', sentOrReceived: 'SENT' },
      }),
    ).toMatchObject({ kind: 'other' });
    expect(parse({ event: 'PIX_AUTOMATIC_COBR_CREATED', globalID: 'i1' })).toMatchObject({
      kind: 'other',
    });
    expect(parseWooviWebhook('não é json', true)).toBeNull();
  });

  it('reconhece o teste de cadastro do painel', () => {
    expect(isWooviPing('')).toBe(true);
    expect(isWooviPing('{"evento":"teste_webhook"}')).toBe(true);
    expect(isWooviPing('{"event":"OPENPIX:CHARGE_COMPLETED"}')).toBe(false);
  });
});
