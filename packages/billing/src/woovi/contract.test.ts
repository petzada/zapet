// Suíte de contrato contra a Woovi real. Pulada sem `WOOVI_APP_ID` no ambiente (o CI nunca tem a
// chave: D-109). Não há sandbox (D-123): a rodada é manual, em produção, na conta interna.
//
//   WOOVI_APP_ID=...  WOOVI_CONTRACT_PAYER='{"name":...,"email":...,"taxId":...,"cellphone":...,
//     "address":{"zipcode":...,"street":...,"number":...,"neighborhood":...,"city":...,"state":...}}'
//   pnpm --filter @zapet/billing test
//
// `WOOVI_CONTRACT_PAYER` é o titular real da equipe (a Woovi confere o CPF): fica só no ambiente
// de quem roda, nunca no repositório. `WOOVI_API_URL` é opcional.
//
// O que a rodada faz: cria QRs avulsos e mandatos com a marca `zapet-` e apaga/cancela tudo no
// fim. Ninguém paga nem autoriza nada, então nenhum dinheiro se move e os testes que dependem de
// pagamento (reembolso, parcela paga, aprovação) ficam pulados: esses são provados no trial real
// da F4-03. Os webhooks são assinados com um par de chaves gerado na hora (a verificação é local);
// a lista de chaves da Woovi não é consultada.
import { describe, expect, it } from 'vitest';
import type { PixPayer } from '../pix.js';
import { describePixGatewayContract } from '../testing/pix-contract.js';
import { WooviGateway } from './gateway.js';
import { generateWebhookKeyPair, signWooviWebhook } from './webhook.js';

const appId = process.env.WOOVI_APP_ID?.trim();
const keys = await generateWebhookKeyPair();

function contractPayer(): PixPayer {
  const raw = process.env.WOOVI_CONTRACT_PAYER;
  if (!raw) throw new Error('WOOVI_CONTRACT_PAYER ausente para a rodada real da Woovi.');
  return JSON.parse(raw) as PixPayer;
}

describePixGatewayContract(
  'Woovi real (produção, conta interna)',
  () => ({
    gateway: new WooviGateway({
      appId: appId ?? '',
      baseUrl: process.env.WOOVI_API_URL,
      webhookPublicKey: keys.publicKeyPem,
      webhookKeyList: false,
    }),
    payer: contractPayer(),
    ref: 'tenant_interno_contrato',
    // Nada é pago: o valor do plano mais barato e o mínimo.
    amounts: { monthly: 9_700, extra: 100, upgrade: 100 },
    signWebhook: (body) => signWooviWebhook(body, keys.privateKey),
  }),
  { skip: !appId, timeout: 30_000 },
);

describe('rodada real da Woovi', () => {
  it.skipIf(Boolean(appId))('fica pulada sem WOOVI_APP_ID no ambiente', () => {
    expect(appId).toBeUndefined();
  });
});
