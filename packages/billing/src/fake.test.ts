import { describe, expect, it } from 'vitest';
import {
  FAKE_DECLINED_TOKEN,
  FakeGateway,
  isGatewayError,
  METADATA_MARK,
  randomChargeKey,
  screenWebhook,
} from './index.js';
import { describeGatewayContract } from './testing/contract.js';
import { SYNTHETIC_PAYER } from './testing/payer.js';

const SECRET = 'segredo-de-teste-com-mais-de-32-caracteres';

describeGatewayContract('FakeGateway', () => {
  const gateway = new FakeGateway({ webhookSecret: SECRET });
  return {
    gateway,
    payer: SYNTHETIC_PAYER,
    ref: 'sub_contrato_fake',
    approvedSource: { token: 'ctok_fake_aprovado' },
    declinedSource: { token: FAKE_DECLINED_TOKEN },
    amounts: { monthly: 9_700, extra: 2_900, upgrade: 4_350 },
    signedWebhook: (delivery) => gateway.webhook(delivery),
  };
});

describe('FakeGateway', () => {
  it('não aceita token que não seja ctok_ na primeira cobrança', async () => {
    const gateway = new FakeGateway();
    const error = await gateway
      .chargeCard({
        key: randomChargeKey('validation', 'sub_1'),
        amountCents: 100,
        source: { token: 'qualquer' },
        payer: SYNTHETIC_PAYER,
      })
      .catch((e: unknown) => e);
    expect(isGatewayError(error) && error.kind).toBe('rejected');
  });

  it('sem segredo configurado, todo webhook fica indisponível (falha fechada)', async () => {
    const gateway = new FakeGateway();
    const request = await gateway.webhook({
      id: 'log_1',
      event: 'transparent.completed',
      chargeId: 'card_1',
      metadata: { [METADATA_MARK]: randomChargeKey('monthly', 'sub_1') },
    });
    expect(await screenWebhook(gateway, request)).toEqual({ action: 'unavailable', status: 503 });
  });

  it('salva o titular uma vez por CPF e devolve pelo ref', async () => {
    const gateway = new FakeGateway();
    const a = await gateway.saveCustomer(SYNTHETIC_PAYER);
    const b = await gateway.saveCustomer({ ...SYNTHETIC_PAYER, name: 'Outro Nome' });
    expect(b.ref).toBe(a.ref);
    expect((await gateway.getCustomer(a.ref)).name).toBe('Outro Nome');
  });
});
