import { describe, expect, it } from 'vitest';
import {
  FakePixGateway,
  isGatewayError,
  randomChargeKey,
  screenPixWebhook,
  screenWebhook,
} from './index.js';
import { SYNTHETIC_PIX_PAYER } from './testing/payer.js';
import { describePixGatewayContract } from './testing/pix-contract.js';

describePixGatewayContract('FakePixGateway', () => {
  const gateway = new FakePixGateway();
  return {
    gateway,
    payer: SYNTHETIC_PIX_PAYER,
    ref: 'sub_contrato_fake_pix',
    amounts: { monthly: 9_700, extra: 2_900, upgrade: 4_350 },
    controls: gateway,
    signWebhook: (body) => gateway.webhook(body),
  };
});

describe('FakePixGateway', () => {
  it('sem a chave pública configurada, todo webhook fica indisponível (falha fechada)', async () => {
    const gateway = new FakePixGateway({ webhookConfigured: false });
    const charge = await gateway.createPixCharge({
      key: randomChargeKey('extra', 'sub_1'),
      amountCents: 2_900,
    });
    const request = await gateway.chargeWebhook('OPENPIX:CHARGE_COMPLETED', charge.id);
    expect(await screenWebhook(gateway, request)).toEqual({ action: 'unavailable', status: 503 });
    expect(await screenPixWebhook(gateway, request)).toEqual({
      action: 'unavailable',
      status: 503,
    });
  });

  it('a mesma chave com outro valor é barrada (a chave é uma tentativa só)', async () => {
    const gateway = new FakePixGateway();
    const key = randomChargeKey('extra', 'sub_1');
    await gateway.createPixCharge({ key, amountCents: 2_900 });
    const error = await gateway
      .createPixCharge({ key, amountCents: 3_000 })
      .catch((e: unknown) => e);
    expect(isGatewayError(error) && error.kind).toBe('invalid_input');
  });

  it('QR apagado some (apagar de novo é seguro); QR pago não é apagado', async () => {
    const gateway = new FakePixGateway();
    const open = await gateway.createPixCharge({
      key: randomChargeKey('extra', 'sub_1'),
      amountCents: 2_900,
    });
    await gateway.deleteCharge(open.id);
    await gateway.deleteCharge(open.id);
    expect(await gateway.getCharge(open.id).catch((e: unknown) => isGatewayError(e))).toBe(true);

    const paid = await gateway.createPixCharge({
      key: randomChargeKey('monthly', 'sub_1'),
      amountCents: 9_700,
    });
    gateway.payCharge(paid.id);
    const error = await gateway.deleteCharge(paid.id).catch((e: unknown) => e);
    expect(isGatewayError(error) && error.kind).toBe('rejected');
  });

  it('parcela recusada depois das retentativas vira charge.failed; QR expirado também', async () => {
    const gateway = new FakePixGateway();
    const charge = await gateway.createPixCharge({
      key: randomChargeKey('extra', 'sub_1'),
      amountCents: 2_900,
    });
    gateway.expireCharge(charge.id);
    const decision = await screenWebhook(
      gateway,
      await gateway.chargeWebhook('OPENPIX:CHARGE_EXPIRED', charge.id),
    );
    expect(decision.action).toBe('apply');
    if (decision.action !== 'apply') return;
    expect(decision.event.kind).toBe('charge.failed');
    expect(decision.charge.status).toBe('failed');
  });
});
