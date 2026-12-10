// Suíte de contrato contra o AbacatePay real. Pulada sem `ABACATEPAY_API_KEY` no ambiente (o CI
// nunca tem a chave: D-109). Rodada manual, no tenant interno:
//
//   Modo Teste (abc_dev_): ABACATEPAY_API_KEY=abc_dev_... pnpm --filter @zapet/billing test
//     Usa os cartões de teste do AbacatePay (dev_card_4242 aprovado, dev_card_0002 recusado) e um
//     titular sintético. Exige o checkout transparente liberado também no Modo Teste.
//   Produção (abc_prod_): além da chave,
//     ABACATEPAY_CONTRACT_CARD_TOKEN = cardToken de um cartão da equipe (tokenizado pelo checkout)
//     ABACATEPAY_CONTRACT_PAYER      = JSON { name, email, taxId, cellphone } do titular desse cartão
//     Cobra R$ 1,00 por cobrança e estorna tudo no fim; a taxa não volta (D-114).
//
// `ABACATEPAY_WEBHOOK_SECRET` é opcional aqui: a verificação do webhook é local.
import { describe, expect, it } from 'vitest';
import { describeGatewayContract } from '../testing/contract.js';
import { SYNTHETIC_PAYER } from '../testing/payer.js';
import type { Payer } from '../types.js';
import { AbacatePayGateway } from './gateway.js';
import { signAbacatePayWebhook } from './webhook.js';

const apiKey = process.env.ABACATEPAY_API_KEY?.trim();
const live = apiKey?.startsWith('abc_prod_') ?? false;
const webhookSecret =
  process.env.ABACATEPAY_WEBHOOK_SECRET?.trim() || `contrato-${crypto.randomUUID()}`;

function livePayer(): Payer {
  const raw = process.env.ABACATEPAY_CONTRACT_PAYER;
  if (!raw) throw new Error('ABACATEPAY_CONTRACT_PAYER ausente para a rodada em produção.');
  return JSON.parse(raw) as Payer;
}

function liveCardToken(): string {
  const token = process.env.ABACATEPAY_CONTRACT_CARD_TOKEN?.trim();
  if (!token) throw new Error('ABACATEPAY_CONTRACT_CARD_TOKEN ausente para a rodada em produção.');
  return token;
}

describeGatewayContract(
  `AbacatePay real (${live ? 'produção' : 'Modo Teste'})`,
  () => ({
    gateway: new AbacatePayGateway({ apiKey: apiKey ?? '', webhookSecret }),
    payer: live ? livePayer() : SYNTHETIC_PAYER,
    ref: 'tenant_interno_contrato',
    approvedSource: { cardToken: live ? liveCardToken() : 'dev_card_4242' },
    ...(live ? {} : { declinedSource: { cardToken: 'dev_card_0002' } }),
    // No real, o mínimo: cada cobrança é estornada, mas a taxa fica.
    amounts: { monthly: 100, extra: 100, upgrade: 100 },
    signedWebhook: (delivery) =>
      signAbacatePayWebhook({ ...delivery, devMode: !live }, webhookSecret),
  }),
  { skip: !apiKey, timeout: 30_000 },
);

describe('rodada real do AbacatePay', () => {
  it.skipIf(Boolean(apiKey))('fica pulada sem ABACATEPAY_API_KEY no ambiente', () => {
    expect(apiKey).toBeUndefined();
  });
});
