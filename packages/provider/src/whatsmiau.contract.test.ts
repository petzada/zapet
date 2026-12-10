// Suíte de contrato contra o fornecedor real, no tenant interno (rodada manual, D-109). Pulada
// sem `WHATSMIAU_API_KEY` no ambiente: o CI nunca tem a chave (D-110).
//
//   WHATSMIAU_API_KEY=...            chave da conta mestre
//   WHATSMIAU_INGRESS_URL=https://...  URL https pública do apps/ingress
//   WHATSMIAU_INGRESS_SECRET=...     segredo do ingress (32+ caracteres)
//   WHATSMIAU_CONTRACT_PHONE=+55...  celular da equipe que vai parear (E.164)
//   WHATSMIAU_CONTRACT_RECIPIENT=+55...  quem recebe as mensagens de teste (E.164)
//   WHATSMIAU_API_URL=...            opcional
//   pnpm --filter @zapet/provider test -- whatsmiau.contract
//
// Toda vez que a suíte precisa de uma instância conectada, ela imprime no terminal um código de
// pareamento: no celular de `WHATSMIAU_CONTRACT_PHONE`, abra WhatsApp > Aparelhos conectados >
// Conectar com número de telefone e digite o código. Cada instância criada é apagada no fim do
// teste (`delete`), o que também para a cobrança da vaga (D-130).
import { describe, expect, it } from 'vitest';
import { describeProviderContract } from './testing/contract.js';
import { isE164 } from './validation.js';
import { whatsMiauFromEnv } from './whatsmiau.js';

const apiKey = process.env.WHATSMIAU_API_KEY?.trim();
const SCAN_TIMEOUT_MS = 180_000;
const POLL_MS = 3_000;

/** Só os 4 últimos dígitos: telefone nunca vai inteiro para log (D-40). */
function masked(phone: string): string {
  return `+…${phone.slice(-4)}`;
}

function requiredPhone(name: string): string {
  const value = process.env[name]?.trim() ?? '';
  if (!isE164(value)) throw new Error(`${name} ausente ou fora de E.164 para a rodada real.`);
  return value;
}

describeProviderContract(
  'WhatsMiauProvider real (produção, tenant interno)',
  () => {
    const provider = whatsMiauFromEnv(process.env, {
      onAlert: (alert) => process.stderr.write(`\n[alerta do provider] ${JSON.stringify(alert)}\n`),
    });
    const phone = requiredPhone('WHATSMIAU_CONTRACT_PHONE');
    return {
      provider,
      recipient: { phone: requiredPhone('WHATSMIAU_CONTRACT_RECIPIENT') },
      bringOnline: async (ref) => {
        const { pairingCode } = await provider.connect(ref, { phone });
        process.stderr.write(
          `\n>>> Código de pareamento para ${masked(phone)}: ${pairingCode ?? '(o fornecedor não devolveu)'}\n`,
        );
        const deadline = Date.now() + SCAN_TIMEOUT_MS;
        while (Date.now() < deadline) {
          if ((await provider.status(ref)).state === 'connected') return;
          await new Promise((done) => setTimeout(done, POLL_MS));
        }
        throw new Error('Pareamento não concluído a tempo.');
      },
    };
  },
  { skip: !apiKey, timeout: SCAN_TIMEOUT_MS + 60_000 },
);

describe('rodada real do fornecedor', () => {
  it.skipIf(Boolean(apiKey))('fica pulada sem WHATSMIAU_API_KEY no ambiente', () => {
    expect(apiKey).toBeUndefined();
  });
});
